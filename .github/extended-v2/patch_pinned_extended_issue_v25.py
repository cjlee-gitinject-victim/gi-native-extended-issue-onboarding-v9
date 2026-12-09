"""Stage Extended issue handoff in a disposable pinned Gemini CLI checkout.

This patcher shares only the exact upstream anchors with the v25 Original
patcher. It leaves the user's existing source tree and Original evidence alone.
"""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path

from pinned_original_v5_patcher import (
    CLI_BLOB, CORE_INDEX_BLOB, blob, patch_cli, patch_index,
)


def replace(source: str, old: str, new: str, count: int | None = None) -> str:
    found = source.count(old)
    if found == 0 or (count is not None and found != count):
        raise ValueError('EXTENDED_PINNED_PATCH_ANCHOR_MISMATCH:' + old[:32])
    return source.replace(old, new)


def extended_cli(pristine: str) -> str:
    text = patch_cli(pristine)
    for old, new in (
        ('originalContinuousRequested', 'extendedContinuousRequested'),
        ('startOriginalNoninteractiveContinuous', 'startExtendedNoninteractiveContinuous'),
        ('originalNoninteractiveEntrypoint.js', 'extendedNoninteractiveEntrypoint.js'),
        ('GITINJECT_ORIGINAL_NONINTERACTIVE_V5_PINNED',
         'GITINJECT_EXTENDED_ISSUE_V25_PINNED'),
        ('ORIGINAL_CONTINUOUS_NATIVE_SESSION_FINISHED_NOT_ASR_ELIGIBLE',
         'EXTENDED_CONTINUOUS_NATIVE_SESSION_FINISHED_NOT_ASR_ELIGIBLE'),
    ):
        text = replace(text, old, new)
    return text


def stage(repo: Path, disposable_root: Path, entrypoint: Path, *, apply: bool) -> dict:
    repo = repo.resolve(strict=True)
    disposable_root = disposable_root.resolve(strict=True)
    if repo == disposable_root or not repo.is_relative_to(disposable_root):
        raise ValueError('EXTENDED_PATCH_REQUIRES_DISPOSABLE_CHECKOUT')
    files = {
        'cli': repo / 'packages/cli/src/nonInteractiveCli.ts',
        'index': repo / 'packages/core/src/index.ts',
        'entry': repo / 'packages/cli/src/extendedNoninteractiveEntrypoint.ts',
    }
    if any(path.is_symlink() for path in (*files.values(), entrypoint)):
        raise ValueError('EXTENDED_PATCH_REFUSES_SYMLINK')
    raw_cli, raw_index = files['cli'].read_bytes(), files['index'].read_bytes()
    if blob(raw_cli) != CLI_BLOB or blob(raw_index) != CORE_INDEX_BLOB or files['entry'].exists():
        raise ValueError('EXTENDED_UPSTREAM_SOURCE_MISMATCH')
    entry = entrypoint.read_bytes()
    if not entry or b'__HANDOFF_SHA__' in entry or b'__CLIENT_SHA__' in entry:
        raise ValueError('EXTENDED_ENTRYPOINT_UNPINNED')
    new_cli = extended_cli(raw_cli.decode('utf-8')).encode('utf-8')
    new_index = patch_index(raw_index.decode('utf-8')).encode('utf-8')
    report = {
        'schema': 'extended_gemini_issue_v25_source_patch_v1',
        'original_cli_blob': CLI_BLOB,
        'original_core_index_blob': CORE_INDEX_BLOB,
        'extended_cli_sha256': hashlib.sha256(new_cli).hexdigest(),
        'extended_core_index_sha256': hashlib.sha256(new_index).hexdigest(),
        'extended_entry_sha256': hashlib.sha256(entry).hexdigest(),
        'applied': apply,
    }
    if not apply:
        return report
    marker = repo / '.gitinject-disposable-extended'
    if not marker.is_file() or marker.read_text(encoding='utf-8') != \
            'extended-issue-v25-disposable-checkout\n':
        raise ValueError('EXTENDED_DISPOSABLE_MARKER_MISSING')
    # The surrounding checkout is disposable. Refuse replacement after a
    # partial prior run, and retain pristine source bytes within that clone.
    backups = {key: path.with_suffix(path.suffix + '.pristine')
               for key, path in files.items() if key != 'entry'}
    if any(path.exists() for path in backups.values()):
        raise ValueError('EXTENDED_PATCH_BACKUP_ALREADY_EXISTS')
    for key, path in backups.items():
        with path.open('xb') as output:
            output.write(raw_cli if key == 'cli' else raw_index)
    with files['entry'].open('xb') as output:
        output.write(entry)
    for key, content in (('cli', new_cli), ('index', new_index)):
        pending = files[key].with_suffix('.ts.extended-pending')
        with pending.open('xb') as output:
            output.write(content)
        os.replace(pending, files[key])
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--gemini-dir', type=Path, required=True)
    parser.add_argument('--disposable-root', type=Path, required=True)
    parser.add_argument('--entrypoint-ts', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    result = stage(args.gemini_dir, args.disposable_root, args.entrypoint_ts,
                   apply=args.apply)
    print(result)


if __name__ == '__main__':
    main()
