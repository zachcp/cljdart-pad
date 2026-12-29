# ClojureDart Pad (spike)

An interactive playground for the [ClojureDart samples](https://github.com/Tensegritics/ClojureDart/tree/main/samples):
edit ClojureDart in the browser and run it as a Flutter app, with hot reload.

```text
browser                                        compile service (JVM)
───────                                        ─────────────────────
CodeMirror + clojure-mode
  │ cljd source
  ▼
cljd worker (self-hosted cljd compiler, Wasm)
  │ Dart source      ── fallback: POST /compile ─▶ warm cljd compiler
  ▼                                              + cljd Dart analyzer
DartPad worker (dart2wasm)
  in-memory workspace, pub, DDC: Dart → JS
sandboxed iframe: Flutter web, hot reload
```

Everything runs in the browser. cljd → Dart runs in a Web Worker holding the
self-hosted cljd compiler (0.1–0.3 s per compile). Code it can't compile
goes to the server, which needs the JVM; see the self-hosted compiler section
for its limits. Dart → JS compilation, package resolution, and running go
through [`package:dartpad`](https://pub.dev/packages/dartpad), the Dart 3.14
DartPad SDK that runs the Dart compiler and pub as WebAssembly in a second
Web Worker. The console says which compiler handled each run.

## Layout

- `build-site.sh`: builds the static site (see below).
- `.github/workflows/pages.yml`: builds, tests, and deploys it to GitHub Pages.
- `compiler/`: the compile service (`src/cljdpad/server.clj`). It also serves
  the static site so the browser talks to one origin.
  - `patches/`: changes to ClojureDart `8f9787e` (see below).
  - `src/cljdpad/selfhost.clj`, `src/cljdpad/selfhosted.cljd`,
    `bin/selfhost_web.dart`, `selfhost-build.sh`: the self-hosted compiler
    (see below).
  - `pubspec.yaml`: the packages playground code can `:require`.
- `web/`: the static site.
  - `src/bridge.dart`: drives the DartPad worker and sandbox from JS
    (`globalThis.cljdpadRuntime`).
  - `src/app.js`, `src/index.html`, `src/style.css`: the UI.
  - `src/cljd_worker.js`: runs the self-hosted cljd compiler, which
    `compiler/selfhost-build.sh` builds into `build/cljd-wasm/`.
  - `src/sw.js`: serves the large precompressed files on static hosts.
  - `examples/`: the playground's own examples, listed after the upstream
    samples, with the scene examples last (each is `<name>/src/.../*.cljd`).
  - `tool/build.mjs`: builds `build/`, including `samples.json` from
    `examples/` and the ClojureDart repo's samples.
  - `tool/smoke.mjs`: runs every sample in Chromium, prints which compiler
    handled it, and fails if one does not start.

## Build and run

Needs Java 21, the Clojure CLI, Node, Python 3, `jq`, and Flutter 3.50.4
(Dart 3.14.4) on `PATH`, plus about 8 GB of RAM.

```sh
./build-site.sh site                    # ~10 min; static site in site/ (~53 MB)
python3 -m http.server -d site 8000     # open http://localhost:8000/
```

`build-site.sh` clones and patches ClojureDart, builds the DartPad SDK (Dart
and Flutter for the browser), and briefly runs the JVM compile service to
compile the cljd runtime and build the self-hosted compiler. It then
precompiles the runtime into the SDK, which saves the browser about 4 s on
the first run. The result needs no server: ClojureDart and Dart both compile
in the browser.

Flutter Scene shaders are built by a temporary Flutter app that runs the
package build hook. After copying those outputs into the DartPad SDK,
`web/tool/index_pkg_assets.py` registers the package assets in both
`AssetManifest.bin` and `AssetManifest.bin.json`. Scene discovers its generated
manifest through this index; serving the shader files alone is insufficient.
The Dash example loads its GLB from the SDK's local assets and waits for the
model before revealing the scene. Its console reports resource and model load
times separately.

Large files ship only gzipped. Static hosts can't send them with
`Content-Encoding`, so `web/src/sw.js`, a service worker, decompresses the
files listed in `precompressed.json`.
The worker revalidates fixed asset URLs and startup waits for worker updates,
so returning visitors receive the SDK that matches the deployed runtime.

Cmd/Ctrl-Enter runs (hot reload), Shift-Cmd/Ctrl-Enter hot restarts. Run
hot restarts on its own when a top-level `def` value changed, since Dart hot
reload keeps the values of top-level fields it already computed. The
browser tab needs ~2 GB of memory while DDC compiles Flutter.

To also compile on the server code the in-browser compiler can't handle (Dart
APIs the samples don't use), run the compile service after a build. It serves
`web/build` plus `/compile`:

```sh
cd compiler && clojure -M:serve 8790    # open http://localhost:8790/
```

## Deploy to GitHub Pages

`.github/workflows/pages.yml` runs `build-site.sh` on every push and pull
request, starts every sample from the built site in Chromium, and deploys
`main` to GitHub Pages. In the repository's settings, set Pages' source to
"GitHub Actions". A cold build takes about 15 minutes; caches cut that by
reusing the DartPad SDK and dependencies.

Scene smoke checks also wait for a rendered frame and Dash's model load, and
fail on resource errors or empty scenes. To run just these checks against the
deployed site:

```sh
cd web
CLJDPAD_SCENES_ONLY=1 node tool/smoke.mjs https://zachcp.github.io/cljdart-pad/
```

## Self-hosted compiler (no JVM)

The cljd compiler (`cljd.compiler`, a `.cljc` file) also compiles as
ClojureDart, so it runs as Dart: on the Dart VM, and in the browser as
WebAssembly (`web/build/cljd-wasm/compiler.wasm`, 1.3 MB, 0.4 MB gzipped),
which the playground runs in a Web Worker. It compiles every sample the JVM
compiler does; the Dart it emits analyzes the same as the JVM compiler's
output. It is built with plain `dart compile wasm` against Flutter's web
platform, not `flutter build web`, whose engine bootstrap needs a DOM.

The JVM normally evaluates macros, `:inline` fns, and type information on the
host. The Dart build replaces each:

- Built-in macros and `:inline` fns: the compiler's own compiled versions,
  registered by `cljdpad.host-fns` (generated). User code may not define
  macros.
- Compiler state after the runtime namespaces compiled:
  `selfhost-out/snapshot.edn`, printed by `cljdpad.selfhost/print-shared-edn`
  so each repeated subtree is printed once (24.7 MB of EDN becomes 2.2 MB).
- Dart analyzer answers: those the JVM's analyzer gave while compiling the
  samples and examples, in `selfhost-out/analyzer.edn`. The playground sends
  code that uses other Dart APIs, or `cljd.*` namespaces outside the
  runtime, to the server instead.

In Chromium it loads in about 2 s, in parallel with the DartPad SDK, and
compiles a sample in 0.1–0.3 s. To build it, start the compile service with
`CLJDPAD_DEV=1`, run `compiler/selfhost-build.sh`, and restart the service
without `CLJDPAD_DEV`; `build-site.sh` does all of this. To run it on the samples on the Dart VM:

```sh
cd compiler
CLJD_SAMPLES=.cljd/samples CLJD_OUT=/tmp/selfhost-out flutter test test/selfhost_test.dart
```

## ClojureDart patches

Pinned to upstream `8f9787e` (Dart 3.14 support), which already includes the
analyzer and `chunk-next` fixes earlier versions of this spike patched.

- `0001`: the cljd reader failed on whitespace, a comment, or `#_` before a
  closing delimiter (`[a ]`), and read `%1`/`%&` wrongly.
- `0002`: makes `cljd.compiler` compile as ClojureDart (`#?(:cljd ...)`
  replacements for Java APIs, no host evaluation, a predeclare pass for
  forward references) and fixes a few compiler bugs found on the way.
