import { addDays } from '../src/dates.js';

export const day = (i) => addDays('2026-10-01', i);

export function row(overrides = {}) {
  return { date: day(0), service: 'api', region: 'r1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 1, ...overrides };
}

// n days of one service. make(i) can return any fields to override for day i.
export function days(service, n, make = () => ({}), region = 'r1') {
  return Array.from({ length: n }, (_, i) =>
    row({
      date: day(i),
      service,
      region,
      requests: 1000 + (i % 5) * 20,
      errors: 10 + (i % 2),
      p95_ms: 100 + (i % 3) * 2,
      cost_usd: 1 + (i % 4) * 0.01,
      ...make(i),
    }),
  );
}
