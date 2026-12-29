#!/usr/bin/env python3
"""Adds an app asset entry to a Flutter pubspec's flutter section."""
import sys
import re
from pathlib import Path


def add_asset(pub, asset):
    text = pub.read_text()
    if re.search(r"^\s+-\s+" + re.escape(asset) + r"\s*$", text, re.M):
        return
    flutter = re.search(r"^flutter:\s*\n", text, re.M)
    if flutter is None:
        text += f"\nflutter:\n  assets:\n    - {asset}\n"
    else:
        # flutter_scene:init already adds flutter.assets. Extend that list;
        # a second assets mapping would make the pubspec invalid YAML.
        tail = text[flutter.end():]
        next_section = re.search(r"^[^\s#]", tail, re.M)
        section_end = flutter.end() + (next_section.start() if next_section else len(tail))
        section = text[flutter.end():section_end]
        assets = re.search(r"^  assets:[ \t]*\n", section, re.M)
        if assets:
            position = flutter.end() + assets.end()
            text = text[:position] + f"    - {asset}\n" + text[position:]
        else:
            text = text[:section_end] + f"  assets:\n    - {asset}\n" + text[section_end:]
    pub.write_text(text)
    print("added", asset)


if __name__ == "__main__":
    add_asset(Path(sys.argv[1]), sys.argv[2])
