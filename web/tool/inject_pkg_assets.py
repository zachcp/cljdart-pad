#!/usr/bin/env python3
"""Copies Flutter Scene package assets into the DartPad SDK's assets/packages.

The browser worker resolves package: URLs like package:scene3d/assets/ltc.bin
against <sdk>/assets/packages/<pkg>/..., but dartpad setup only harvests the
packages its dummy app knew about. flutter_scene and friends were added later,
so their assets 404 and Scene never finishes loading. Copies the known asset
roots from the resolved package roots in compiler/.dart_tool/package_config.json.
"""
import json
import shutil
import sys
from pathlib import Path

sdk_dir = Path(sys.argv[1])
pkg_config = Path(sys.argv[2])
allow = {"flutter_scene": ["flutter_scene_generated"], "scene3d": ["assets"], "scene": [], "scene_core": []}
cfg = json.loads(pkg_config.read_text())
dest_root = sdk_dir / "assets" / "packages"
copied = 0
for entry in cfg["packages"]:
    name = entry["name"]
    dirs = allow.get(name)
    if not dirs:
        continue
    root = Path(entry["rootUri"].replace("file://", ""))
    pkg_dest = dest_root / name
    for d in dirs:
        src = root / d
        if not src.exists():
            continue
        dst = pkg_dest / d
        if src.is_dir():
            shutil.copytree(src, dst, dirs_exist_ok=True)
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        copied += 1
print(f"copied asset roots for {name}")
