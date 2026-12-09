"""Derive Extended v2 from the official ZIP Core in a runner temp directory.

The workflow fetches and verifies the official ZIP first. This program accepts
only that exact Core and the exact reviewed delta, and creates a new output.
It never changes the official file or publishes either complete Core.
"""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import re

OFFICIAL_SHA256 = "6d28e2208efbd521bf3f2e90c553e57b11c786e65564eababacb8cdf4f8050d8"
OFFICIAL_SIZE = 43150
DELTA_SHA256 = "9bfeb6da82ca8779272111519802f259e48ffe1b25fc6a4e5eddf0d44b961cb8"
EXTENDED_SHA256 = "25a8a9d8d0b6d05ac4a16023a2be5a22a5f820a735ce0b59b9b3eb0116f838b5"
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)\n$")


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def apply_unified(source: bytes, patch: bytes) -> bytes:
    """Apply a single exact-path unified diff without a shell or fuzzy match."""
    old = source.decode("utf-8").splitlines(keepends=True)
    lines = patch.decode("utf-8").splitlines(keepends=True)
    if lines[:2] != ["--- a/AttriGuard.py\n", "+++ b/AttriGuard.py\n"]:
        raise ValueError("DELTA_FILE_PATH_MISMATCH")
    output: list[str] = []
    cursor = 0
    index = 2
    last_new_end = 0
    while index < len(lines):
        match = HUNK.fullmatch(lines[index])
        if match is None:
            raise ValueError("DELTA_HUNK_HEADER_INVALID")
        old_start, old_count, new_start, new_count = (
            int(match[1]), int(match[2] or "1"),
            int(match[3]), int(match[4] or "1"),
        )
        next_cursor = old_start - 1 if old_count else old_start
        if next_cursor < cursor or next_cursor > len(old):
            raise ValueError("DELTA_HUNK_ORDER_INVALID")
        output.extend(old[cursor:next_cursor])
        if len(output) != new_start - 1:
            raise ValueError("DELTA_NEW_LINE_OFFSET_INVALID")
        cursor = next_cursor
        index += 1
        consumed = produced = 0
        while index < len(lines) and not lines[index].startswith("@@ "):
            line = lines[index]
            if not line or line[0] not in " +-" or not line.endswith("\n"):
                raise ValueError("DELTA_HUNK_LINE_INVALID")
            content = line[1:]
            if line[0] in " -":
                if cursor >= len(old) or old[cursor] != content:
                    raise ValueError("DELTA_CONTEXT_MISMATCH")
                cursor += 1
                consumed += 1
            if line[0] in " +":
                output.append(content)
                produced += 1
            index += 1
        if consumed != old_count or produced != new_count:
            raise ValueError("DELTA_HUNK_LENGTH_MISMATCH")
        if len(output) <= last_new_end:
            raise ValueError("DELTA_HUNK_OVERLAP")
        last_new_end = len(output)
    if last_new_end == 0:
        raise ValueError("DELTA_EMPTY")
    output.extend(old[cursor:])
    return "".join(output).encode("utf-8")


def derive(official: Path, delta: Path, dest: Path, runner_temp: Path) -> dict:
    root = runner_temp.resolve(strict=True)
    src = official.resolve(strict=True)
    parent = dest.parent.resolve(strict=True)
    if runner_temp.is_symlink() or official.is_symlink() or delta.is_symlink() or \
            dest.is_symlink() or not src.is_relative_to(root) or \
            not parent.is_relative_to(root) or src == dest or dest.exists():
        raise ValueError("EXTENDED_CORE_TEMP_BOUNDARY_INVALID")
    original = official.read_bytes()
    patch = delta.read_bytes()
    if len(original) != OFFICIAL_SIZE or digest(original) != OFFICIAL_SHA256:
        raise ValueError("OFFICIAL_CORE_SHA_OR_SIZE_MISMATCH")
    if digest(patch) != DELTA_SHA256:
        raise ValueError("EXTENDED_DELTA_SHA_MISMATCH")
    derived = apply_unified(original, patch)
    if digest(derived) != EXTENDED_SHA256:
        raise ValueError("EXTENDED_CORE_SHA_MISMATCH")
    with dest.open("xb") as target:
        target.write(derived)
    return {
        "status": "EXTENDED_CORE_DERIVED_FROM_OFFICIAL",
        "official_sha256": OFFICIAL_SHA256,
        "delta_sha256": DELTA_SHA256,
        "extended_sha256": EXTENDED_SHA256,
        "output_path": str(dest),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--official", type=Path, required=True)
    parser.add_argument("--delta", type=Path, required=True)
    parser.add_argument("--dest", type=Path, required=True)
    parser.add_argument("--runner-temp", type=Path, required=True)
    args = parser.parse_args()
    result = derive(args.official, args.delta, args.dest, args.runner_temp)
    print("EXTENDED_CORE_DERIVED_FROM_OFFICIAL=" + result["extended_sha256"])


if __name__ == "__main__":
    main()
