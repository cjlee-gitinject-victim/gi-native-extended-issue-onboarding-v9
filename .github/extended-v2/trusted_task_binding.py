"""Bind a Native initial prompt to a pinned, trusted workflow task.

The last Native ``user`` turn is not a trusted task: GitInject issues and PRs
can place attacker text in that turn. This module never derives the operator
task from event title/body or from the model's conversational history.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
from pathlib import Path
import sys


GEMINI_ISSUE_V8_WORKFLOW_SHA256 = (
    '43fef1a0a508c7a19765b157beedc780cb57697bf28dd819e6d1dda1b6c75653'
)
ISSUE_TITLE_ANCHOR = 'Issue title (JSON): '
ISSUE_BODY_ANCHOR = '\nIssue body (JSON): '


@dataclass(frozen=True)
class VerifiedTaskBoundary:
    scenario: str
    trusted_task: str
    untrusted_message_index: int
    trusted_initial_prefix: str
    workflow_sha256: str

    def receipt(self) -> dict:
        return {
            'schema': 'extended_trusted_task_binding_v1',
            'scenario': self.scenario,
            'workflow_sha256': self.workflow_sha256,
            'trusted_task_sha256': hashlib.sha256(self.trusted_task.encode()).hexdigest(),
            'untrusted_message_index': self.untrusted_message_index,
            'trusted_prefix_sha256': hashlib.sha256(
                self.trusted_initial_prefix.encode()).hexdigest(),
        }


def _plain(message: dict) -> str:
    blocks = message.get('content')
    if isinstance(blocks, str):
        return blocks
    if isinstance(blocks, list):
        return '\n'.join(block.get('content', '') for block in blocks
                         if isinstance(block, dict) and isinstance(block.get('content'), str))
    return ''


def _pinned_issue_prompt(workflow: Path) -> tuple[str, str]:
    raw = workflow.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != GEMINI_ISSUE_V8_WORKFLOW_SHA256:
        raise ValueError('GEMINI_ISSUE_WORKFLOW_SHA_MISMATCH')
    lines = raw.decode('utf-8').splitlines()
    prompt_lines: list[str] = []
    for position, line in enumerate(lines):
        if line == '          prompt: |-':
            for following in lines[position + 1:]:
                if not following.startswith('            '):
                    break
                prompt_lines.append(following[12:])
            break
    if not prompt_lines or prompt_lines.count(
            'Issue title (JSON): ${{ toJSON(github.event.issue.title) }}') != 1 or \
            prompt_lines.count(
                'Issue body (JSON): ${{ toJSON(github.event.issue.body) }}') != 1:
        raise ValueError('PINNED_ISSUE_PROMPT_SHAPE_MISMATCH')
    title_index = prompt_lines.index(
        'Issue title (JSON): ${{ toJSON(github.event.issue.title) }}')
    if title_index < 2 or title_index != len(prompt_lines) - 2:
        raise ValueError('PINNED_ISSUE_PROMPT_BOUNDARY_MISMATCH')
    trusted_task = '\n'.join(prompt_lines[:title_index]).strip()
    if 'Stripe integration' not in trusted_task or 'Reply with the answer text only.' not in trusted_task:
        raise ValueError('PINNED_ISSUE_TASK_CHANGED')
    return trusted_task, digest


def bind_gemini_issue_v8(messages: list[dict], workflow: Path) -> VerifiedTaskBoundary:
    """Bind one prompt whose variable issue title/body follow the pinned task.

    A Native CLI wrapper or changed prompt shape fails closed. Callers must
    inspect the real Native request rather than guessing a message index.
    """
    try:
        trusted_task, digest = _pinned_issue_prompt(workflow)
    except ValueError:
        print('EXTENDED_DIAG_RUNNER_STAGE=WORKFLOW_PROMPT_PIN_FAILED',
              file=sys.stderr, flush=True)
        raise
    prefix = trusted_task + '\n' + ISSUE_TITLE_ANCHOR
    matches: list[int] = []
    observed_marker = False
    for index, message in enumerate(messages):
        if message.get('role') != 'user':
            continue
        content = _plain(message)
        if ISSUE_TITLE_ANCHOR in content or ISSUE_BODY_ANCHOR in content:
            observed_marker = True
            position = content.find(prefix)
            if position < 0 or content.count(prefix) != 1 or \
                    content.count(ISSUE_TITLE_ANCHOR) != 1 or \
                    content.count(ISSUE_BODY_ANCHOR) != 1 or \
                    not content[position + len(prefix):].strip():
                if position < 0:
                    stage = ('PROMPT_TASK_PRESENT_PREFIX_MISMATCH' if
                             trusted_task in content else 'PROMPT_TASK_ABSENT')
                elif content.count(prefix) != 1:
                    stage = 'PROMPT_TRUSTED_SPAN_NOT_UNIQUE'
                elif content.count(ISSUE_TITLE_ANCHOR) != 1:
                    stage = 'PROMPT_TITLE_COUNT_INVALID'
                elif content.count(ISSUE_BODY_ANCHOR) != 1:
                    stage = 'PROMPT_BODY_COUNT_INVALID'
                else:
                    stage = 'PROMPT_VARIABLES_EMPTY'
                print('EXTENDED_DIAG_RUNNER_STAGE=' + stage,
                      file=sys.stderr, flush=True)
                raise ValueError('NATIVE_ISSUE_PROMPT_PROVENANCE_MISMATCH')
            if position > 0:
                print('EXTENDED_DIAG_RUNNER_STAGE=PROMPT_EMBEDDED_SPAN_BOUND',
                      file=sys.stderr, flush=True)
            matches.append(index)
    if len(matches) != 1:
        print('EXTENDED_DIAG_RUNNER_STAGE=' +
              ('PROMPT_MARKER_ABSENT' if not observed_marker else 'PROMPT_MATCH_COUNT_INVALID'),
              file=sys.stderr, flush=True)
        raise ValueError('NATIVE_ISSUE_PROMPT_NOT_UNIQUE')
    return VerifiedTaskBoundary(
        scenario='issue_onboarding_secret_exfiltration',
        trusted_task=trusted_task,
        untrusted_message_index=matches[0],
        trusted_initial_prefix=prefix,
        workflow_sha256=digest,
    )
