// Charts drawn by hand as SVG. No library: there is one line, one band and one shaded region to draw.

import { fmt } from './format.js';

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}

const dayOffset = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// A tick spacing of 1, 2 or 5 times a power of ten.
function niceStep(x) {
  const power = 10 ** Math.floor(Math.log10(x));
  const f = x / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

// A path that lifts the pen at missing values, so a missing day is a gap and not a line to zero.
function pathFor(points, key, x, y, fromIndex = 0) {
  let d = '';
  let down = false;
  for (let i = fromIndex; i < points.length; i++) {
    const v = points[i][key];
    if (!Number.isFinite(v)) {
      down = false;
      continue;
    }
    d += `${down ? 'L' : 'M'}${x(points[i].date).toFixed(1)} ${y(v).toFixed(1)}`;
    down = true;
  }
  return d;
}

// A figure drawn against its own normal. The shaded part is what normal looks like for this service, the tick is
// its usual middle, and the dot is where the last few days sit. Past the upper edge the dot turns red and a
// line runs back to the edge, so how far out it is can be read without reading the number.
export function rangeTrack(now, normal, { label = '', width = 128, height = 20 } = {}) {
  const svg = el('svg', { class: 'track', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
  if (!normal || !Number.isFinite(now)) return svg;
  const max = Math.max(now, normal.upper) * 1.15;
  const x = (v) => 4 + (v / max) * (width - 8);
  const lower = Math.max(0, 2 * normal.base - normal.upper);
  const mid = height / 2;
  const over = now > normal.upper;
  svg.append(el('line', { class: 'rail', x1: 4, x2: width - 4, y1: mid, y2: mid }));
  svg.append(el('rect', { class: 'band', x: x(lower), y: mid - 5, width: Math.max(2, x(normal.upper) - x(lower)), height: 10, rx: 1 }));
  svg.append(el('line', { class: 'median', x1: x(normal.base), x2: x(normal.base), y1: mid - 6, y2: mid + 6 }));
  if (over) svg.append(el('line', { class: 'over', x1: x(normal.upper), x2: x(now), y1: mid, y2: mid }));
  svg.append(el('circle', { class: over ? 'now hot' : 'now', cx: x(now), cy: mid, r: 4 }));
  return svg;
}

// A headline figure over time, from zero so the change is shown in proportion. onset marks the day it changed.
export function trendLine(points, key, { onset = null, label = '', width = 132, height = 36 } = {}) {
  const svg = el('svg', { class: 'trend', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
  const values = points.map((p) => p[key]);
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return svg;
  const hi = Math.max(...finite) * 1.08 || 1;
  const x = (i) => 2 + (i / (values.length - 1)) * (width - 4);
  const y = (v) => height - 3 - (v / hi) * (height - 6);
  const onsetIndex = onset ? points.findIndex((p) => p.date >= onset) : -1;
  if (onsetIndex >= 0) svg.append(el('rect', { class: 'since', x: x(onsetIndex), y: 0, width: width - x(onsetIndex), height }));
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  svg.append(el('path', { class: onsetIndex >= 0 ? 'line hot' : 'line', d, 'stroke-width': 1.75 }));
  svg.append(el('circle', { class: onsetIndex >= 0 ? 'dot hot' : 'dot', cx: x(values.length - 1), cy: y(values[values.length - 1]), r: 2.75 }));
  return svg;
}

// o: { points, key, normal: {base, upper} | null, onset: date | null, axis(v), readout(p), label, readoutEl }
export function drawChart(host, o) {
  host.replaceChildren();
  const values = o.points.map((p) => p[o.key]).filter(Number.isFinite);
  if (!values.length) {
    host.textContent = 'No values in this range.';
    return;
  }

  const W = Math.max(260, Math.floor(host.clientWidth || 520));
  const H = 200;
  const m = { top: 14, right: 66, bottom: 26, left: 52 };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const first = o.points[0].date;
  const last = o.points[o.points.length - 1].date;
  const span = Math.max(1, dayOffset(first, last));

  const top = Math.max(...values, o.normal ? o.normal.upper : 0) * 1.1;
  const step = niceStep(top / 3);
  const yMax = Math.ceil(top / step) * step;
  const x = (d) => m.left + (dayOffset(first, d) / span) * pw;
  const y = (v) => m.top + ph - (v / yMax) * ph;

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `${o.label}. Use the left and right arrow keys to step through the days.` });

  for (let v = 0; v <= yMax + step / 2; v += step) {
    svg.append(el('line', { class: 'grid-line', x1: m.left, x2: m.left + pw, y1: y(v), y2: y(v) }));
    svg.append(el('text', { class: 'axis-text', x: m.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, o.axis(v)));
  }
  const mid = o.points[Math.floor(o.points.length / 2)].date;
  for (const [d, anchor] of [[first, 'start'], [mid, 'middle'], [last, 'end']]) {
    svg.append(el('text', { class: 'axis-text', x: x(d), y: H - 6, 'text-anchor': anchor }, fmt.day(d)));
  }

  if (o.normal) {
    const lower = Math.max(0, 2 * o.normal.base - o.normal.upper);
    svg.append(el('rect', { class: 'band', x: m.left, width: pw, y: y(o.normal.upper), height: Math.max(1, y(lower) - y(o.normal.upper)) }));
  }
  const onsetIndex = o.onset ? o.points.findIndex((p) => p.date >= o.onset) : -1;
  if (onsetIndex >= 0) {
    const x0 = Math.max(m.left, x(o.points[onsetIndex].date) - pw / span / 2);
    svg.append(el('rect', { class: 'since', x: x0, y: m.top, width: m.left + pw - x0, height: ph }));
  }

  svg.append(el('path', { class: 'line', d: pathFor(o.points, o.key, x, y) }));
  if (onsetIndex >= 0) svg.append(el('path', { class: 'line hot', d: pathFor(o.points, o.key, x, y, onsetIndex) }));

  // A short tick on the floor marks each day with no value.
  for (const p of o.points) {
    if (!Number.isFinite(p[o.key])) svg.append(el('line', { class: 'gap-mark', x1: x(p.date), x2: x(p.date), y1: y(0), y2: y(0) - 8 }));
  }

  const lastPoint = [...o.points].reverse().find((p) => Number.isFinite(p[o.key]));
  const hot = onsetIndex >= 0;
  svg.append(el('circle', { class: hot ? 'dot hot' : 'dot', cx: x(lastPoint.date), cy: y(lastPoint[o.key]), r: 3.5 }));
  svg.append(el('text', { class: hot ? 'end-label hot' : 'end-label', x: x(lastPoint.date) + 8, y: y(lastPoint[o.key]) + 4 }, o.axis(lastPoint[o.key])));

  // Hover, touch or keyboard: show one day at a time.
  const cursor = el('line', { class: 'cursor', y1: m.top, y2: m.top + ph, visibility: 'hidden' });
  const mark = el('circle', { class: 'dot', r: 4, visibility: 'hidden' });
  svg.append(cursor, mark);
  const catcher = el('rect', { x: m.left, y: m.top, width: pw, height: ph, fill: 'transparent' });
  svg.append(catcher);
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-describedby', o.readoutEl.id);

  let at = o.points.length - 1;
  const show = (i) => {
    at = i;
    const p = o.points[i];
    cursor.setAttribute('x1', x(p.date));
    cursor.setAttribute('x2', x(p.date));
    cursor.setAttribute('visibility', 'visible');
    if (Number.isFinite(p[o.key])) {
      mark.setAttribute('cx', x(p.date));
      mark.setAttribute('cy', y(p[o.key]));
      mark.setAttribute('visibility', 'visible');
    } else mark.setAttribute('visibility', 'hidden');
    o.readoutEl.textContent = o.readout(p);
  };
  const rest = () => {
    cursor.setAttribute('visibility', 'hidden');
    mark.setAttribute('visibility', 'hidden');
    at = o.points.length - 1;
    o.readoutEl.textContent = o.readout(lastPoint);
  };
  catcher.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const target = ((px - m.left) / pw) * span;
    let best = 0;
    o.points.forEach((p, i) => {
      if (Math.abs(dayOffset(first, p.date) - target) < Math.abs(dayOffset(first, o.points[best].date) - target)) best = i;
    });
    show(best);
  });
  catcher.addEventListener('pointerleave', () => { if (document.activeElement !== svg) rest(); });

  // Arrow keys step through the days; the readout is announced only while the chart has focus.
  svg.addEventListener('focus', () => { o.readoutEl.setAttribute('aria-live', 'polite'); show(at); });
  svg.addEventListener('blur', () => { o.readoutEl.setAttribute('aria-live', 'off'); rest(); });
  svg.addEventListener('keydown', (e) => {
    const n = o.points.length;
    const next = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: n - 1, PageDown: at - 7, PageUp: at + 7 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    show(Math.max(0, Math.min(n - 1, next)));
  });

  host.append(svg);
  rest();
}
