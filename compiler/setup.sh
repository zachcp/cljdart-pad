#!/usr/bin/env bash
# Prepares the compile service: a patched ClojureDart checkout in .cljd and the
# resolved Dart project that cljd's analyzer reads package APIs from.
# Requires: git, java, the clojure CLI, and Flutter 3.50.4 (Dart 3.14.4) on PATH.
set -euo pipefail
cd "$(dirname "$0")"

CLJD_SHA=8f9787e48f0559e61951f17e87e265072de30ce5

if [ ! -d .cljd ]; then
  git clone --quiet https://github.com/Tensegritics/ClojureDart.git .cljd
  git -C .cljd checkout --quiet "$CLJD_SHA"
  for p in patches/*.patch; do git -C .cljd apply "../$p"; done
fi

flutter pub get

# Playground namespaces are written here; it must exist before the JVM starts
# for the class loader to search it.
mkdir -p scratch
