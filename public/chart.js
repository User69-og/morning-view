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

// ceiling: the line above which this service counts as worse. The chart is drawn from 0 up to a little
// past that line, so a steady service stays low and calm, and a service that crosses the line visibly climbs.
export function sparkline(points, key, { hot = false, label = '', ceiling = 0, width = 92, height = 22 } = {}) {
  const svg = el('svg', { class: 'spark', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
  const values = points.map((p) => p[key]);
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return svg;
  const lo = 0;
  const hi = Math.max(...finite, ceiling * 1.25);
  const span = hi - lo || 1;
  const x = (i) => 2 + (i / (values.length - 1)) * (width - 4);
  const y = (v) => height - 3 - ((v - lo) / span) * (height - 6);
  let d = '';
  let down = false;
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) {
      down = false;
      return;
    }
    d += `${down ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    down = true;
  });
  svg.append(el('path', { d, class: hot ? 'line hot' : 'line', 'stroke-width': 1.5 }));
  const lastIndex = values.map(Number.isFinite).lastIndexOf(true);
  svg.append(el('circle', { cx: x(lastIndex).toFixed(1), cy: y(values[lastIndex]).toFixed(1), r: 2.4, class: hot ? 'dot hot' : 'dot' }));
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

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.label });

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

  // Hover or touch: show one day at a time.
  const cursor = el('line', { class: 'cursor', y1: m.top, y2: m.top + ph, visibility: 'hidden' });
  const mark = el('circle', { class: 'dot', r: 4, visibility: 'hidden' });
  svg.append(cursor, mark);
  const catcher = el('rect', { x: m.left, y: m.top, width: pw, height: ph, fill: 'transparent' });
  svg.append(catcher);

  const rest = () => {
    cursor.setAttribute('visibility', 'hidden');
    mark.setAttribute('visibility', 'hidden');
    o.readoutEl.textContent = o.readout(lastPoint);
  };
  catcher.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const target = ((px - m.left) / pw) * span;
    let best = o.points[0];
    for (const p of o.points) if (Math.abs(dayOffset(first, p.date) - target) < Math.abs(dayOffset(first, best.date) - target)) best = p;
    cursor.setAttribute('x1', x(best.date));
    cursor.setAttribute('x2', x(best.date));
    cursor.setAttribute('visibility', 'visible');
    if (Number.isFinite(best[o.key])) {
      mark.setAttribute('cx', x(best.date));
      mark.setAttribute('cy', y(best[o.key]));
      mark.setAttribute('visibility', 'visible');
    } else mark.setAttribute('visibility', 'hidden');
    o.readoutEl.textContent = o.readout(best);
  });
  catcher.addEventListener('pointerleave', rest);

  host.append(svg);
  rest();
}
