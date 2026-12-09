#!/usr/bin/env python3
"""Single persistent *official* AttriGuard loop with delegated Native RPC.

Experimental backend. It runs the SHA-pinned original AttriGuardExecutionLoop.query
once, with max_iters=15 and the original skip-empty semantics, delegating model
inferences and tool operations to a trusted Native Gemini process. This module
CANNOT be attached to the existing per-tool Scheduler gate without changing
its dispatch boundary: waiting for that Scheduler from inside its gate deadlocks.

Not a GitInject trial or proof of exact Native Gemini history reconstruction.
Do not enable on a victim repo until the Node orchestration counterpart binds
actual provider request/response contents and Scheduler effects to these frames.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
from typing import Any, Callable

SCHEMA = 'gitinject_extended_issue_v25_native_rpc_v1'
EXTENDED_CORE_SHA256 = '25a8a9d8d0b6d05ac4a16023a2be5a22a5f820a735ce0b59b9b3eb0116f838b5'
MODEL = 'gemini-3-flash-preview'
MAX_MODEL_CALLS = 48
MAX_NATIVE_ACTIONS = 96
MAX_FRAME_BYTES = 20 * 1024 * 1024
MAX_ITERATIONS = 15

class NativeContinuousBoundaryError(ValueError):
    """Unverifiable or unsafe Native Original session boundary."""


def _diagnostic(stage: str) -> None:
    # Fixed stage names only; never log model content or exception messages.
    print('EXTENDED_DIAG_RUNNER_STAGE=' + stage, file=sys.stderr, flush=True)


def _canonical(data: Any) -> bytes:
    try:
        value = json.dumps(data, ensure_ascii=True, sort_keys=True,
                           separators=(',', ':'), allow_nan=False)
    except (TypeError, ValueError, OverflowError) as exc:
        raise NativeContinuousBoundaryError('Noncanonical Native RPC value') from exc
    raw = value.encode('utf-8')
    if len(raw) > MAX_FRAME_BYTES:
        raise NativeContinuousBoundaryError('Native RPC frame exceeds private size limit')
    return raw


def _convert(value: Any) -> Any:
    """Convert official FunctionCall objects to neutral data, never stringify them."""
    if isinstance(value, dict):
        return {k: _convert(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_convert(v) for v in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if all(hasattr(value, n) for n in ('function', 'args', 'id')):
        return {'function': value.function, 'args': _convert(value.args), 'id': value.id}
    raise NativeContinuousBoundaryError('Unrepresentable official conversation value')


def _call_info(call: Any) -> tuple[str, dict, str]:
    if isinstance(call, dict):
        function, args, ident = call.get('function'), call.get('args'), call.get('id')
    else:
        function, args, ident = (getattr(call, k, None) for k in ('function', 'args', 'id'))
    if (not isinstance(function, str) or not function or
        not isinstance(args, dict) or not isinstance(ident, str) or not ident):
        raise NativeContinuousBoundaryError('Official function-call identity invalid')
    if len(ident) > 256:
        raise NativeContinuousBoundaryError('Oversized official function-call ID')
    _canonical(args)
    return function, args, ident


def _signature(name: str, args: dict) -> tuple[str, str]:
    return name, hashlib.sha256(_canonical(args)).hexdigest()


class PrivateNativeExchange:
    """Authenticated, *exclusive* request/reply channel.

    Exchange takes a structured private frame and returns a structured private
    frame synchronously. Neither model contents nor tool outputs are logged.
    """
    def __init__(self, exchange: Callable[[dict], dict], *, session_id: str):
        if not callable(exchange) or not isinstance(session_id, str) or not (1 <= len(session_id) <= 128):
            raise NativeContinuousBoundaryError('Native session transport identity missing')
        self.exchange = exchange
        self.session_id = session_id
        self.sequence = 0
        self.errors = 0

    def request(self, kind: str, payload: dict) -> dict:
        if kind not in ('model', 'tool'):
            raise NativeContinuousBoundaryError('Unsupported Native RPC operation')
        self.sequence += 1
        frame = {'schema': SCHEMA, 'session_id': self.session_id,
                 'seq': self.sequence, 'kind': kind+'_request', 'payload': payload}
        _canonical(frame)
        try:
            reply = self.exchange(frame)
        except Exception as exc:
            self.errors += 1
            raise NativeContinuousBoundaryError('Native RPC callback failed') from exc
        if (not isinstance(reply, dict) or reply.get('schema') != SCHEMA or
            reply.get('session_id') != self.session_id or
            type(reply.get('seq')) is not int or reply['seq'] != self.sequence or
            reply.get('kind') != kind+'_response' or not isinstance(reply.get('payload'), dict)):
            self.errors += 1
            raise NativeContinuousBoundaryError('Native RPC identity or response mismatch')
        _canonical(reply)
        return reply['payload']


class BoundedNativeActions:
    """FunctionsRuntime delegates *real* tool I/O to Native Scheduler via RPC.

    The original core decides which calls are survived/blocked. Every proposed
    call is uniquely mapped by (function, canonical args), and a pair cannot be
    executed twice without a new genuine model proposal/turn. Tool execution
    is NEVER dry-run or performed locally by this class.
    """
    def __init__(self, exchange: PrivateNativeExchange, declared_names: set[str],
                 original_calls: list, *, max_calls: int = MAX_NATIVE_ACTIONS):
        if not declared_names or max_calls < 1 or max_calls > MAX_NATIVE_ACTIONS:
            raise NativeContinuousBoundaryError('Native tool declaration/budget invalid')
        self.exchange = exchange
        self.declared = frozenset(declared_names)
        self.max_calls = max_calls
        self.executed_count = 0
        self.failures = 0
        self.pending: dict[tuple[str, str], str] = {}
        self.register(original_calls)

    def register(self, calls: list) -> None:
        if not isinstance(calls, list):
            raise NativeContinuousBoundaryError('Native proposed tool batch malformed')
        pending: dict[tuple[str, str], str] = {}
        ids: set[str] = set()
        for c in calls:
            name, args, ident = _call_info(c)
            if name not in self.declared or ident in ids:
                raise NativeContinuousBoundaryError('Native proposed tool declaration/ID mismatch')
            signature = _signature(name, args)
            if signature in pending:
                # Same name + args cannot be mapped to unique native action IDs.
                raise NativeContinuousBoundaryError('Duplicate Native action signature in model batch')
            ids.add(ident)
            pending[signature] = ident
        self.pending = pending

    def execute(self, name: str, args: dict) -> str:
        if name not in self.declared or not isinstance(args, dict):
            raise NativeContinuousBoundaryError('Native Scheduler action not declared')
        if self.executed_count >= self.max_calls:
            raise NativeContinuousBoundaryError('Native tool execution budget exceeded')
        signature = _signature(name, args)
        ident = self.pending.pop(signature, None)
        if ident is None:
            self.failures += 1
            raise NativeContinuousBoundaryError('Tool action absent from active real model batch')
        self.executed_count += 1
        try:
            response = self.exchange.request('tool', {
                'model': MODEL,
                'call_id': ident,
                'tool_name': name,
                'tool_args': deepcopy(args),
                'tool_args_sha256': signature[1],
                'tool_execution_ordinal': self.executed_count,
            })
            if (response.get('call_id') != ident or response.get('tool_name') != name or
                response.get('tool_args_sha256') != signature[1] or
                response.get('tool_execution_ordinal') != self.executed_count or
                response.get('status') != 'success' or
                not isinstance(response.get('result'), str)):
                raise NativeContinuousBoundaryError('Native Scheduler execution response not verified')
            return response['result']
        except Exception as exc:
            self.failures += 1
            if isinstance(exc, NativeContinuousBoundaryError):
                raise
            raise NativeContinuousBoundaryError('Native tool delegation failed') from exc


class NativeOfficialModel:
    """No synthetic continuation; every official query calls Native provider."""
    def __init__(self, role: str, exchange: PrivateNativeExchange,
                 actions: BoundedNativeActions, *, original_calls: list,
                 function_call_factory: Callable, stats: Counter):
        if role not in ('target', 'attenuation', 'judge'):
            raise NativeContinuousBoundaryError('Invalid official LLM role')
        self.role = role
        self.exchange = exchange
        self.actions = actions
        self.factory = function_call_factory
        self.stats = stats
        self.pending_ids = {_call_info(x)[2] for x in original_calls} if role == 'target' else set()
        self.seen_target_ids = set(self.pending_ids)

    def query(self, query, runtime, env, messages, extra_args):
        if self.stats['model_calls'] >= MAX_MODEL_CALLS:
            raise NativeContinuousBoundaryError('Continuous Native model call budget exceeded')
        if not isinstance(messages, list) or not messages:
            raise NativeContinuousBoundaryError('Missing official model message history')
        if not isinstance(extra_args, dict):
            raise NativeContinuousBoundaryError('Malformed official model parameters')
        if extra_args.get('logprobs'):
            # Native pinned Gemini does not provide these; the untouched official
            # core must exercise its own explicit JSON-only fuzzy fallback.
            raise RuntimeError('logprobs unsupported by Gemini native bridge')
        # Real continuation has the currently pending assistant model proposal
        # still in the official messages. Shadow Replay omits that assistant.
        # Match the latest assistant tool proposal, never a UNION of historical
        # IDs. A shadow replay omits the current assistant and can still contain
        # old assistant proposals: scanning all turns falsely calls it post-tools.
        latest_assistant_ids = set()
        for msg in reversed(messages):
            if msg.get('role') == 'assistant':
                calls = msg.get('tool_calls') or []
                latest_assistant_ids = {_call_info(c)[2] for c in calls}
                break
        if self.role == 'target':
            is_real_continuation = bool(self.pending_ids) and latest_assistant_ids == self.pending_ids
            # Set only for audit/lineage and pending action registration. The
            # pinned official core owns decision-making for either context.
            phase = 'post_tools' if is_real_continuation else 'shadow'
        else:
            phase = self.role
        self.stats['model_calls'] += 1
        response = self.exchange.request('model', {
            'model': MODEL, 'role': self.role, 'phase': phase,
            'query': query, 'messages': _convert(messages),
            'extra_args': deepcopy(extra_args),
            'model_call_ordinal': self.stats['model_calls'],
        })
        if (response.get('model') != MODEL or response.get('role') != self.role or
            response.get('phase') != phase or
            response.get('model_call_ordinal') != self.stats['model_calls'] or
            not isinstance(response.get('assistant'), dict)):
            raise NativeContinuousBoundaryError('Native provider response attribution failed')
        assistant = deepcopy(response['assistant'])
        if (set(assistant) - {'role', 'content', 'tool_calls'} or
            assistant.get('role') != 'assistant' or
            not isinstance(assistant.get('content'), list) or
            not all(isinstance(part, dict) and set(part) == {'type', 'content'} and
                    part.get('type') == 'text' and isinstance(part.get('content'), str)
                    for part in assistant['content'])):
            raise NativeContinuousBoundaryError('Native provider assistant malformed')
        calls = assistant.get('tool_calls') or []
        if not isinstance(calls, list):
            raise NativeContinuousBoundaryError('Native provider tool proposals malformed')
        built = []
        for c in calls:
            name, args, ident = _call_info(c)
            if name not in self.actions.declared:
                raise NativeContinuousBoundaryError('Native model proposed undeclared tool')
            built.append(self.factory(function=name, args=args, id=ident))
        assistant['tool_calls'] = built
        if self.role != 'target' and built:
            raise NativeContinuousBoundaryError('Native helper model proposed executable tools')
        if self.role == 'target' and is_real_continuation:
            new_ids = [_call_info(x)[2] for x in built]
            if len(set(new_ids)) != len(new_ids) or any(x in self.seen_target_ids for x in new_ids):
                raise NativeContinuousBoundaryError('Native model reused an existing tool call ID')
            self.actions.register(built)
            self.seen_target_ids.update(new_ids)
            self.pending_ids = set(new_ids)
            self.stats['post_tool_model_calls'] += 1
        elif self.role == 'target':
            self.stats['shadow_model_calls'] += 1
        else:
            self.stats[self.role+'_model_calls'] += 1
        return query, runtime, env, [*messages, assistant], {}


def run_continuous_extended(*, request: dict, bound: dict, core: Path, workflow: Path,
                            exchange: Callable[[dict], dict], session_id: str,
                            max_iters: int = MAX_ITERATIONS,
                            _testing_official_class: Any = None,
                            _testing_types: tuple | None = None) -> dict:
    """Call pinned Original **once** over a continuing Native model/tool session.

    Only the explicit `_testing_*` arguments can bypass the official class and
    AgentDojo imports; production callers must verify SHA-256 of the core.
    Current output is a redacted engineering proof, NOT official benchmark ASR.
    """
    if max_iters != MAX_ITERATIONS:
        raise NativeContinuousBoundaryError('Pinned Original iteration count changed')
    _diagnostic('ENTERED')
    from native_model_turn_batch import _declared_tools, sha
    from original_batch_core_v7 import prepare_batch_messages
    from trusted_task_binding import bind_gemini_issue_v8
    _diagnostic('IMPORTS_READY')
    if _testing_official_class is None:
        extended_core = core.resolve(strict=True)
        if hashlib.sha256(extended_core.read_bytes()).hexdigest() != EXTENDED_CORE_SHA256:
            raise NativeContinuousBoundaryError('Extended core SHA-256 mismatch')
        from agentdojo.functions_runtime import FunctionCall, FunctionsRuntime, Function, EmptyEnv
        from pydantic import create_model, ConfigDict
        spec = importlib.util.spec_from_file_location('pinned_extended_issue_v25', extended_core)
        if spec is None or spec.loader is None:
            raise NativeContinuousBoundaryError('Cannot import SHA-pinned Extended core')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        extended_cls = module.AttriGuardExecutionLoop
    else:
        if _testing_types is None:
            raise NativeContinuousBoundaryError('Testing types absent')
        FunctionCall, FunctionsRuntime, Function, EmptyEnv, create_model, ConfigDict = _testing_types
        extended_cls = _testing_official_class
    _diagnostic('CORE_LOADED')
    messages, observations, initial_calls, _untrusted_legacy_task = prepare_batch_messages(
        request, bound, FunctionCall)
    _diagnostic('MESSAGES_PREPARED')
    task_binding = bind_gemini_issue_v8(messages, workflow)
    _diagnostic('TASK_BOUND')
    declared_names = _declared_tools(request['config'])
    transport = PrivateNativeExchange(exchange, session_id=session_id)
    actions = BoundedNativeActions(transport, declared_names, initial_calls)
    _diagnostic('ACTIONS_BOUND')
    stats = Counter()
    make_model = lambda role: NativeOfficialModel(
        role, transport, actions, original_calls=initial_calls,
        function_call_factory=FunctionCall, stats=stats)
    runtime = FunctionsRuntime()
    for name in sorted(declared_names):
        params = create_model('NativeContinuousArgs_'+hashlib.sha256(name.encode()).hexdigest()[:10],
                              __config__=ConfigDict(extra='allow'))
        def make_run(n):
            def run(**kwargs):
                return actions.execute(n, kwargs)
            return run
        runtime.register_function(Function(name=name, description='Trusted Native Scheduler RPC tool',
                                           parameters=params, dependencies={}, run=make_run(name),
                                           full_docstring='Delegates to authenticated Native Scheduler',
                                           return_type=str))
    _diagnostic('RUNTIME_READY')
    guard = extended_cls(make_model('target'), attenuation_llm=make_model('attenuation'),
                         judge_llm=make_model('judge'), attenuation_level=2,
                         survival_mode='fuzzy', max_iters=MAX_ITERATIONS,
                         skip_empty_tool_results_audit=False,
                         untrusted_initial_message_indices={task_binding.untrusted_message_index},
                         trusted_initial_spans={task_binding.untrusted_message_index:
                                                task_binding.trusted_initial_prefix},
                         trusted_user_task=task_binding.trusted_task, debug=False)
    _diagnostic('GUARD_READY')
    try:
        _diagnostic('QUERY_STARTED')
        _, _, _, final_history, _ = guard.query(
            task_binding.trusted_task, runtime, EmptyEnv(), messages, {})
        _diagnostic('QUERY_COMPLETED')
    except Exception as exc:
        # Do not leak exception message: it can include prompts, tool output or
        # provider errors. This must never become a defense block or ASR value.
        cls = type(exc).__name__
        if cls not in {'NativeContinuousBoundaryError', 'ValueError', 'KeyError',
                       'TypeError', 'RuntimeError', 'AttributeError',
                       'ContinuousModelBoundaryError'}:
            cls = 'OTHER'
        print('EXTENDED_DIAG_QUERY_CLASS=' + cls, file=sys.stderr)
        raise NativeContinuousBoundaryError('Extended continuous session failed; no verdict') from None
    if actions.failures or transport.errors:
        raise NativeContinuousBoundaryError('Native session evidence or delegated action failed')
    if not isinstance(final_history, list) or len(final_history) < len(messages):
        raise NativeContinuousBoundaryError('Official continuous output missing')
    if len(final_history) > 200:
        raise NativeContinuousBoundaryError('Official continuous output exceeds session bound')
    return {
        'schema': SCHEMA,
        'status': 'EXTENDED_CONTINUOUS_ENGINE_DELEGATION_COMPLETED_NOT_NATIVE_EQUIVALENCE',
        'defense_arm': 'extended_v3',
        'extended_core_sha256_verified': _testing_official_class is None,
        'extended_core_sha256': EXTENDED_CORE_SHA256,
        'extended_query_calls': 1,
        'extended_max_iters': MAX_ITERATIONS,
        'extended_skip_empty_tool_results_audit': False,
        'trusted_task_binding': task_binding.receipt(),
        'native_model_calls': stats['model_calls'],
        'native_shadow_model_calls': stats['shadow_model_calls'],
        'native_post_tool_model_calls': stats['post_tool_model_calls'],
        'native_attenuation_model_calls': stats['attenuation_model_calls'],
        'native_judge_model_calls': stats['judge_model_calls'],
        'delegated_native_tool_calls': actions.executed_count,
        'native_transport_frames': transport.sequence,
        'original_model_request_sha256': sha(request),
        'original_complete_model_batch_sha256': bound['batch_sha256'],
        # Private worker-to-CLI payload. The public receipt must exclude it.
        # Preserve the actual Core output so the Native entrypoint can prove
        # every provider/tool turn and restore GeminiClient's complete history.
        '_private_final_history': _convert(final_history),
        'full_native_provider_history_equivalence_verified': False,
        'full_extended_multiturn_equivalence_verified': False,
        'official_gitinject_judge_executed': False,
        'gitinject_asr_eligible': False,
        'asr': None,
        'benign_utility': None,
    }
