import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyzeService, buildSeries, headline, overview, weekendShare } from '../src/analyze.js';
import { cleanUsage } from '../src/clean.js';
import { isWeekend } from '../src/dates.js';
import { day, days } from './helpers.js';

const build = (...groups) => {
  const { rows } = cleanUsage(groups.flat());
  return { rows, store: { series: buildSeries(rows) } };
};
const range = (n) => ({ from: day(0), to: day(n - 1) });

test('a service that steadily degrades is flagged, with the day it left its normal range', () => {
  const rows = days('api', 30, (i) => (i >= 22 ? { p95_ms: 100 + (i - 21) * 60, errors: 10 + (i - 21) * 8 } : {}));
  const { store } = build(rows);
  const a = analyzeService(store.series.get('api'), range(30));
  assert.equal(a.status, 'worse');
  assert.deepEqual(a.flags.map((f) => f.metric).sort(), ['errorRate', 'p95']);
  assert.ok(a.flags.every((f) => f.rising));
  assert.ok(a.onset >= day(21) && a.onset <= day(23), `onset was ${a.onset}`);
  assert.match(a.text, /still rising/);
});

test('a steady service is left alone, including its ordinary day-to-day noise', () => {
  const { store } = build(days('api', 30));
  const a = analyzeService(store.series.get('api'), range(30));
  assert.equal(a.status, 'steady');
  assert.deepEqual(a.flags, []);
});

test('quiet weekends do not raise an alarm, because rates are compared and not counts', () => {
  const rows = days('api', 30, (i) => {
    if (!isWeekend(day(i))) return {};
    const requests = 600 + (i % 5) * 12;
    return { requests, errors: 6 + (i % 2), cost_usd: requests / 1000 }; // 40% less traffic, and cost follows traffic as it does in the real data
  });
  const { store } = build(rows);
  // day(29) is a Friday, day(24) a Sunday and day(25) a Monday, so the "last 3 days" are mostly weekend for the last two
  for (const to of [day(29), day(24), day(25)]) {
    const a = analyzeService(store.series.get('api'), { from: day(0), to });
    assert.equal(a.status, 'steady', `flagged when ending ${to}`);
  }
});

test('one mildly bad day does not flag a service, but one extreme day is reported as a spike', () => {
  const mild = build(days('api', 30, (i) => (i === 29 ? { errors: 18 } : {}))).store;
  assert.equal(analyzeService(mild.series.get('api'), range(30)).status, 'steady');

  const extreme = build(days('api', 30, (i) => (i === 29 ? { errors: 400 } : {}))).store;
  const a = analyzeService(extreme.series.get('api'), range(30));
  assert.equal(a.status, 'worse');
  assert.equal(a.flags[0].kind, 'spike');
  assert.match(a.text, /On the latest day/);
});

test('a range that is too short says so instead of guessing', () => {
  const { store } = build(days('api', 30));
  const a = analyzeService(store.series.get('api'), range(8));
  assert.equal(a.status, 'unknown');
  assert.equal(overview(store, range(8)).lead.tone, 'unknown');
});

test('a missing p95 is left out of latency, not counted as zero', () => {
  const rows = days('api', 30, (i) => (i === 29 ? { p95_ms: null } : {}));
  const { store } = build(rows);
  const a = analyzeService(store.series.get('api'), range(30));
  assert.ok(a.now.p95 >= 100 && a.now.p95 <= 104, `p95 was ${a.now.p95}`);
  assert.equal(a.points[29].p95, null);
});

test('the error rate is total errors over total requests, not an average of daily rates', () => {
  const rows = [
    ...days('big', 14, () => ({ requests: 100000, errors: 100 })),
    ...days('tiny', 14, () => ({ requests: 100, errors: 10 })),
  ];
  const { store } = build(rows);
  const list = [...store.series.values()];
  const head = headline(list, [], { from: day(0), to: day(13) });
  const expected = (7 * 100 + 7 * 10) / (7 * 100000 + 7 * 100);
  assert.ok(Math.abs(head.errorRate.current - expected) < 1e-12);
  assert.ok(head.errorRate.current < 0.002, 'an average of rates would be near 5%');
});

test('spend compares the last 7 days with the 7 before, and says nothing when there are too few days', () => {
  const { store } = build(days('api', 14, (i) => ({ cost_usd: i < 7 ? 10 : 12 })));
  const list = [...store.series.values()];
  const head = headline(list, [], { from: day(0), to: day(13) });
  assert.equal(head.spend.current, 84);
  assert.equal(head.spend.previous, 70);
  assert.ok(Math.abs(head.spend.change - 0.2) < 1e-12);
  assert.equal(headline(list, [], { from: day(0), to: day(5) }).spend.change, null);
});

test('the headline history is the trailing 7 days for each day, and its last point is the headline figure', () => {
  const { store } = build(days('api', 20, (i) => ({ cost_usd: i < 10 ? 10 : 20 })));
  const list = [...store.series.values()];
  const head = headline(list, [], { from: day(0), to: day(19) });
  assert.equal(head.history.length, 14, 'starts on the 7th day, so 14 points for 20 days');
  assert.equal(head.history[0].date, day(6));
  assert.equal(head.history[head.history.length - 1].spend, head.spend.current);
  assert.equal(head.history[head.history.length - 1].errorRate, head.errorRate.current);
  assert.equal(head.history[0].spend, 70);
});

test('filtering to one service changes the headline to that service only', () => {
  const { store } = build(days('a', 30), days('b', 30, (i) => (i >= 22 ? { errors: 10 + (i - 21) * 20 } : {})));
  const all = overview(store, range(30));
  assert.deepEqual(all.headline.attention.names, ['b']);
  assert.match(all.lead.title, /Look at b first/);
  const onlyA = overview(store, { ...range(30), service: 'a' });
  assert.equal(onlyA.headline.attention.count, 0);
  assert.match(onlyA.lead.title, /^a: inside its normal range/);
});

test('weekend traffic share is measured, not assumed', () => {
  const rows = days('api', 28, (i) => (isWeekend(day(i)) ? { requests: 600 } : { requests: 1000 }));
  const { rows: clean } = cleanUsage(rows);
  assert.ok(Math.abs(weekendShare(clean) - 0.6) < 1e-9);
});

test('the provided file: only search is flagged, since 22 October, and nothing else', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows } = cleanUsage(raw);
  const store = { series: buildSeries(rows) };
  const o = overview(store, { from: '2026-10-01', to: '2026-10-30' });
  assert.deepEqual(o.headline.attention, { count: 1, of: 8, names: ['search'] });
  const search = o.services[0];
  assert.equal(search.service, 'search');
  assert.equal(search.onset, '2026-10-22');
  assert.ok(search.flags.every((f) => f.rising));
  assert.deepEqual(o.services.slice(1).map((s) => s.status), Array(7).fill('steady'));
  assert.equal(o.lead.title, 'Look at search first.');
});
