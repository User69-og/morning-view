// The same API as the local server, as a Cloudflare Pages Function. It only wraps src/api.js.
// The data is cleaned once when the function starts, and every request reads from memory.

import data from '../../data/service-usage.json';
import { HttpError, api } from '../../src/api.js';
import { loadStore } from '../../src/store.js';

const store = loadStore(data);

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: HEADERS });

export function onRequest({ request }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return respond(405, { error: 'read-only' });
  const url = new URL(request.url);
  try {
    return respond(200, api(store, url.pathname, url.searchParams));
  } catch (err) {
    if (err instanceof HttpError) return respond(err.status, { error: err.message });
    console.error(err);
    return respond(500, { error: 'server error' });
  }
}
