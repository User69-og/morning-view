// Everything the server needs, built once at start-up: cleaned rows, one series per service,
// the list of data notes, and the date range. Requests only read from this, so each one is cheap.

import { buildSeries, weekendShare } from './analyze.js';
import { cleanUsage } from './clean.js';

export function loadStore(raw) {
  const { rows, issues, summary } = cleanUsage(raw);
  const series = buildSeries(rows);
  const dates = rows.map((r) => r.date).sort();

  const notes = [...issues];
  const share = weekendShare(rows);
  if (Number.isFinite(share)) {
    notes.push({
      kind: 'weekend_dip',
      severity: 'note',
      title: 'Weekend traffic is lower',
      found: `Weekend traffic is about ${Math.round(share * 100)}% of weekday traffic. That is a pattern in the data, not a fault.`,
      did: 'Compared rates (errors per request, p95, cost per request) and whole weeks, so a quiet Saturday is never read as an improvement or a drop.',
      rows: [],
    });
  }

  return {
    rows,
    series,
    issues: notes,
    summary,
    range: { min: dates[0] ?? null, max: dates[dates.length - 1] ?? null },
    services: [...series.values()].map((s) => ({ name: s.service, region: s.region })).sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}
