// Web Worker running the self-hosted cljd compiler (WebAssembly), so
// ClojureDart compiles to Dart in the browser without blocking the page.
// Built by compiler/selfhost-build.sh into build/cljd-wasm/.
//
// Posts {type: 'ready', ms} once loaded, or {type: 'failed', error}.
// Takes {id, source}; replies {id, ns, lib, dart, ms} or {id, error, ms}.
const base = new URL('cljd-wasm/', self.location.href);

const ready = (async () => {
  const t0 = performance.now();
  const { compileStreaming } = await import(new URL('compiler.mjs', base).href);
  const [app, snapshot, analyzer] = await Promise.all([
    compileStreaming(fetch(new URL('compiler.wasm', base))),
    fetch(new URL('snapshot.edn', base)).then((r) => r.text()),
    fetch(new URL('analyzer.edn', base)).then((r) => r.text()),
  ]);
  (await app.instantiate({})).invokeMain();
  self.cljdpadCompiler.load(snapshot, analyzer);
  return performance.now() - t0;
})();

ready.then(
  (ms) => self.postMessage({ type: 'ready', ms }),
  (e) => self.postMessage({ type: 'failed', error: String(e?.stack ?? e) }),
);

self.onmessage = async ({ data: { id, source } }) => {
  await ready;
  const t0 = performance.now();
  try {
    const [ns, lib, out] = self.cljdpadCompiler.compile(source);
    const ms = performance.now() - t0;
    self.postMessage(ns ? { id, ns, lib, dart: out, ms } : { id, error: out, ms });
  } catch (e) {
    self.postMessage({ id, error: String(e?.stack ?? e), ms: performance.now() - t0 });
  }
};
