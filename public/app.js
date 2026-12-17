import { drawChart, sparkline } from './chart.js';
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
  syncInputs();

  $('service').addEventListener('change', (e) => change({ service: e.target.value }));
  $('from').addEventListener('change', (e) => change({ from: e.target.value || meta.range.min }));
  $('to').addEventListener('change', (e) => change({ to: e.target.value || meta.range.max }));
  $('q').addEventListener('input', (e) => {
    state.q = e.target.value;
    syncUrl();
    renderTable();
  });
  $('reset').addEventListener('click', () => change({ service: '', from: meta.range.min, to: meta.range.max, q: '' }, true));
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
}

function change(patch, inputs = false) {
  Object.assign(state, patch);
  if (inputs) syncInputs();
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
  const lead = document.querySelector('.lead');
  lead.className = `lead ${view.lead.tone}`;
  $('lead-title').textContent = view.lead.title;
  $('lead-body').textContent = view.lead.body;
  renderNumbers();
  renderDetail();
  renderTable();
}

function changeLine(change, previous, formatter, unit) {
  const wording = fmt.change(change);
  if (!wording) return 'Not enough days to compare with the week before.';
  return `${wording} the 7 days before (${formatter(previous)}${unit || ''}).`;
}

function renderNumbers() {
  const { attention, errorRate, spend } = view.headline;
  const hot = attention.count > 0;
  const block = (title, big, sub, alert = false) =>
    h('div', { class: 'num' }, h('h2', {}, title), h('span', { class: alert ? 'big alert' : 'big' }, big), h('p', {}, sub));
  $('numbers').replaceChildren(
    block(
      'Services to look at',
      attention.of ? `${attention.count} of ${attention.of}` : 'None judged',
      hot ? attention.names.join(', ') : attention.of ? 'All inside their normal range.' : 'Too few days to compare.',
      hot,
    ),
    block('Error rate, last 7 days', errorRate.current == null ? 'n/a' : fmt.pct(errorRate.current), changeLine(errorRate.change, errorRate.previous, fmt.pct)),
    block('Spend, last 7 days', spend.current == null ? 'n/a' : fmt.usd(spend.current), changeLine(spend.change, spend.previous, fmt.usd) + (spend.partial ? ' Some costs are unknown, so this is a floor.' : '')),
  );
}

const STATUS = { worse: 'Getting worse', steady: 'Steady', unknown: 'Too few days' };

function renderTable() {
  const needle = state.q.trim().toLowerCase();
  const rows = view.services.filter((s) => !needle || s.service.toLowerCase().includes(needle) || s.region.toLowerCase().includes(needle));
  const box = $('table');
  if (!rows.length) {
    box.replaceChildren(h('p', { class: 'empty' }, `No service matches "${state.q}".`));
    return;
  }
  const head = (name, sub) => h('th', {}, name, sub ? h('small', {}, sub) : null);
  const heads = h('thead', {}, h('tr', {}, head('Service'), head('Status'), head('Error rate', 'last 3 days'), head('p95 latency', 'last 3 days'),
    h('th', { class: 'num-col' }, 'Cost per 1,000 requests', h('small', {}, 'last 7 days')), h('th', { class: 'num-col' }, 'Spend', h('small', {}, 'last 7 days'))));
  const body = h('tbody', {}, rows.map((s) => {
    const flagged = (metric) => s.flags.some((f) => f.metric === metric);
    const spark = (key, text, label) =>
      h('td', { class: 'spark-cell', 'data-label': label }, h('span', { class: 'v' }, text), sparkline(s.points, key, { hot: flagged(key), ceiling: s.normal[key]?.upper ?? 0, label: `${label} over the range` }));
    return h('tr', { class: [s.status === 'worse' ? 'worse' : '', state.service === s.service ? 'selected' : ''].join(' ').trim() },
      h('td', {}, h('button', { class: 'svc-name', type: 'button', 'aria-pressed': String(state.service === s.service), onclick: () => change({ service: state.service === s.service ? '' : s.service }, true) }, s.service), h('span', { class: 'region' }, s.region)),
      h('td', { 'data-label': 'Status' }, h('span', { class: `status ${s.status}` }, STATUS[s.status])),
      spark('errorRate', fmt.pct(s.now.errorRate), 'Error rate, last 3 days'),
      spark('p95', fmt.ms(s.now.p95), 'p95 latency, last 3 days'),
      h('td', { class: 'num-col', 'data-label': 'Cost per 1,000 requests' }, fmt.usd(s.now.costPer1k)),
      h('td', { class: 'num-col', 'data-label': 'Spend, last 7 days' }, fmt.usd(s.now.spend7)));
  }));
  box.replaceChildren(h('table', {}, heads, body));
  $('services-hint').textContent = state.service ? 'Showing one service.' : 'Worst first. Select a service to see its days.';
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
  const first = detail.flags[0];
  const key = [
    'Grey band: the normal range, worked out from the service\'s own earlier days.',
    first ? `Shaded area: outside that range since ${fmt.day(detail.onset)}.` : '',
    detail.status === 'unknown' ? 'There are too few days in this range to work out what is normal.' : '',
    detail.points.some((p) => p.p95 == null) ? 'A short tick on the bottom edge marks a day with no p95 reported.' : '',
  ].filter(Boolean).join(' ');
  const mine = notes.filter((n) => n.rows.some((r) => r.service === detail.service));

  box.replaceChildren(
    h('div', { class: 'detail-head' }, h('h2', {}, detail.service), h('span', { class: 'region' }, detail.region),
      h('button', { class: 'plain', type: 'button', onclick: () => change({ service: '' }, true) }, 'Show all services')),
    h('div', { class: 'charts' }, ...Object.entries(KINDS).map(([k, c]) =>
      h('div', { class: 'chart', 'data-key': k }, h('h3', {}, c.title), h('p', { class: 'readout', 'aria-live': 'off' }), h('div', { class: 'plot' })))),
    h('p', { class: 'chart-key' }, key),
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

const SEVERITY = { fixed: 'Fixed', excluded: 'Left out', kept: 'Kept as is', note: 'Worth knowing' };

function renderNotes() {
  const dropped = meta.rowsRead - meta.rowsUsed;
  const droppedText = dropped === 0 ? 'No rows were dropped' : dropped === 1 ? 'One row was dropped (a duplicate)' : `${dropped} rows were dropped`;
  $('notes-hint').textContent = `${notes.length} things found in ${meta.rowsRead} rows. ${droppedText}. Every change is listed here.`;
  $('notes').replaceChildren(...notes.map((n) =>
    h('li', {}, h('h3', {}, n.title), h('p', {}, h('span', { class: 'k' }, 'Found: '), n.found), h('p', {}, h('span', { class: 'k' }, `${SEVERITY[n.severity]}: `), n.did))));
}

init();
