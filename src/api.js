// The read-only API as plain functions: no Node-only imports, so the same code runs on the local server
// (src/app.js) and as a Cloudflare Pages Function (functions/api/[[route]].js).

import { analyzeService, overview } from './analyze.js';
import { isISODate } from './dates.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// from and to are optional. Out-of-range dates are pulled back to the data, but an
// unreadable date or a reversed range is the caller's mistake and gets a 400.
function readRange(store, params) {
  let from = params.get('from') || store.range.min;
  let to = params.get('to') || store.range.max;
  for (const [name, value] of [['from', from], ['to', to]]) {
    if (!isISODate(value)) throw new HttpError(400, `${name} must be a date like 2026-10-30`);
  }
  if (from > to) throw new HttpError(400, 'from is after to');
  if (from < store.range.min) from = store.range.min;
  if (to > store.range.max) to = store.range.max;
  if (from > to) throw new HttpError(400, 'that range has no data');
  return { from, to };
}

function readService(store, params) {
  const name = params.get('service');
  if (!name) return null;
  if (!store.series.has(name)) throw new HttpError(404, `no service called "${name}"`);
  return name;
}

export function api(store, pathname, params) {
  if (pathname === '/api/meta') {
    return {
      range: store.range,
      services: store.services,
      rowsRead: store.summary.rowsRead,
      rowsUsed: store.summary.rowsUsed,
    };
  }
  if (pathname === '/api/quality') return { summary: store.summary, issues: store.issues };
  if (pathname === '/api/overview') {
    const range = readRange(store, params);
    return overview(store, { ...range, service: readService(store, params) });
  }
  if (pathname === '/api/series') {
    const name = readService(store, params);
    if (!name) throw new HttpError(400, 'service is required');
    const analysis = analyzeService(store.series.get(name), readRange(store, params));
    const notes = store.issues.filter((i) => i.rows.some((r) => r.service === name));
    return { ...analysis, notes };
  }
  throw new HttpError(404, 'no such endpoint');
}
