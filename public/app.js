import { drawChart, rangeTrack, trendLine } from './chart.js';
import { fmt } from './format.js';

const $ = (id) => document.getElementById(id);

// A small element builder. Text goes in as text, never as HTML.
function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) node.append(kid instanceof Node ? kid : document.createTextNode(kid ?? ''));
  return node;
}

const state = { service: '', from: '', to: '', q: '' };

const shift = (iso, days) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const PRESETS = [
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: 'All', days: null },
];
const presetFrom = (p) => (p.days ? (shift(meta.range.max, 1 - p.days) > meta.range.min ? shift(meta.range.max, 1 - p.days) : meta.range.min) : meta.range.min);

// Said once by screen readers, shown to no one.
function announce(text) {
  $('status').textContent = '';
  setTimeout(() => { $('status').textContent = text; }, 50);
}
function focusOn(node) {
  node.focus({ preventScroll: false });
}
let meta;
let view;
let detail;
let notes = [];

async function get(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

const query = () => new URLSearchParams(Object.entries({ service: state.service, from: state.from, to: state.to }).filter(([, v]) => v));

function syncUrl() {
  const q = query();
  if (state.q) q.set('q', state.q);
  const text = q.toString();
  history.replaceState(null, '', text ? `?${text}` : location.pathname);
}

function problem(message) {
  const p = $('problem');
  p.textContent = message;
  p.hidden = !message;
}

async function init() {
  try {
    meta = await get('/api/meta');
    notes = (await get('/api/quality')).issues;
  } catch (err) {
    $('lead-title').textContent = 'The data could not be loaded.';
    $('lead-body').textContent = err.message;
    return;
  }
  const url = new URLSearchParams(location.search);
  const clamp = (d) => (d && d >= meta.range.min && d <= meta.range.max ? d : null);
  state.service = meta.services.some((s) => s.name === url.get('service')) ? url.get('service') : '';
  state.from = clamp(url.get('from')) ?? meta.range.min;
  state.to = clamp(url.get('to')) ?? meta.range.max;
  state.q = url.get('q') ?? '';

  for (const s of meta.services) $('service').append(h('option', { value: s.name }, s.name));
  for (const id of ['from', 'to']) {
    $(id).min = meta.range.min;
    $(id).max = meta.range.max;
  }
  buildQuick();
  syncInputs();

  $('service').addEventListener('change', (e) => change({ service: e.target.value }));
  $('from').addEventListener('change', (e) => change({ from: e.target.value || meta.range.min }));
  $('to').addEventListener('change', (e) => change({ to: e.target.value || meta.range.max }));
  $('q').addEventListener('input', (e) => {
    state.q = e.target.value;
    syncUrl();
    syncControls();
    renderTable();
  });
  $('reset').addEventListener('click', async () => {
    await change({ service: '', from: meta.range.min, to: meta.range.max, q: '' }, true);
    focusOn($('service'));
  });

  // Redraw the charts only when the width really changes, so hovering is never interrupted.
  let drawnWidth = 0;
  new ResizeObserver(() => {
    const w = Math.round($('detail').clientWidth);
    if (detail && w !== drawnWidth) {
      drawnWidth = w;
      drawCharts();
    }
  }).observe($('detail'));

  renderNotes();
  await refresh();
}

function syncInputs() {
  $('service').value = state.service;
  $('from').value = state.from;
  $('to').value = state.to;
  $('q').value = state.q;
  syncControls();
}

function buildQuick() {
  $('quick').replaceChildren(...PRESETS.map((p) =>
    h('button', { type: 'button', class: 'plain', 'data-days': p.days ?? 'all', onclick: () => change({ from: presetFrom(p), to: meta.range.max }, true) }, p.label)));
}

// Show which quick range is active, and only offer Reset when something differs from the start.
function syncControls() {
  for (const b of $('quick').children) {
    const p = PRESETS.find((x) => String(x.days ?? 'all') === b.dataset.days);
    b.setAttribute('aria-pressed', String(state.from === presetFrom(p) && state.to === meta.range.max));
  }
  $('reset').disabled = !state.service && !state.q && state.from === meta.range.min && state.to === meta.range.max;
}

function change(patch, inputs = false) {
  Object.assign(state, patch);
  if (inputs) syncInputs();
  else syncControls();
  return refresh();
}

async function refresh() {
  if (state.from > state.to) {
    problem('From is after To. Pick an earlier start or a later end.');
    return;
  }
  problem('');
  syncUrl();
  try {
    [view, detail] = await Promise.all([get(`/api/overview?${query()}`), state.service ? get(`/api/series?${query()}`) : null]);
  } catch (err) {
    problem(err.message);
    return;
  }
  render();
}

function render() {
  $('asof').textContent = `As of ${fmt.long(state.to)}, using ${fmt.day(state.from)} to ${fmt.day(state.to)}.`;
  document.querySelector('.verdict').className = `verdict ${view.lead.tone}`;
  $('lead-title').textContent = view.lead.title;
  $('lead-body').textContent = view.lead.body;
  document.title = `${view.lead.title} Morning view`;
  renderNumbers();
  renderDetail();
  renderTable();
  announce(`${view.lead.title} ${state.service ? `Showing ${state.service}` : 'Showing all services'}, ${fmt.day(state.from)} to ${fmt.day(state.to)}.`);
}

function changeLine(change, previous, formatter) {
  const wording = fmt.change(change);
  if (!wording) return 'Not enough days to compare with the week before.';
  return `${wording} the 7 days before (${formatter(previous)}).`;
}

function renderNumbers() {
  const { attention, errorRate, spend, history, onset } = view.headline;
  const hot = attention.count > 0;
  const since = onset ? `, changing on ${fmt.day(onset)}` : '';
  const stat = (title, value, sub, chart, alert = false) =>
    h('div', { class: 'stat' }, h('div', {}, h('h2', {}, title), h('p', { class: alert ? 'value alert' : 'value' }, value), h('p', { class: 'delta' }, sub)), chart);
  $('numbers').replaceChildren(
    stat(
      'Services to look at',
      attention.of ? `${attention.count} of ${attention.of}` : 'None judged',
      hot ? attention.names.join(', ') : attention.of ? 'All inside their normal range.' : 'Too few days to compare.',
      null,
      hot,
    ),
    stat(
      'Error rate, last 7 days',
      errorRate.current == null ? 'n/a' : fmt.pct(errorRate.current),
      changeLine(errorRate.change, errorRate.previous, fmt.pct),
      trendLine(history, 'errorRate', { onset, label: `Error rate over trailing 7 days${since}` }),
    ),
    stat(
      'Spend, last 7 days',
      spend.current == null ? 'n/a' : fmt.usd(spend.current),
      changeLine(spend.change, spend.previous, fmt.usd) + (spend.partial ? ' Some costs are unknown, so this is a floor.' : ''),
      trendLine(history, 'spend', { label: 'Spend over trailing 7 days' }),
    ),
  );
}

const STATUS = { worse: 'Getting worse', steady: 'Steady', unknown: 'Too few days' };

function renderTable() {
  const needle = state.q.trim().toLowerCase();
  const rows = view.services.filter((s) => !needle || s.service.toLowerCase().includes(needle) || s.region.toLowerCase().includes(needle));
  const box = $('table');
  $('services-hint').textContent = state.service
    ? 'Showing one service.'
    : 'Worst first. In each bar the shaded part is what is normal for that service and the dot is the last 3 days; the dot turns red above it.';
  if (!rows.length) {
    box.replaceChildren(h('p', { class: 'empty' }, `No service matches "${state.q}".`));
    $('status').textContent = `No service matches ${state.q}.`;
    return;
  }
  const head = (name, sub, cls) => h('th', { class: cls, scope: 'col' }, name, sub ? h('small', {}, sub) : null);
  const heads = h('thead', {}, h('tr', {},
    head('Service'), head('Status'), head('Error rate', 'last 3 days, against normal'), head('p95 latency', 'last 3 days, against normal'),
    head('Cost per 1,000 requests', 'last 7 days', 'num-col'), head('Spend', 'last 7 days', 'num-col')));
  const body = h('tbody', {}, rows.map((s) => {
    const measure = (key, text, label, formatter) => {
      const n = s.normal[key];
      const where = !n ? '' : s.now[key] > n.upper ? ', above its normal range' : ', within its normal range';
      return h('td', { class: 'meas', 'data-label': label },
        h('span', { class: 'v', 'aria-hidden': 'true' }, text),
        rangeTrack(s.now[key], n, { label: `${text}${n ? `, normally ${formatter(n.base)}` : ''}${where}` }));
    };
    return h('tr', { class: [s.status === 'worse' ? 'worse' : '', state.service === s.service ? 'selected' : ''].join(' ').trim() },
      h('td', {},
        h('button', {
          class: 'svc-name', type: 'button', 'aria-pressed': String(state.service === s.service),
          'aria-label': `${s.service}, ${STATUS[s.status].toLowerCase()}. ${state.service === s.service ? 'Showing only this service' : 'Show charts for this service'}`,
          onclick: async () => {
            const same = state.service === s.service;
            await change({ service: same ? '' : s.service }, true);
            if (!same) focusOn($('detail-title'));
          },
        }, s.service),
        h('span', { class: 'region' }, s.region)),
      h('td', { 'data-label': 'Status' }, h('span', { class: `status ${s.status}` }, STATUS[s.status])),
      measure('errorRate', fmt.pct(s.now.errorRate), 'Error rate, last 3 days', fmt.pct),
      measure('p95', fmt.ms(s.now.p95), 'p95 latency, last 3 days', fmt.ms),
      h('td', { class: 'num-col', 'data-label': 'Cost per 1,000 requests' }, fmt.usd(s.now.costPer1k)),
      h('td', { class: 'num-col', 'data-label': 'Spend, last 7 days' }, fmt.usd(s.now.spend7)));
  }));
  box.replaceChildren(h('table', {}, h('caption', { class: 'sr-only' }, 'Services, worst first. Each row gives its status, error rate and p95 latency over the last 3 days against normal, and its cost and spend.'), heads, body));
}

const KINDS = {
  errorRate: { title: 'Error rate', axis: (v) => (v === 0 ? '0' : fmt.pct(v)), value: fmt.pct },
  p95: { title: 'p95 latency', axis: (v) => (v === 0 ? '0' : fmt.ms(v).replace(' ms', '')), value: fmt.ms },
};

function renderDetail() {
  const box = $('detail');
  if (!detail) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  const key = [
    'Shaded band: the normal range, worked out from the service\'s own earlier days.',
    detail.flags[0] ? `Red area: outside that range since ${fmt.day(detail.onset)}.` : '',
    detail.status === 'unknown' ? 'There are too few days in this range to work out what is normal.' : '',
    detail.points.some((p) => p.p95 == null) ? 'A short tick on the bottom edge marks a day with no p95 reported.' : '',
  ].filter(Boolean).join(' ');
  const mine = notes.filter((n) => n.rows.some((r) => r.service === detail.service));

  box.replaceChildren(
    h('div', { class: 'detail-head' }, h('h2', { id: 'detail-title', tabindex: '-1' }, detail.service), h('span', { class: 'region' }, detail.region),
      h('button', { class: 'plain detail-all', type: 'button', onclick: async () => { await change({ service: '' }, true); focusOn($('services-h')); } }, 'Show all services')),
    h('div', { class: 'charts' }, ...Object.entries(KINDS).map(([k, c]) =>
      h('div', { class: 'chart', 'data-key': k }, h('h3', {}, c.title), h('p', { class: 'readout', id: `readout-${k}`, 'aria-live': 'off' }), h('div', { class: 'plot' })))),
    h('p', { class: 'chart-key' }, key),
    dailyTable(),
    mine.length ? h('ul', { class: 'detail-notes' }, mine.map((n) => h('li', {}, `Data note: ${n.title}. ${n.did}`))) : null,
  );
  drawCharts();
}

function drawCharts() {
  for (const chart of $('detail').querySelectorAll('.chart')) {
    const k = chart.dataset.key;
    const c = KINDS[k];
    const flag = detail.flags.find((f) => f.metric === k);
    const points = detail.points;
    if (!points.length) continue;
    drawChart(chart.querySelector('.plot'), {
      points,
      key: k,
      normal: detail.normal[k] ?? null,
      onset: flag && flag.kind === 'sustained' ? flag.since : null,
      axis: c.axis,
      label: `${c.title} for ${detail.service} from ${fmt.day(points[0].date)} to ${fmt.day(points[points.length - 1].date)}`,
      readoutEl: chart.querySelector('.readout'),
      readout: (p) => {
        const extra = p.flags.includes('service-inferred') ? ' (row assigned to this service from its numbers)' : '';
        return `${fmt.weekdayDay(p.date)}: ${p[k] == null ? 'no value reported' : c.value(p[k])}${extra}`;
      },
    });
  }
}

const FLAG_TEXT = {
  'service-inferred': 'Row assigned to this service from its numbers',
  'cost-sign-fixed': 'Negative cost read as a sign error',
  'cost-missing': 'No cost reported',
  'p95-missing': 'No p95 reported',
};

// The same figures as the charts, as a plain table for anyone who would rather read than look.
function dailyTable() {
  const rows = detail.points.map((p) => h('tr', {},
    h('th', { scope: 'row' }, fmt.weekdayDay(p.date)),
    h('td', {}, p.errorRate == null ? 'none' : fmt.pct(p.errorRate)),
    h('td', {}, p.p95 == null ? 'none' : fmt.ms(p.p95)),
    h('td', {}, p.flags.map((f) => FLAG_TEXT[f]).filter(Boolean).join('. '))));
  return h('details', { class: 'daily' },
    h('summary', {}, 'Show the daily figures as a table'),
    h('div', { class: 'daily-scroll', tabindex: '0', role: 'region', 'aria-label': `Daily figures for ${detail.service}` },
      h('table', {}, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Day'), h('th', { scope: 'col' }, 'Error rate'), h('th', { scope: 'col' }, 'p95 latency'), h('th', { scope: 'col' }, 'Note'))), h('tbody', {}, rows))));
}

const SEVERITY = { fixed: 'Fixed', excluded: 'Left out', kept: 'Kept as is', note: 'Worth knowing' };

function renderNotes() {
  const dropped = meta.rowsRead - meta.rowsUsed;
  const droppedText = dropped === 0 ? 'No rows were dropped' : dropped === 1 ? 'One row was dropped (a duplicate)' : `${dropped} rows were dropped`;
  $('notes-hint').textContent = `${notes.length} things found in ${meta.rowsRead} rows. ${droppedText}. Every change is listed here.`;
  $('notes').replaceChildren(...notes.map((n) =>
    h('li', {}, h('h3', {}, n.title, h('span', { class: 'tag' }, SEVERITY[n.severity])),
      h('p', {}, h('span', { class: 'k' }, 'Found: '), n.found),
      h('p', {}, h('span', { class: 'k' }, 'What I did: '), n.did))));
}

init();
