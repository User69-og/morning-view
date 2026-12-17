// Turns the raw usage rows into rows that are safe to compute with, and keeps a plain list of
// everything that looked wrong and what was done about it. Nothing is dropped silently:
// every change is listed, and changed rows carry a flag the page can show.
//
// The rules, in the order they run:
//   1. A row that is not usable at all is set aside.
//   2. Spellings of a service name are merged (the most common spelling wins).
//   3. Exact duplicate rows are collapsed to one.
//   4. Two different rows for one service and day: if one only differs by spelling, work out
//      whether it really belongs to another service that has no row that day.
//   5. A negative cost is a sign error only if its size matches that service's usual cost.
//   6. A missing p95 stays missing. It is never turned into 0 or copied from a neighbour.
//   7. Rows are sorted, and gaps in the days are listed.

import { addDays, daysBetween, isISODate } from './dates.js';
import { median } from './stats.js';

const COST_RATIO_RANGE = [0.75, 1.33]; // a flipped cost must sit within this factor of the usual cost per request
const MAX_PROFILE_DISTANCE = 0.25; // average log ratio, roughly "within 28%"
const MIN_PROFILE_GAP = 3; // the new service must fit three times better than the claimed one

function shapeProblem(r) {
  if (!r || typeof r !== 'object') return 'not an object';
  if (!isISODate(r.date)) return 'date is not a valid YYYY-MM-DD';
  if (typeof r.service !== 'string' || !r.service.trim()) return 'no service name';
  if (typeof r.region !== 'string' || !r.region.trim()) return 'no region';
  if (!Number.isFinite(r.requests) || r.requests < 0) return 'requests is not a count';
  if (!Number.isFinite(r.errors) || r.errors < 0 || r.errors > r.requests) return 'errors is not between 0 and requests';
  if (r.p95_ms != null && !Number.isFinite(r.p95_ms)) return 'p95_ms is not a number';
  if (r.cost_usd != null && !Number.isFinite(r.cost_usd)) return 'cost_usd is not a number';
  return null;
}

const rowId = (r) => ({ service: r.service, date: r.date });

export function cleanUsage(raw) {
  const issues = [];
  const input = Array.isArray(raw) ? raw : [];

  // 1. Usable rows only.
  const rows = [];
  const unusable = [];
  input.forEach((r, i) => {
    const problem = shapeProblem(r);
    if (problem) {
      unusable.push({ index: i, problem });
      return;
    }
    rows.push({
      order: i,
      date: r.date,
      claimed: r.service.trim(),
      service: r.service.trim(),
      region: r.region.trim(),
      requests: r.requests,
      errors: r.errors,
      p95: Number.isFinite(r.p95_ms) && r.p95_ms > 0 ? r.p95_ms : null,
      cost: Number.isFinite(r.cost_usd) ? r.cost_usd : null,
      flags: [],
    });
  });
  if (unusable.length) {
    issues.push({
      kind: 'unusable_rows',
      severity: 'excluded',
      title: 'Rows that could not be read',
      found: `${unusable.length} row(s) were not valid: ${unusable.map((u) => `#${u.index + 1} (${u.problem})`).join(', ')}.`,
      did: 'Left them out. They are not part of any figure.',
      rows: [],
    });
  }

  // Rows that arrive out of date order. Only reported here, sorting happens at the end.
  const outOfOrder = [];
  let latestSeen = '';
  for (const r of rows) {
    if (r.date < latestSeen) outOfOrder.push(rowId(r));
    else latestSeen = r.date;
  }

  // 2. One spelling per service. The most common spelling wins, ties go to the lowercase one.
  const spellings = new Map();
  for (const r of rows) {
    const key = r.claimed.toLowerCase();
    if (!spellings.has(key)) spellings.set(key, new Map());
    const counts = spellings.get(key);
    counts.set(r.claimed, (counts.get(r.claimed) ?? 0) + 1);
  }
  const canonical = new Map();
  for (const [key, counts] of spellings) {
    const best = [...counts].sort((a, b) => b[1] - a[1] || (a[0] === key ? -1 : 1))[0][0];
    canonical.set(key, best);
  }
  for (const r of rows) {
    r.service = canonical.get(r.claimed.toLowerCase());
    r.respelled = r.service !== r.claimed;
  }

  // 3. Exact duplicates.
  const seen = new Set();
  const duplicates = [];
  const kept = [];
  for (const r of rows) {
    const id = [r.date, r.service, r.region, r.requests, r.errors, r.p95, r.cost].join('|');
    if (seen.has(id)) duplicates.push(r);
    else {
      seen.add(id);
      kept.push(r);
    }
  }
  if (duplicates.length) {
    issues.push({
      kind: 'duplicate_row',
      severity: 'fixed',
      title: 'Exact duplicate rows',
      found: duplicates.map((r) => `${r.service} on ${r.date} appears twice with identical values`).join('; ') + '.',
      did: 'Kept one copy. Keeping both would count that day\'s requests and spend twice.',
      rows: duplicates.map(rowId),
    });
  }

  // 4. Two different rows for one service and day.
  const groups = new Map();
  for (const r of kept) {
    const k = `${r.date}|${r.service}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const settled = [];
  const contested = [];
  for (const group of groups.values()) {
    if (group.length === 1) settled.push(group[0]);
    else contested.push(group);
  }

  const services = [...canonical.values()];
  const profiles = buildProfiles(settled, services);
  const have = new Set(settled.map((r) => `${r.date}|${r.service}`));
  const reassigned = [];
  const conflicts = [];

  for (const group of contested) {
    const real = group.filter((r) => !r.respelled);
    const lookalikes = group.filter((r) => r.respelled);
    if (real.length !== 1 || !lookalikes.length) {
      conflicts.push(...group);
      continue;
    }
    settled.push(real[0]);
    have.add(`${real[0].date}|${real[0].service}`);
    for (const r of lookalikes) {
      const home = findHome(r, services, have, profiles);
      if (home) {
        reassigned.push({ row: r, from: r.service, evidence: home.evidence });
        r.service = home.service;
        r.region = profiles.get(home.service)?.region ?? r.region;
        r.flags.push('service-inferred');
        settled.push(r);
        have.add(`${r.date}|${r.service}`);
      } else {
        conflicts.push(r);
      }
    }
  }
  if (reassigned.length) {
    for (const { row, from, evidence } of reassigned) {
      issues.push({
        kind: 'service_reassigned',
        severity: 'fixed',
        title: 'A row with the wrong service label',
        found:
          `The row for ${row.date} is labelled "${row.claimed}". Lower-casing it would give ${from} two rows that day, ` +
          `and its figures (${evidence.fits}) do not look like ${from} (${evidence.doesNotFit}). ` +
          `${row.service} is the only service with no row that day, and its usual figures match.`,
        did:
          `Counted it as ${row.service} and marked it as inferred. If that is wrong, ${row.service} is missing one day ` +
          `and ${from} is unaffected either way.`,
        rows: [rowId(row)],
      });
    }
  }
  if (conflicts.length) {
    issues.push({
      kind: 'conflicting_rows',
      severity: 'excluded',
      title: 'Different rows for the same service and day',
      found: `${conflicts.length} row(s) disagree about the same service and day and nothing says which is right.`,
      did: 'Left them out of every figure.',
      rows: conflicts.map(rowId),
    });
  }

  // Rows whose only problem was a different spelling are renamed without fuss, but still listed.
  const renamed = settled.filter((r) => r.respelled && !r.flags.includes('service-inferred'));
  if (renamed.length) {
    issues.push({
      kind: 'name_normalised',
      severity: 'fixed',
      title: 'Service names spelled two ways',
      found: renamed.map((r) => `"${r.claimed}" on ${r.date}`).join(', ') + ' differ only in capital letters.',
      did: 'Merged them under the most common spelling.',
      rows: renamed.map(rowId),
    });
  }

  // 5 and 6. Cost and p95.
  const negative = [];
  const costGone = [];
  const p95Gone = [];
  for (const r of settled) {
    if (r.cost != null && r.cost < 0) {
      const usual = profiles.get(r.service)?.unit;
      const ratio = usual > 0 && r.requests > 0 ? -r.cost / r.requests / usual : NaN;
      if (ratio >= COST_RATIO_RANGE[0] && ratio <= COST_RATIO_RANGE[1]) {
        negative.push({ row: r, shown: r.cost, ratio });
        r.cost = -r.cost;
        r.flags.push('cost-sign-fixed');
      } else {
        costGone.push({ row: r, shown: r.cost });
        r.cost = null;
        r.flags.push('cost-missing');
      }
    } else if (r.cost == null) {
      costGone.push({ row: r, shown: null });
      r.flags.push('cost-missing');
    }
    if (r.p95 == null) {
      p95Gone.push(r);
      r.flags.push('p95-missing');
    }
  }
  for (const { row, shown, ratio } of negative) {
    issues.push({
      kind: 'cost_sign_fixed',
      severity: 'fixed',
      title: 'A negative cost',
      found:
        `${row.service} on ${row.date} reports a cost of ${shown}. Spend cannot be negative, and the size is right: ` +
        `${Math.abs(shown)} over ${row.requests.toLocaleString('en-US')} requests is within ${Math.round(Math.abs(1 - ratio) * 100)}% of that service's usual cost per request.`,
      did: `Read it as a sign error and used ${Math.abs(shown)}. The row is marked as corrected.`,
      rows: [rowId(row)],
    });
  }
  if (costGone.length) {
    issues.push({
      kind: 'cost_missing',
      severity: 'excluded',
      title: 'Costs that could not be trusted',
      found: `${costGone.length} row(s) have a cost that is missing or negative with a size that does not fit.`,
      did: 'Left the cost out of spend figures and marked it as unknown. Requests and errors still count.',
      rows: costGone.map((c) => rowId(c.row)),
    });
  }
  if (p95Gone.length) {
    issues.push({
      kind: 'p95_missing',
      severity: 'kept',
      title: 'Missing p95 latency',
      found: p95Gone.map((r) => `${r.service} on ${r.date}`).join(' and ') + ' have no p95 value.',
      did:
        'Kept the rows for requests, errors and spend, and left p95 out of every latency figure. Charts show a gap. ' +
        'Using 0 would make the service look fast, and copying a neighbour would invent a number.',
      rows: p95Gone.map(rowId),
    });
  }

  // 7. Order, then gaps.
  settled.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service < b.service ? -1 : 1));
  if (outOfOrder.length) {
    issues.push({
      kind: 'out_of_order',
      severity: 'fixed',
      title: 'Rows out of date order',
      found: outOfOrder.map((r) => `The ${r.service} row for ${r.date}`).join('; ') + ' sits after later dates in the file.',
      did: 'Sorted by date and service. Nothing was lost.',
      rows: outOfOrder,
    });
  }
  const gaps = findGaps(settled);
  if (gaps.length) {
    issues.push({
      kind: 'missing_day',
      severity: 'kept',
      title: 'Days with no row',
      found: gaps.map((g) => `${g.service} has no row for ${g.date}`).join('; ') + '.',
      did: 'Left the gap as it is. Missing days are not filled with zeros.',
      rows: gaps,
    });
  }

  const out = settled.map((r) => ({
    date: r.date,
    service: r.service,
    region: r.region,
    requests: r.requests,
    errors: r.errors,
    p95Ms: r.p95,
    costUsd: r.cost,
    flags: r.flags,
  }));

  return {
    rows: out,
    issues,
    summary: { rowsRead: input.length, rowsUsed: out.length, services: [...new Set(out.map((r) => r.service))].sort() },
  };
}

// What a typical day looks like for each service, from rows nobody argues about.
function buildProfiles(rows, services) {
  const profiles = new Map();
  for (const service of services) {
    const mine = rows.filter((r) => r.service === service);
    if (!mine.length) continue;
    profiles.set(service, {
      region: mine[0].region,
      requests: median(mine.map((r) => r.requests)),
      p95: median(mine.map((r) => r.p95)),
      unit: median(mine.filter((r) => r.cost > 0 && r.requests > 0).map((r) => r.cost / r.requests)),
    });
  }
  return profiles;
}

// How far a row sits from a service's usual day, as an average log ratio across the figures we have.
function distance(r, p) {
  const parts = [];
  if (p.requests > 0 && r.requests > 0) parts.push(Math.abs(Math.log(r.requests / p.requests)));
  if (Number.isFinite(p.p95) && r.p95) parts.push(Math.abs(Math.log(r.p95 / p.p95)));
  if (p.unit > 0 && r.cost > 0 && r.requests > 0) parts.push(Math.abs(Math.log(r.cost / r.requests / p.unit)));
  return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : Infinity;
}

// A mislabelled row may belong to exactly one service: the only one with no row that day.
// It is moved only if that service fits well and fits much better than the one named on the row.
function findHome(r, services, have, profiles) {
  const open = services.filter((s) => !have.has(`${r.date}|${s}`));
  if (open.length !== 1) return null;
  const home = profiles.get(open[0]);
  const claimed = profiles.get(r.service);
  if (!home || !claimed || home.region !== r.region) return null;
  const near = distance(r, home);
  const far = distance(r, claimed);
  if (near > MAX_PROFILE_DISTANCE || near * MIN_PROFILE_GAP > far) return null;
  const round = (n) => Math.round(n).toLocaleString('en-US');
  return {
    service: open[0],
    evidence: {
      fits: `${round(r.requests)} requests, ${r.p95 ?? 'no'} ms p95`,
      doesNotFit: `about ${round(claimed.requests)} requests, ${Math.round(claimed.p95)} ms p95`,
    },
  };
}

function findGaps(rows) {
  if (!rows.length) return [];
  const first = rows[0].date;
  const last = rows[rows.length - 1].date;
  const bySvc = new Map();
  for (const r of rows) {
    if (!bySvc.has(r.service)) bySvc.set(r.service, new Set());
    bySvc.get(r.service).add(r.date);
  }
  const gaps = [];
  for (const [service, dates] of bySvc) {
    for (let i = 0; i <= daysBetween(first, last); i++) {
      const d = addDays(first, i);
      if (!dates.has(d)) gaps.push({ service, date: d });
    }
  }
  return gaps;
}
