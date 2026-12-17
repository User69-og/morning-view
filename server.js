// Start with: npm start   (or: node server.js)
// PORT, HOST and DATA_FILE can be set in the environment if the defaults do not suit.

import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createHandler } from './src/app.js';
import { loadStore } from './src/store.js';

const file = process.env.DATA_FILE ?? new URL('./data/service-usage.json', import.meta.url);
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';

let raw;
try {
  raw = JSON.parse(await readFile(file, 'utf8'));
} catch (err) {
  console.error(`Could not read the usage data (${file}): ${err.message}`);
  process.exit(1);
}

const store = loadStore(raw);
const server = http.createServer(createHandler(store));

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is busy. Try: PORT=${port + 1} npm start` : err.message);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`Morning view is running at http://localhost:${port}`);
  console.log(`${store.summary.rowsUsed} rows used from ${store.summary.rowsRead} read, ${store.issues.length} data notes.`);
});
