// The HTTP layer: a small JSON API and the static page. Built on node:http so there is nothing to install.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeService, overview } from './analyze.js';
import { isISODate } from './dates.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:",
};

class HttpError extends Error {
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

function api(store, pathname, params) {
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

export function createHandler(store) {
  return async function handle(req, res) {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'read-only');
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        send(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(api(store, url.pathname, url.searchParams)), 'no-cache');
        return;
      }
      await serveFile(req, res, url.pathname);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      send(req, res, status, 'application/json; charset=utf-8', JSON.stringify({ error: status === 500 ? 'server error' : err.message }), 'no-store');
    }
  };
}

async function serveFile(req, res, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    throw new HttpError(400, 'bad path');
  }
  const file = path.join(PUBLIC_DIR, relative);
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(PUBLIC_DIR) || !type) throw new HttpError(404, 'not found');
  let body;
  try {
    body = await readFile(file);
  } catch {
    throw new HttpError(404, 'not found');
  }
  send(req, res, 200, type, body, 'no-cache');
}

function send(req, res, status, type, body, cache) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': cache, ...SECURITY });
  res.end(req.method === 'HEAD' ? undefined : body);
}
