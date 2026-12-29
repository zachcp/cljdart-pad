#!/usr/bin/env python3
"""Injects an extra Flutter SDK package into the DartPad SDK's sdk.tar.

dartpad setup bundles only the SDK packages it knows about. flutter_gpu lives
in bin/cache/pkg and is missing, so `pub get` in the browser worker cannot
resolve flutter_scene, which depends on flutter_gpu from sdk. This adds the
package (pubspec.yaml + lib/) to /sdk/bin/cache/pkg/<name> and regenerates
sdk.tar.gz when it exists.
"""
import gzip
import shutil
import sys
import tarfile
from pathlib import Path

sdk_dir = Path(sys.argv[1])
pkg_name = sys.argv[2] if len(sys.argv) > 2 else "flutter_gpu"
flutter_root = Path(sys.argv[3] if len(sys.argv) > 3 else "/opt/homebrew/share/flutter")
tar_path = sdk_dir / "sdk.tar"
src = flutter_root / "bin" / "cache" / "pkg" / pkg_name
prefix = f"/sdk/bin/cache/pkg/{pkg_name}/"


def add_pkg(tf: tarfile.TarFile) -> int:
    count = 0

    def add(path: Path, arc: str) -> None:
        nonlocal count
        ti = tf.gettarinfo(str(path))
        ti.name = arc
        ti.uid = ti.gid = 0
        ti.uname = ti.gname = ""
        ti.mode = 0o644
        with open(path, "rb") as fh:
            tf.addfile(ti, fh)
        count += 1

    add(src / "pubspec.yaml", prefix + "pubspec.yaml")
    lib = src / "lib"
    for f in sorted(lib.rglob("*")):
        if f.is_file():
            add(f, prefix + "lib/" + str(f.relative_to(lib)))
    return count


tmp = tar_path.with_suffix(".tar.new")
with tarfile.open(tar_path) as src_tf, tarfile.open(tmp, "w") as dst:
    for m in src_tf:
        if m.name.startswith(prefix):
            continue
        fobj = src_tf.extractfile(m) if m.isfile() else None
        dst.addfile(m, fobj)
    added = add_pkg(dst)
shutil.move(tmp, tar_path)
gz = sdk_dir / "sdk.tar.gz"
if gz.exists():
    with open(tar_path, "rb") as fh_in, gzip.open(gz, "wb", compresslevel=6) as fh_out:
        shutil.copyfileobj(fh_in, fh_out)
print(f"injected {added} files for {pkg_name}")
