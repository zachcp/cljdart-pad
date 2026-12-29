#!/usr/bin/env python3
"""Precompiles the cljd runtime into the DartPad SDK in build/dartpad_sdk.

Without this, the browser compiles cljd/core.dart (2.2 MB of Dart) and the
rest of the runtime with DDC on every first run, which is most of its time.
This does what `dart run dartpad setup flutter` does for package:flutter:

1. DDC compiles the runtime libraries into cljd_runtime.js, which the app
   iframe loads after flutter_web.js (listed in sandbox.js).
2. kernel_worker writes their summary, cljd_runtime.dill, into sdk.tar, and
   the SDK config lists it as a summary module, so the in-browser DDC links
   against it instead of compiling the runtime sources.

Run it after `dart run dartpad setup flutter` (and after the gzip step in
the README, which this redoes for the files it changes), with the compile
service's runtime already written to compiler/lib/cljd-out. Rerun it
whenever the runtime or the Flutter SDK changes.

Usage: tool/precompile_runtime.py <flutter-root>
"""
import gzip
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile

web = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
compiler = os.path.join(web, '..', 'compiler')
sdk_dir = os.path.join(web, 'build', 'dartpad_sdk')
dart_sdk = os.path.join(sys.argv[1], 'bin', 'cache', 'dart-sdk')

MODULE = 'cljd_runtime'
SUMMARY = f'/sdk/cljd/{MODULE}.dill'
CONFIG = '.dartpad_config.json'  # DartPadConfig.defaultDartPadConfigPath
OUTLINE = 'sdk/bin/cache/dart-sdk/lib/_internal/ddc_outline.dill'
FLUTTER = 'sdk/bin/cache/flutter_web_sdk/kernel/flutter_web.dill'

# The libraries the compile service's /runtime.json sends (server.clj runtime-nses).
sources = [
    f'package:cljdpad_compile/cljd-out/cljd/{name}.dart'
    for name in ['core', 'string', 'flutter', 'walk', 'set', 'dart/isolates']
]
packages = os.path.join(compiler, '.dart_tool', 'package_config.json')
tar_path = os.path.join(sdk_dir, 'sdk.tar')

with tempfile.TemporaryDirectory() as tmp:
    # Link against the exact summaries the in-browser compiler uses.
    with tarfile.open(tar_path) as tar:
        for name in (OUTLINE, FLUTTER):
            member = tar.getmember('/' + name)
            with open(os.path.join(tmp, os.path.basename(name)), 'wb') as f:
                f.write(tar.extractfile(member).read())
    outline = os.path.join(tmp, os.path.basename(OUTLINE))
    flutter = os.path.join(tmp, os.path.basename(FLUTTER))

    # Same flags `dartpad setup flutter` compiles flutter_web.js with.
    js = os.path.join(tmp, f'{MODULE}.js')
    subprocess.run([
        os.path.join(dart_sdk, 'bin', 'dart'),
        os.path.join(dart_sdk, 'bin', 'snapshots', 'dartdevc.dart.snapshot'),
        '-s', outline, '-s', f'{flutter}=flutter_web',
        '--modules=ddc', '--canary', '--experimental-emit-debug-metadata',
        '--track-creation-locations', f'--module-name={MODULE}',
        f'--packages={packages}', '-o', js, *sources,
    ], check=True, cwd=compiler)

    dill = os.path.join(tmp, f'{MODULE}.dill')
    subprocess.run([
        os.path.join(dart_sdk, 'bin', 'dartaotruntime'),
        os.path.join(dart_sdk, 'bin', 'snapshots', 'kernel_worker_aot.dart.snapshot'),
        '--target', 'ddc', '--summary-only', '--track-creation-locations',
        '--packages-file', packages, '--dart-sdk-summary', outline,
        '--input-summary', flutter, '--output', dill,
        *[a for s in sources for a in ('--source', s)],
    ], check=True, cwd=compiler)

    shutil.copy(js, os.path.join(sdk_dir, f'{MODULE}.js'))

    # Rewrite sdk.tar with the summary added and the config pointing at it.
    # Rerunning replaces both, so this is safe to repeat.
    new_tar = tar_path + '.new'
    with tarfile.open(tar_path) as src, tarfile.open(new_tar, 'w', format=src.format) as dst:
        for member in src.getmembers():
            if member.name.lstrip('/') == SUMMARY.lstrip('/'):
                continue
            data = src.extractfile(member) if member.isfile() else None
            if member.name.lstrip('/') == CONFIG:
                config = json.load(data)
                config.setdefault('summaryModules', {})[SUMMARY] = MODULE
                body = json.dumps(config).encode()
                member.size = len(body)
                data = io.BytesIO(body)
            dst.addfile(member, data)
        info = tarfile.TarInfo(SUMMARY)
        info.size = os.path.getsize(dill)
        with open(dill, 'rb') as f:
            dst.addfile(info, f)
    os.replace(new_tar, tar_path)

# Load the runtime in the app iframe right after Flutter.
sandbox = os.path.join(sdk_dir, 'sandbox.js')
text = open(sandbox).read()
entry = f"'./{MODULE}.js',"
if entry not in text:
    anchor = "'./flutter_web.js',"
    assert text.count(anchor) == 1, 'sandbox.js layout changed'
    text = text.replace(anchor, f'{anchor}\n    {entry}')
    open(sandbox, 'w').write(text)

for name in ('sdk.tar', 'sandbox.js', f'{MODULE}.js'):
    path = os.path.join(sdk_dir, name)
    with open(path, 'rb') as f, gzip.open(path + '.gz', 'wb', compresslevel=6) as out:
        shutil.copyfileobj(f, out)
print('Precompiled the cljd runtime into', sdk_dir)
