import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { createHandler } from '../src/app.js';
import { loadStore } from '../src/store.js';

let server;
let base;

before(async () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  server = http.createServer(createHandler(loadStore(raw)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const getJSON = async (path, init) => {
  const res = await fetch(base + path, init);
  return { status: res.status, body: await res.json(), headers: res.headers };
};

test('meta lists the eight services and the date range', async () => {
  const { status, body } = await getJSON('/api/meta');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.deepEqual(body.range, { min: '2026-10-01', max: '2026-10-30' });
  assert.equal(body.rowsRead, 241);
  assert.equal(body.rowsUsed, 240);
});

test('overview answers with a lead, three numbers and every service, worst first', async () => {
  const { body } = await getJSON('/api/overview');
  assert.equal(body.lead.title, 'Look at search first.');
  assert.equal(body.services.length, 8);
  assert.equal(body.services[0].service, 'search');
  assert.ok(body.headline.errorRate.change > 0.5);
  assert.deepEqual(Object.keys(body.headline).sort(), ['attention', 'errorRate', 'history', 'onset', 'spend']);
  assert.equal(body.headline.onset, '2026-10-22');
  assert.equal(body.headline.history.length, 24, 'a 30-day range has 24 trailing weeks');
});

test('the service filter narrows everything to that service', async () => {
  const { body } = await getJSON('/api/overview?service=ledger');
  assert.equal(body.services.length, 1);
  assert.equal(body.headline.attention.of, 1);
  assert.match(body.lead.title, /^ledger: inside its normal range/);
});

test('the date range changes what is analysed', async () => {
  const early = await getJSON('/api/overview?from=2026-10-01&to=2026-10-20');
  assert.equal(early.body.range.to, '2026-10-20');
  assert.equal(early.body.headline.attention.count, 0, 'search had not degraded yet on 20 October');
  const short = await getJSON('/api/overview?from=2026-10-25&to=2026-10-30');
  assert.equal(short.body.lead.tone, 'unknown');
});

test('series gives the points and the normal range for the charts', async () => {
  const { body } = await getJSON('/api/series?service=search');
  assert.equal(body.points.length, 30);
  assert.ok(body.normal.errorRate.upper > body.normal.errorRate.base);
  assert.equal(body.onset, '2026-10-22');
  assert.ok(body.notes.some((n) => n.kind === 'cost_sign_fixed'));
});

test('a missing p95 comes through as null, not zero', async () => {
  const { body } = await getJSON('/api/series?service=media-resize');
  assert.equal(body.points.find((p) => p.date === '2026-10-05').p95, null);
});

test('quality lists what was found in the data', async () => {
  const { body } = await getJSON('/api/quality');
  const kinds = body.issues.map((i) => i.kind);
  for (const k of ['duplicate_row', 'cost_sign_fixed', 'p95_missing', 'service_reassigned', 'out_of_order', 'weekend_dip']) {
    assert.ok(kinds.includes(k), `missing ${k}`);
  }
});

test('bad requests get a clear status and message', async () => {
  assert.equal((await getJSON('/api/overview?service=nope')).status, 404);
  assert.equal((await getJSON('/api/overview?from=not-a-date')).status, 400);
  const reversed = await getJSON('/api/overview?from=2026-10-20&to=2026-10-10');
  assert.equal(reversed.status, 400);
  assert.match(reversed.body.error, /from is after to/);
  assert.equal((await getJSON('/api/series')).status, 400);
  assert.equal((await getJSON('/api/nothing')).status, 404);
});

test('dates outside the data are pulled back to the data', async () => {
  const { status, body } = await getJSON('/api/overview?from=2020-01-01&to=2030-01-01');
  assert.equal(status, 200);
  assert.deepEqual(body.range, { from: '2026-10-01', to: '2026-10-30' });
});

test('the page and its files are served, and nothing outside the public folder is', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Morning view/);
  for (const file of ['/app.js', '/chart.js', '/format.js', '/style.css']) assert.equal((await fetch(base + file)).status, 200, file);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e/%2e%2e/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/server.js`)).status, 404);
});

test('it only reads: other methods are refused', async () => {
  assert.equal((await getJSON('/api/overview', { method: 'POST' })).status, 405);
  const head = await fetch(`${base}/api/meta`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});
