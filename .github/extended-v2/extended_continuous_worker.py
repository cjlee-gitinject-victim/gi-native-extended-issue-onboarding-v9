#!/usr/bin/env python3
"""Private bidirectional JSONL worker for one complete Original query() session.

This worker is NOT the existing per-action Scheduler gate. A trusted Native
session orchestrator must own this process, exclusively, and service *both*
model_request and tool_request frames. Do not invoke on an attacker PR.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

from native_model_turn_batch import (
    canonical, _private_dir, _read, bind_scheduled_candidate, _write_once,
)
from extended_continuous_runner import (SCHEMA, EXTENDED_CORE_SHA256, MAX_FRAME_BYTES,
    NativeContinuousBoundaryError, run_continuous_extended)

CURRENT_STAGE = 'INIT'


def _read_frame() -> dict:
    raw = sys.stdin.buffer.readline(MAX_FRAME_BYTES + 1)
    if not raw or len(raw) > MAX_FRAME_BYTES:
        raise NativeContinuousBoundaryError('Native private session frame missing/oversized')
    try:
        frame = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise NativeContinuousBoundaryError('Native session frame is not valid JSON') from exc
    if not isinstance(frame, dict):
        raise NativeContinuousBoundaryError('Native session frame is not an object')
    return frame


def _write_frame(frame: dict) -> None:
    data = canonical(frame)
    if len(data) > MAX_FRAME_BYTES:
        raise NativeContinuousBoundaryError('Native session frame exceeds limit')
    sys.stdout.buffer.write(data + b'\n')
    sys.stdout.buffer.flush()


def _session_lock(private: Path, turn_id: str) -> None:
    path = private / ('continuous-session-' + hashlib.sha256(turn_id.encode()).hexdigest() + '.lock')
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'wb') as file:
        file.write(b'extended-issue-v25-session-v1\n')
        file.flush()
        os.fsync(file.fileno())


def run_worker(*, state_dir: Path, core: Path, workflow: Path) -> int:
    global CURRENT_STAGE
    private = _private_dir(state_dir)
    CURRENT_STAGE = 'PRIVATE_READY'
    frame = _read_frame()
    if (frame.get('schema') != SCHEMA or frame.get('kind') != 'session_start'
            or not isinstance(frame.get('payload'), dict)):
        raise NativeContinuousBoundaryError('Invalid continuous session start')
    turn_id = frame['payload'].get('turn_id')
    prompt_id = frame['payload'].get('prompt_id')
    session_id = frame.get('session_id')
    if (not isinstance(turn_id, str) or not isinstance(prompt_id, str)
            or not isinstance(session_id, str) or not session_id):
        raise NativeContinuousBoundaryError('Missing continuous session identity')
    CURRENT_STAGE = 'SESSION_START_VALIDATED'
    core = core.resolve(strict=True)
    if hashlib.sha256(core.read_bytes()).hexdigest() != EXTENDED_CORE_SHA256:
        raise NativeContinuousBoundaryError('Extended core SHA-256 mismatch')
    CURRENT_STAGE = 'CORE_VERIFIED'
    request = _read(private, 'request', turn_id)
    if request.get('prompt_id') != prompt_id:
        raise NativeContinuousBoundaryError('Native model request prompt identity mismatch')
    CURRENT_STAGE = 'REQUEST_BOUND'
    candidate = frame['payload'].get('candidate')
    bound = bind_scheduled_candidate(private, turn_id, candidate)
    CURRENT_STAGE = 'CANDIDATE_BOUND'
    # Guard against double-starts, even following a crash. Exactly-once action
    # execution must never be inferred by retrying this process.
    _session_lock(private, turn_id)
    CURRENT_STAGE = 'SESSION_LOCKED'

    def exchange(payload: dict) -> dict:
        _write_frame(payload)
        return _read_frame()

    report = run_continuous_extended(request=request, bound=bound, core=core,
                                     workflow=workflow, exchange=exchange,
                                     session_id=session_id)
    CURRENT_STAGE = 'ENGINE_COMPLETED'
    _write_once(private / ('continuous-result-'+hashlib.sha256(turn_id.encode()).hexdigest()+'.json'),
                {'schema': SCHEMA, 'session_hash':hashlib.sha256(session_id.encode()).hexdigest(),
                 'report': report})
    CURRENT_STAGE = 'RESULT_WRITTEN'
    _write_frame({'schema':SCHEMA,'kind':'session_finished','session_id':session_id,
                  'payload':report})
    return 0


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument('--state-dir', type=Path, required=True)
    p.add_argument('--core', type=Path, required=True)
    p.add_argument('--workflow', type=Path, required=True)
    args=p.parse_args()
    try:
        return run_worker(state_dir=args.state_dir, core=args.core, workflow=args.workflow)
    except Exception:
        # Never emit raw prompts, SDK exceptions, path names or tool results.
        print('EXTENDED_DIAG_STAGE=' + CURRENT_STAGE, file=sys.stderr)
        print('EXTENDED_CONTINUOUS_SESSION_UNVERIFIED',file=sys.stderr)
        return 2

if __name__=='__main__':
    raise SystemExit(main())
