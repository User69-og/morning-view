// Turns clean rows into the things the page needs: one series per service, a "is it getting worse"
// verdict per service, and the few headline numbers.
//
// How "getting worse" is decided, in plain words:
//   - Each service is judged against its own earlier days, never against other services.
//   - Only rates are compared (errors per request, p95, cost per request). Raw counts drop by about
//     40% on weekends, so counts would raise a false alarm every Saturday.
//   - "Normal" is the median of the earlier days, with a margin made of three things; the largest wins:
//     three robust standard deviations, a relative margin, and a minimum absolute margin.
//     The relative and absolute margins stop a very steady service from alarming on a trivial change.
//   - "Now" is the median of the last 3 days, so one odd day cannot flag a service on its own.
//     A single day that is far outside normal is still reported, as a spike.

import { addDays, daysBetween, isWeekend } from './dates.js';
import { fmt } from '../public/format.js';
import { median, robustSigma, sum, theilSen } from './stats.js';

export const RULES = {
  errorRate: { label: 'Error rate', rel: 0.5, abs: 0.001 },
  p95: { label: 'p95 latency', rel: 0.4, abs: 20 },
  costPer1k: { label: 'Cost per 1,000 requests', rel: 0.3, abs: 0.02 },
};
const RECENT_DAYS = 3;
const WEEK = 7;
const MIN_DAYS = 10; // 3 recent days plus at least 7 earlier ones to call normal
const TREND_DAYS = 14;

export function buildSeries(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.service)) map.set(r.service, { service: r.service, region: r.region, points: [] });
    map.get(r.service).points.push({
      date: r.date,
      requests: r.requests,
      errors: r.errors,
      errorRate: r.requests > 0 ? r.errors / r.requests : null,
      p95: r.p95Ms,
      costUsd: r.costUsd,
      costPer1k: r.costUsd != null && r.requests > 0 ? (r.costUsd / r.requests) * 1000 : null,
      flags: r.flags,
    });
  }
  for (const s of map.values()) s.points.sort((a, b) => (a.date < b.date ? -1 : 1));
  return map;
}

const inRange = (points, from, to) => points.filter((p) => p.date >= from && p.date <= to);

const rateOf = (points) => {
  const requests = sum(points.map((p) => p.requests));
  return requests > 0 ? sum(points.map((p) => p.errors)) / requests : NaN;
};

const costPer1kOf = (points) => {
  const priced = points.filter((p) => p.costUsd != null);
  const requests = sum(priced.map((p) => p.requests));
  return requests > 0 ? (sum(priced.map((p) => p.costUsd)) / requests) * 1000 : NaN;
};

// What counts as normal for one metric, and the line above which it is not.
export function normalRange(values, rule) {
  const base = median(values);
  const sigma = Math.max(robustSigma(values), 0.05 * base); // floor so a flat series is not hair-trigger
  const upper = base + Math.max(3 * sigma, rule.rel * base, rule.abs);
  return { base, sigma, upper };
}

// Index of the first day of the unbroken run that ends today and stays above the line.
// One dip back under the line is forgiven, and a missing day does not break the run.
export function runStart(values, upper) {
  let i = values.length - 1;
  if (!(values[i] > upper)) return -1;
  let start = i;
  let forgiven = false;
  while (i >= 0) {
    const v = values[i];
    if (v > upper) {
      start = i;
      i--;
    } else if (!Number.isFinite(v)) {
      i--;
    } else if (!forgiven && values[i - 1] > upper) {
      forgiven = true;
      i--;
    } else break;
  }
  return start;
}

// The honest figure for a few days taken together: total errors over total requests, and so on.
function combined(metric, points) {
  if (metric === 'errorRate') return rateOf(points);
  if (metric === 'costPer1k') return costPer1kOf(points);
  return median(points.map((p) => p.p95));
}

export function analyzeService(series, { from, to }) {
  const pts = inRange(series.points, from, to);
  const week = pts.filter((p) => p.date > addDays(to, -WEEK));
  const recent = pts.slice(-RECENT_DAYS);

  const result = {
    service: series.service,
    region: series.region,
    days: pts.length,
    status: 'unknown',
    severity: 0,
    flags: [],
    normal: {},
    onset: null,
    text: '',
    now: {
      errorRate: rateOf(recent),
      p95: median(recent.map((p) => p.p95)),
      costPer1k: costPer1kOf(week),
      spend7: week.some((p) => p.costUsd != null) ? sum(week.map((p) => p.costUsd)) : NaN,
    },
    points: pts.map((p) => ({ date: p.date, errorRate: p.errorRate, p95: p.p95, flags: p.flags })),
  };
  if (pts.length < MIN_DAYS) return result;

  // Earlier days are everything except the last week. On a short range, everything except the last 3 days.
  const earlier = pts.length - WEEK >= WEEK ? pts.slice(0, pts.length - WEEK) : pts.slice(0, pts.length - RECENT_DAYS);

  for (const [metric, rule] of Object.entries(RULES)) {
    const values = earlier.map((p) => p[metric]);
    if (values.filter(Number.isFinite).length < 5) continue;
    const range = normalRange(values, rule);
    result.normal[metric] = { base: range.base, upper: range.upper };

    // The trigger is the median of the last 3 daily values, so one odd day cannot flag a service by itself.
    // The figure shown is the three days combined, which is the honest total.
    const series30 = pts.map((p) => p[metric]);
    const latest = series30[series30.length - 1];
    const sustained = median(recent.map((p) => p[metric])) > range.upper;
    const now = combined(metric, recent);
    // A single day counts as a spike if it is far out: five deviations, or double normal, or twice the minimum margin.
    const spike = !sustained && latest > range.base + Math.max(5 * range.sigma, range.base, 2 * rule.abs);
    if (!sustained && !spike) continue;

    const startIdx = sustained ? runStart(series30, range.upper) : series30.length - 1;
    const trendPairs = pts.slice(-TREND_DAYS).map((p) => [daysBetween(pts[0].date, p.date), p[metric]]);
    const slope = theilSen(trendPairs);
    result.flags.push({
      metric,
      label: rule.label,
      kind: sustained ? 'sustained' : 'spike',
      value: sustained ? now : latest,
      normal: range.base,
      upper: range.upper,
      since: pts[startIdx >= 0 ? startIdx : series30.length - 1].date,
      rising: sustained && slope > 0.02 * range.base,
    });
    result.severity += Math.min(10, ((sustained ? now : latest) - range.base) / range.sigma);
  }

  if (Object.keys(result.normal).length) {
    result.status = result.flags.length ? 'worse' : 'steady';
    if (result.flags.length) {
      result.onset = result.flags.map((f) => f.since).sort()[0];
      result.text = describe(result.flags);
    }
  }
  return result;
}

const FORMAT = { errorRate: fmt.pct, p95: fmt.ms, costPer1k: fmt.usd };

const NOUN = { errorRate: 'the error rate was', p95: 'p95 latency was', costPer1k: 'cost per 1,000 requests was' };
const COUNT = { 1: 'It has', 2: 'Both have', 3: 'All three have' };

function describe(flags) {
  const phrase = (f) => `${NOUN[f.metric]} ${FORMAT[f.metric](f.value)} (normally ${FORMAT[f.metric](f.normal)})`;
  const sustained = flags.filter((f) => f.kind === 'sustained');
  const spikes = flags.filter((f) => f.kind === 'spike');
  const out = [];
  if (sustained.length) out.push(`Over the last ${RECENT_DAYS} days ${fmt.list(sustained.map(phrase))}.`);
  if (spikes.length) out.push(`On the latest day ${fmt.list(spikes.map(phrase))}.`);
  if (sustained.length) {
    const since = sustained.map((f) => f.since).sort()[0];
    const many = sustained.length > 1;
    const rising = sustained.some((f) => f.rising);
    out.push(
      `${COUNT[sustained.length]} been outside ${many ? 'their' : 'its'} normal range since ${fmt.day(since)}` +
        `${rising ? (many ? ' and are still rising' : ' and is still rising') : ''}.`,
    );
  }
  return out.join(' ');
}

// The three numbers at the top: how many services need a look, the error rate, and spend.
// Both rates are for the last 7 days against the 7 before. Seven days always hold two weekend days,
// so the two weeks are comparable. Error rate is total errors over total requests, not an average of rates.
export function headline(seriesList, analyses, { from, to }) {
  const window = (offset) => {
    const from = addDays(to, -(offset + WEEK - 1));
    const end = addDays(to, -offset);
    const points = seriesList.flatMap((s) => inRange(s.points, from, end));
    const days = new Set(points.map((p) => p.date)).size;
    return { points, days };
  };
  const cur = window(0);
  const prev = window(WEEK);
  const enough = (w) => w.days >= 5;
  const spendOf = (w) => sum(w.points.map((p) => p.costUsd));
  const change = (a, b) => (b > 0 ? (a - b) / b : null);

  const flagged = analyses.filter((a) => a.status === 'worse');
  const judged = analyses.filter((a) => a.status !== 'unknown');
  return {
    attention: { count: flagged.length, of: judged.length, names: flagged.map((a) => a.service) },
    onset: flagged.length ? flagged.map((a) => a.onset).sort()[0] : null,
    history: trailingWeeks(seriesList, from, to),
    errorRate: {
      current: enough(cur) ? rateOf(cur.points) : null,
      previous: enough(prev) ? rateOf(prev.points) : null,
      change: enough(cur) && enough(prev) ? change(rateOf(cur.points), rateOf(prev.points)) : null,
    },
    spend: {
      current: enough(cur) ? spendOf(cur) : null,
      previous: enough(prev) ? spendOf(prev) : null,
      change: enough(cur) && enough(prev) ? change(spendOf(cur), spendOf(prev)) : null,
      partial: cur.points.some((p) => p.costUsd == null),
    },
  };
}

// For every day from the seventh onward: the error rate and the spend of the 7 days ending that day.
// This is the number in the headline drawn over time, so its last point is the headline figure itself.
function trailingWeeks(seriesList, from, to) {
  const out = [];
  for (let d = addDays(from, WEEK - 1); d <= to; d = addDays(d, 1)) {
    const points = seriesList.flatMap((s) => inRange(s.points, addDays(d, -(WEEK - 1)), d));
    if (new Set(points.map((p) => p.date)).size < 5) continue;
    out.push({ date: d, errorRate: rateOf(points), spend: sum(points.map((p) => p.costUsd)) });
  }
  return out;
}

function lead(analyses, scopedTo) {
  const judged = analyses.filter((a) => a.status !== 'unknown');
  if (!judged.length) {
    return {
      tone: 'unknown',
      title: 'Not enough days to compare.',
      body: `Checking for a change needs at least ${MIN_DAYS} days in the range. Widen it and this page will say what to look at.`,
    };
  }
  const worse = judged.filter((a) => a.status === 'worse');
  if (!worse.length) {
    return {
      tone: 'calm',
      title: scopedTo ? `${scopedTo}: inside its normal range.` : 'Nothing needs a look this morning.',
      body: scopedTo
        ? 'Over the last 3 days it is inside its normal range, judged against its own earlier days.'
        : 'Every service is inside its normal range over the last 3 days, judged against its own earlier days.',
    };
  }
  const names = worse.map((a) => a.service);
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  const rest = worse.slice(1).map((a) => a.service);
  return {
    tone: 'worse',
    title: scopedTo ? `Look at ${scopedTo}.` : `Look at ${fmt.list(shown)} first.`,
    body:
      worse[0].text +
      (rest.length ? ` Also outside normal range: ${fmt.list(rest)}.` : scopedTo ? '' : ' Nothing else is outside its normal range.'),
  };
}

const bySeverity = (a, b) => (b.severity - a.severity) || (a.service < b.service ? -1 : 1);

export function overview(store, { from, to, service }) {
  const list = [...store.series.values()].filter((s) => !service || s.service === service);
  const analyses = list.map((s) => analyzeService(s, { from, to })).sort(bySeverity);
  return {
    range: { from, to },
    headline: headline(list, analyses, { from, to }),
    lead: lead(analyses, service || null),
    services: analyses,
  };
}

// Weekend traffic against weekday traffic, per service, then the middle value.
export function weekendShare(rows) {
  const per = new Map();
  for (const r of rows) {
    if (!per.has(r.service)) per.set(r.service, { we: [], wd: [] });
    per.get(r.service)[isWeekend(r.date) ? 'we' : 'wd'].push(r.requests);
  }
  const ratios = [...per.values()].filter((v) => v.we.length && v.wd.length).map((v) => median(v.we) / median(v.wd));
  return ratios.length ? median(ratios) : NaN;
}
