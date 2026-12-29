#!/usr/bin/env python3
"""Register injected package assets in Flutter's binary and web asset indexes.

Copying files alone does not make them visible to AssetManifest.listAssets(),
which Scene uses to discover flutter_scene_generated/manifest.json. Preserve
the SDK's existing entries (including image variants) and add the injected
package trees. Run after copying the build hook's outputs.
"""
import base64
import json
import struct
import sys
from pathlib import Path


class ManifestCodec:
    """StandardMessageCodec types used by Flutter asset manifests.

    Fail on unknown types rather than silently discarding SDK metadata.
    Numbers use native endianness, as in Flutter's StandardMessageCodec.
    """

    def __init__(self, data=b""):
        self.data = bytearray(data)
        self.offset = 0

    def take(self, length):
        end = self.offset + length
        if end > len(self.data):
            raise ValueError("Truncated asset manifest")
        result = self.data[self.offset:end]
        self.offset = end
        return result

    def size(self):
        value = self.take(1)[0]
        if value < 254:
            return value
        return struct.unpack("=H" if value == 254 else "=I", self.take(2 if value == 254 else 4))[0]

    def read(self):
        kind = self.take(1)[0]
        if kind == 0:
            return None
        if kind in (1, 2):
            return kind == 1
        if kind in (3, 4):
            return struct.unpack("=i" if kind == 3 else "=q", self.take(4 if kind == 3 else 8))[0]
        if kind == 6:
            self.take(-self.offset % 8)
            return struct.unpack("=d", self.take(8))[0]
        if kind == 7:
            return self.take(self.size()).decode("utf-8")
        if kind == 12:
            return [self.read() for _ in range(self.size())]
        if kind == 13:
            return {self.read(): self.read() for _ in range(self.size())}
        raise ValueError(f"Unsupported asset manifest codec type: {kind}")

    def write_size(self, size):
        if size < 254:
            self.data.append(size)
        else:
            self.data.append(254 if size <= 65535 else 255)
            self.data.extend(struct.pack("=H" if size <= 65535 else "=I", size))

    def write(self, value):
        if value is None:
            self.data.append(0)
        elif isinstance(value, bool):
            self.data.append(1 if value else 2)
        elif isinstance(value, int):
            small = -(2**31) <= value < 2**31
            self.data.append(3 if small else 4)
            self.data.extend(struct.pack("=i" if small else "=q", value))
        elif isinstance(value, float):
            self.data.append(6)
            self.data.extend(b"\0" * (-len(self.data) % 8))
            self.data.extend(struct.pack("=d", value))
        elif isinstance(value, str):
            data = value.encode("utf-8")
            self.data.append(7)
            self.write_size(len(data))
            self.data.extend(data)
        elif isinstance(value, (list, dict)):
            self.data.append(13 if isinstance(value, dict) else 12)
            self.write_size(len(value))
            if isinstance(value, dict):
                for key, item in value.items():
                    self.write(key)
                    self.write(item)
            else:
                for item in value:
                    self.write(item)
        else:
            raise ValueError(f"Unsupported asset manifest value: {type(value)}")


def index_assets(sdk_dir):
    assets = sdk_dir / "assets"
    binary = assets / "AssetManifest.bin"
    decoder = ManifestCodec(binary.read_bytes())
    manifest = decoder.read()
    if not isinstance(manifest, dict) or decoder.offset != len(decoder.data):
        raise ValueError("Invalid Flutter asset manifest")
    for package in ("flutter_scene", "scene3d", "scene", "scene_core"):
        for path in sorted((assets / "packages" / package).rglob("*")):
            if path.is_file() and not any(part.startswith(".") for part in path.relative_to(assets).parts):
                key = path.relative_to(assets).as_posix()
                manifest.setdefault(key, [{"asset": key}])
    missing = sorted({
        variant["asset"]
        for variants in manifest.values()
        for variant in variants
        if not (assets / variant["asset"]).is_file()
    })
    if missing:
        raise ValueError(f"Flutter asset manifest references missing files: {missing}")
    encoder = ManifestCodec()
    encoder.write(manifest)
    binary.write_bytes(encoder.data)
    # Flutter web loads this JSON string containing base64, not a JSON map.
    (assets / "AssetManifest.bin.json").write_text(
        json.dumps(base64.b64encode(encoder.data).decode("ascii"))
    )
    print(f"Indexed {len(manifest)} Flutter assets in {assets}")


if __name__ == "__main__":
    index_assets(Path(sys.argv[1]))
