import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cleanUsage } from '../src/clean.js';
import { day, days, row } from './helpers.js';

// Rows from several services, in date order, so that only the thing under test looks unusual.
const byDate = (rows) => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

const kinds = (issues) => issues.map((i) => i.kind).sort();
const find = (rows, date, service) => rows.find((r) => r.date === date && r.service === service);

test('an exact duplicate is collapsed to one row and reported', () => {
  const data = days('api', 12);
  data.splice(4, 0, { ...data[3] }); // the copy sits right after the original
  const { rows, issues } = cleanUsage(data);
  assert.equal(rows.length, 12);
  assert.deepEqual(kinds(issues), ['duplicate_row']);
});

test('a negative cost is flipped only when its size fits the service', () => {
  const data = days('api', 12, (i) => (i === 5 ? { cost_usd: -1.02 } : {}));
  const { rows, issues } = cleanUsage(data);
  const fixed = find(rows, day(5), 'api');
  assert.equal(fixed.costUsd, 1.02);
  assert.deepEqual(fixed.flags, ['cost-sign-fixed']);
  assert.deepEqual(kinds(issues), ['cost_sign_fixed']);
});

test('a negative cost that does not fit becomes unknown, not a guess', () => {
  const data = days('api', 12, (i) => (i === 5 ? { cost_usd: -400 } : {}));
  const { rows, issues } = cleanUsage(data);
  const bad = find(rows, day(5), 'api');
  assert.equal(bad.costUsd, null);
  assert.ok(bad.flags.includes('cost-missing'));
  assert.deepEqual(kinds(issues), ['cost_missing']);
});

test('a missing p95 stays missing: never 0, never copied from a neighbour', () => {
  const data = days('api', 12, (i) => (i === 4 ? { p95_ms: null } : {}));
  const { rows, issues } = cleanUsage(data);
  const gap = find(rows, day(4), 'api');
  assert.equal(gap.p95Ms, null);
  assert.equal(gap.requests, data[4].requests);
  assert.deepEqual(gap.flags, ['p95-missing']);
  assert.deepEqual(kinds(issues), ['p95_missing']);
});

test('a name that differs only in capitals is merged under the common spelling', () => {
  const data = days('api', 12, (i) => (i === 7 ? { service: 'API' } : {}));
  const { rows, issues } = cleanUsage(data);
  assert.equal(new Set(rows.map((r) => r.service)).size, 1);
  assert.equal(rows[0].service, 'api');
  assert.deepEqual(kinds(issues), ['name_normalised']);
});

test('a mislabelled row moves to the only service with no row that day, when its numbers fit', () => {
  const small = days('small', 12, () => ({ requests: 100, errors: 1, p95_ms: 300, cost_usd: 0.5 }));
  const big = days('big', 12, () => ({ requests: 90000, errors: 90, p95_ms: 40, cost_usd: 90 }));
  const stray = big.splice(6, 1)[0]; // big has no row on day 6
  const data = byDate([...small, ...big, { ...stray, service: 'Small' }]);
  const { rows, issues } = cleanUsage(data);
  const moved = find(rows, day(6), 'big');
  assert.ok(moved, 'the stray row should now belong to big');
  assert.deepEqual(moved.flags, ['service-inferred']);
  assert.equal(rows.filter((r) => r.date === day(6) && r.service === 'small').length, 1);
  assert.deepEqual(kinds(issues), ['service_reassigned']);
});

test('a mislabelled row is left out when no service fits it well', () => {
  const small = days('small', 12, () => ({ requests: 100, errors: 1, p95_ms: 300, cost_usd: 0.5 }));
  const big = days('big', 12, () => ({ requests: 90000, errors: 90, p95_ms: 40, cost_usd: 90 }));
  big.splice(6, 1); // big is missing day 6 ...
  const odd = row({ date: day(6), service: 'Small', requests: 5, errors: 0, p95_ms: 5000, cost_usd: 99 }); // ... but this fits nothing
  const { rows, issues } = cleanUsage(byDate([...small, ...big, odd]));
  assert.equal(find(rows, day(6), 'big'), undefined);
  assert.equal(rows.filter((r) => r.date === day(6)).length, 1);
  assert.deepEqual(kinds(issues).includes('conflicting_rows'), true);
});

test('two different rows with the same spelling for one day are both left out', () => {
  const data = days('api', 12);
  data.splice(4, 0, row({ date: day(3), service: 'api', requests: 777 })); // a second, different row for day 3

  const { rows, issues } = cleanUsage(data);
  assert.equal(find(rows, day(3), 'api'), undefined);
  assert.ok(kinds(issues).includes('conflicting_rows'));
});

test('rows come out sorted by date, and the out-of-order row is reported', () => {
  const data = days('api', 12);
  const early = data.splice(2, 1)[0];
  data.push(early);
  const { rows, issues } = cleanUsage(data);
  assert.deepEqual(rows.map((r) => r.date), rows.map((r) => r.date).sort());
  assert.ok(kinds(issues).includes('out_of_order'));
});

test('rows that cannot be read are set aside and counted', () => {
  const data = days('api', 12);
  data.push(row({ date: 'yesterday' }), row({ errors: 5000, requests: 10 }), null);
  const { rows, issues, summary } = cleanUsage(data);
  assert.equal(rows.length, 12);
  assert.equal(summary.rowsRead, 15);
  assert.ok(kinds(issues).includes('unusable_rows'));
});

test('a missing day is reported and left as a gap, not filled', () => {
  const data = days('api', 12);
  data.splice(5, 1);
  const { rows, issues } = cleanUsage(data);
  assert.equal(rows.length, 11);
  assert.deepEqual(kinds(issues), ['missing_day']);
});

test('the input is not changed', () => {
  const data = days('api', 12, (i) => (i === 5 ? { cost_usd: -1 } : {}));
  const before = JSON.stringify(data);
  cleanUsage(data);
  assert.equal(JSON.stringify(data), before);
});

test('the provided file: 241 rows in, 240 out, 8 services for 30 days, five kinds of problem found', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows, issues, summary } = cleanUsage(raw);
  assert.equal(summary.rowsRead, 241);
  assert.equal(rows.length, 240);
  assert.equal(summary.services.length, 8);
  assert.deepEqual(kinds(issues), ['cost_sign_fixed', 'duplicate_row', 'out_of_order', 'p95_missing', 'service_reassigned']);
  assert.equal(find(rows, '2026-10-19', 'web-gateway').requests, 588035);
  assert.equal(find(rows, '2026-10-09', 'search').costUsd, 130.28);
  const perDay = new Map();
  for (const r of rows) perDay.set(r.date, (perDay.get(r.date) ?? 0) + 1);
  assert.deepEqual([...new Set(perDay.values())], [8]);
});
