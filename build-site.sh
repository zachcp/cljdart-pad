#!/usr/bin/env bash
# Builds ClojureDart Pad as a static site in $1 (default: site/), for GitHub
# Pages or any static host. ClojureDart compiles in the browser (self-hosted
# compiler, WebAssembly) and so does Dart (DartPad SDK); there is no server.
#
# Requires: git, curl, jq, python3, Java 21, the Clojure CLI, Node, and
# Flutter 3.50.4 (Dart 3.14.4) on PATH. Needs ~8 GB of RAM and ~10 minutes.
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
out="$(mkdir -p "${1:-site}" && cd "${1:-site}" && pwd)"
flutter_root="$(dirname "$(dirname "$(readlink -f "$(which flutter)")")")"
port=${CLJDPAD_BUILD_PORT:-8790}
export CLJDPAD_URL="http://localhost:$port"

cd "$root"
compiler/setup.sh
(cd web && dart pub get && npm ci && npm run build)

# DartPad SDK: Dart and Flutter compiled for the browser. Reused when it was
# built from the same Flutter.
flutter_version="$(jq -r .frameworkVersion "$flutter_root/bin/cache/flutter.version.json")"
if [ "$(jq -r .properties.flutterVersion web/build/dartpad_sdk/version.json 2>/dev/null)" != "$flutter_version" ]; then
  rm -rf web/build/dartpad_sdk
  (cd web && dart run dartpad setup flutter -o build/dartpad_sdk --flutter-root "$flutter_root")
  rm -rf web/build/dartpad_sdk/devtools web/build/dartpad_sdk/*.map
fi

# dartpad setup bundles only the SDK packages it knows about; flutter_gpu (and
# anything else under bin/cache/pkg) is missing, so add it back for flutter_scene.
python3 web/tool/inject_sdk_pkg.py web/build/dartpad_sdk flutter_gpu "$flutter_root"
python3 web/tool/inject_pkg_assets.py web/build/dartpad_sdk compiler/.dart_tool/package_config.json

# flutter_scene's engine shader bundles are compiled by its build hook and ship
# empty in the pub package. Build them in a throwaway app (the hook runs during
# `flutter build web`) so the SDK can serve them for web.
tmp=/tmp/fscene_hook_bundles
rm -rf "$tmp" && mkdir -p "$tmp"
(
  cd "$tmp"
  flutter create --project-name fscene_hook_bundles --platforms web . >/dev/null
  flutter pub remove flutter_lints >/dev/null 2>&1 || true
  for p in flutter_web_plugins flutter_localizations integration_test; do flutter pub add "$p" --sdk=flutter >/dev/null; done
  flutter pub add material_ui cupertino_ui cupertino_icons flutter_scene >/dev/null
  dart run flutter_scene:init >/dev/null
  mkdir -p assets
  curl -fsSL -o assets/dash.glb https://raw.githubusercontent.com/bdero/flutter_scene/master/examples/assets_src/dash.glb
  python3 "$root/web/tool/add_app_asset.py" pubspec.yaml assets/dash.glb
  flutter build web --debug >/dev/null || flutter build web --debug >/dev/null
)
# Keep the manifest and its files together, including app-generated scenes,
# engine bundles, package data, and the raw Dash asset used by the example.
cp -r "$tmp"/build/web/assets/. web/build/dartpad_sdk/assets/
rm -rf "$tmp"

# Scene discovers generated manifests through Flutter's asset index. Assets
# copied after dartpad setup must be registered in both native and web indexes.
python3 web/tool/index_pkg_assets.py web/build/dartpad_sdk

# The JVM compile service compiles the cljd runtime and builds the
# self-hosted compiler's inputs. It is only needed during the build.
(cd compiler && CLJDPAD_DEV=1 exec clojure -M:serve "$port") > /tmp/cljdpad-build-service.log 2>&1 &
service=$!
trap 'kill $service 2>/dev/null || true' EXIT
for _ in $(seq 120); do curl -sf -o /dev/null "$CLJDPAD_URL/runtime.json" && break; sleep 2; done
curl -sf "$CLJDPAD_URL/runtime.json" -o web/build/runtime.json ||
  { tail -40 /tmp/cljdpad-build-service.log; exit 1; }
compiler/selfhost-build.sh
kill $service

# Precompile the runtime into the SDK (this also gzips the files it changes),
# then gzip the other large files the browser loads.
web/tool/precompile_runtime.py "$flutter_root"
large="$(cd web/build && find dartpad_sdk cljd-wasm -type f -size +100k \
  \( -name '*.js' -o -name '*.mjs' -o -name '*.wasm' -o -name '*.tar' -o -name '*.edn' \) | sort)"
for f in $large; do [ -f "web/build/$f.gz" ] || gzip -6 -k "web/build/$f"; done

# Copy the site. Large files ship only gzipped: sw.js decompresses each file
# listed in precompressed.json, since static hosts cannot send them with
# Content-Encoding.
rm -rf "$out" && mkdir -p "$out"
cp -r web/build/. "$out/"
rm -f "$out/bridge.js.deps"
for f in $large; do rm "$out/$f"; done
printf '%s\n' $large | jq -Rn '[inputs]' > "$out/precompressed.json"
touch "$out/.nojekyll"
echo "Built $(du -sh "$out" | cut -f1) site in $out"
