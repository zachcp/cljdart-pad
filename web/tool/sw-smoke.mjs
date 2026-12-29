// Exercise an existing visitor upgrading while a previous SDK is still fresh
// in the HTTP cache. Uses the real asset worker and startup helper.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const worker = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
const startup = readFileSync(new URL('../src/service_worker.js', import.meta.url), 'utf8');
let upgraded = false;
const sdkRequests = [];
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/sw.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.setHeader('Cache-Control', 'no-cache');
    response.end(upgraded
      ? worker + "\nself.addEventListener('install', e => e.waitUntil(new Promise(r => setTimeout(r, 300))));"
      : "self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));");
  } else if (path === '/service_worker.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(startup);
  } else if (path === '/precompressed.json') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(['dartpad_sdk/sdk.tar']));
  } else if (path === '/dartpad_sdk/sdk.tar.gz') {
    const etag = upgraded ? '"sdk-new"' : '"sdk-old"';
    sdkRequests.push(request.headers['if-none-match'] ?? null);
    response.setHeader('ETag', etag);
    response.setHeader('Cache-Control', 'public, max-age=3600');
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304).end();
    } else {
      response.end(gzipSync(upgraded ? 'new-sdk-with-flutter_gpu' : 'old-sdk-without-flutter_gpu'));
    }
  } else if (path === '/dartpad_sdk/sdk.tar') {
    response.writeHead(404).end('The old worker does not serve the compressed SDK');
  } else {
    response.setHeader('Content-Type', 'text/html');
    response.end('<script type="module">import {prepareServiceWorker} from "./service_worker.js"; globalThis.prepare = prepareServiceWorker;</script>');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => typeof globalThis.prepare === 'function');
  await page.evaluate(async () => {
    // Prime a long-lived compressed SDK entry, then install an old controller.
    await (await fetch('dartpad_sdk/sdk.tar.gz')).arrayBuffer();
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    }
  });
  upgraded = true;
  const result = await page.evaluate(async () => {
    await globalThis.prepare();
    return (await fetch('dartpad_sdk/sdk.tar')).text();
  });
  assert.equal(result, 'new-sdk-with-flutter_gpu', 'An existing visitor must receive the updated SDK');
  assert.equal(await page.evaluate(async () => (await fetch('dartpad_sdk/sdk.tar')).text()), result);
  assert.ok(sdkRequests.includes('"sdk-new"'), 'An unchanged SDK should be revalidated with its ETag');
  console.log('Cached SDK upgrade passed: new worker activated, updated SDK loaded, unchanged SDK revalidated');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
