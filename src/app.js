// The HTTP layer: a small JSON API and the static page. Built on node:http so there is nothing to install.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, api } from './api.js';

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
