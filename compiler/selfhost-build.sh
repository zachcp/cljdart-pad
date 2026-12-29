#!/usr/bin/env bash
# Builds the self-hosted cljd compiler (no JVM) as WebAssembly into
# ../web/build/cljd-wasm: compiler.wasm and compiler.mjs, which the playground
# runs in a Web Worker (web/src/cljd_worker.js), plus the snapshot.edn and
# analyzer.edn they load.
#
# The JVM compile service supplies the compiler state, so start it first, fresh
# and with dev endpoints: CLJDPAD_DEV=1 clojure -M:serve 8790
# Samples that need packages missing from pubspec.yaml fail to compile; that
# is expected.
set -euo pipefail
cd "$(dirname "$0")"
url=${CLJDPAD_URL:-http://localhost:8790}

jeval() { curl -sf -X POST --data-binary "$1" "$url/eval" | jq -er '.value'; }
recompile() { curl -sf -X POST -d "{\"ns\":\"$1\"}" "$url/recompile" | jq -er '.lib'; }

# Snapshot the runtime namespaces before samples compile, since samples may
# contribute to them. Also generate the registry of compiled macros.
mkdir -p selfhost-out scratch/cljdpad
jeval '(do (load-file "src/cljdpad/selfhost.clj")
           (spit "selfhost-out/snapshot.edn" (cljdpad.selfhost/print-shared-edn (cljdpad.selfhost/snapshot)))
           (spit "scratch/cljdpad/host_fns.cljd" (cljdpad.selfhost/host-fns-source))
           :snapshot-written)'

# The self-hosted compiler cannot query Dart's analyzer, so it replays the
# answers the JVM's analyzer gave. Compile every sample and example to record
# them; code using Dart APIs none of them use falls back to the server.
find .cljd/samples ../web/examples -path '*/src/*.cljd' | sort | while read -r f; do
  jq -Rs '{source: .}' "$f" | curl -s -X POST --data-binary @- "$url/compile" |
    jq -r --arg f "$f" '"\(if .error then "skip" else "ok  " end) \($f)"'
done
jeval '(do (spit "selfhost-out/analyzer.edn" (cljdpad.selfhost/print-shared-edn (cljdpad.selfhost/analyzer-answers)))
           :analyzer-answers-written)'

# Compile the compiler itself, and its entrypoint, from cljd to Dart.
for ns in cljd.reader cljd.compiler cljdpad.host-fns cljdpad.selfhosted; do recompile "$ns"; done

# Plain dart2wasm against Flutter's web platform (the runtime imports
# package:flutter/foundation.dart), without flutter build's engine bootstrap,
# which needs a DOM and so cannot run in a worker.
out=../web/build/cljd-wasm
mkdir -p "$out"
dart_sdk="$(dirname "$(dirname "$(readlink -f "$(which flutter)")")")/bin/cache"
"$dart_sdk/dart-sdk/bin/dart" compile wasm --packages=.dart_tool/package_config.json \
  --extra-compiler-option=--platform="$dart_sdk/flutter_web_sdk/kernel/dart2wasm_platform.dill" \
  -O2 -Ddart.vm.product=true -Ddart.vm.profile=false \
  -o "$out/compiler.wasm" bin/selfhost_web.dart
rm -f "$out/compiler.wasm.map"
cp selfhost-out/snapshot.edn selfhost-out/analyzer.edn "$out/"
for f in compiler.wasm compiler.mjs snapshot.edn analyzer.edn; do gzip -6 -kf "$out/$f"; done
