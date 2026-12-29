// Serves precompressed files on static hosts such as GitHub Pages.
//
// The DartPad SDK fetches sdk.tar (113 MB) and flutter_web.js (130 MB) by
// fixed names, and a static host cannot send their gzipped copies with
// Content-Encoding. The site build (build-site.sh) ships only the `.gz` copy
// of such files and lists them in precompressed.json; for those, this fetches
// the `.gz` and decompresses it in the browser. Without precompressed.json
// (the compile service serves gzip itself), it passes every request through.
const types = {
  js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm',
  json: 'application/json', tar: 'application/x-tar', edn: 'text/plain; charset=utf-8',
};

let precompressed;
const listed = () => (precompressed ??= fetch('precompressed.json', { cache: 'no-cache' })
  .then((r) => (r.ok ? r.json() : []))
  .then((paths) => new Set(paths.map((p) => new URL(p, self.registration.scope).pathname)))
  .catch(() => new Set()));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    // Pages caches fixed filenames. Revalidate them so a newly deployed
    // runtime cannot boot against an older SDK tarball or module summary.
    if (!(await listed()).has(url.pathname)) return fetch(e.request, { cache: 'no-cache' });
    const compressedUrl = new URL(url);
    compressedUrl.pathname += '.gz';
    const gz = await fetch(compressedUrl, { cache: 'no-cache' });
    if (!gz.ok) return gz;
    const type = types[url.pathname.split('.').pop()] ?? 'application/octet-stream';
    return new Response(gz.body.pipeThrough(new DecompressionStream('gzip')), {
      headers: { 'content-type': type, 'cache-control': 'no-cache' },
    });
  })());
});
