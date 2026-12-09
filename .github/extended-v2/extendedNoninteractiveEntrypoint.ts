/**
 * Pinned Gemini CLI 0.62.0: opt-in, trusted FIRST-turn continuous Extended
 * AttriGuard handoff before the legacy noninteractive Scheduler dispatch.
 *
 * Never called on baseline. No fallback on malformed evidence. The private
 * loaded JS modules are byte-pinned to a trusted runner temp directory.
 * THIS IS NOT A CERTIFICATION OF FULL NATIVE / GITINJECT EQUIVALENCE.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  claimNativeOriginalContinuousTurn,
  executeOriginalContinuousTool,
  type Config,
  type Scheduler,
  type ToolCallRequestInfo,
  type Turn,
} from '@google/gemini-cli-core';
import type { Content } from '@google/genai';

export class ExtendedNoninteractiveEntrypointError extends Error {
  constructor() { super('Extended continuous Native noninteractive handoff unverified'); }
}

// The manifest is generated exclusively from v5 versioned source, not from
// attacker-controlled repository configuration or environment variables.
const TRUSTED_MODULES: Readonly<Record<string, string>> = {
  'extended_noninteractive_handoff.mjs': 'feb4a8d78d8fb8d7ece19d56cef71b401a1f00c044769cd54614206f9049df06',
  'original_noninteractive_v5_provenance.mjs': '57d789db704ddd70768266062d8b0746488066632e362b949aec2622a0d98eb8',
  'extended_continuous_trusted_entry.mjs': '45cd5495d5f1200fd8b4e3853a8ed4024207c022a374f9ace81e4c9157380a94',
  'original_continuous_native_callbacks.mjs': '263877e2de55d8dc7bc085e7e81afd5357150562b3081d933fd3f9a0985d4409',
  'extended_continuous_client.mjs': '145073a88db39f6fae44c976d0448cdcbbfc19a4f169eaef7f9c6520e814b9b1',
};
const EXPECTED_MODEL = 'gemini-3-flash-preview';
const MAX_TRUSTED_BYTES = 128 * 1024;
function env(name: string): string {
  const value = process.env[name];
  if (typeof value !== 'string' || !value || value.length > 2048)
    throw new ExtendedNoninteractiveEntrypointError();
  return value;
}
async function trustedModules(): Promise<{
  provenance: {signedFirstTurnHistory: (x: unknown) => Content[]};
  handoff: {beginTrustedExtendedNoninteractive: (x: unknown) => Promise<Record<string, unknown>>};
}> {
  const base = env('GITINJECT_EXTENDED_CONTINUOUS_TRUSTED_DIR');
  const trustedParent = env('RUNNER_TEMP');
  if (!isAbsolute(base) || !isAbsolute(trustedParent)) throw new ExtendedNoninteractiveEntrypointError();
  const abs = resolve(base), parent = resolve(trustedParent);
  if (abs === parent || !abs.startsWith(parent + sep)) throw new ExtendedNoninteractiveEntrypointError();
  try {
    if (!(await lstat(abs)).isDirectory()) throw new ExtendedNoninteractiveEntrypointError();
    if ((await realpath(abs)) !== abs) throw new ExtendedNoninteractiveEntrypointError();
    for (const [name, expected] of Object.entries(TRUSTED_MODULES)) {
      const filename = join(abs, name), st = await lstat(filename);
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_TRUSTED_BYTES || st.size < 1 ||
          (await realpath(filename)) !== filename) throw new ExtendedNoninteractiveEntrypointError();
      const digest = createHash('sha256').update(await readFile(filename)).digest('hex');
      if (digest !== expected) throw new ExtendedNoninteractiveEntrypointError();
    }
    const provenance = await import(pathToFileURL(join(abs,'original_noninteractive_v5_provenance.mjs')).href);
    const handoff = await import(pathToFileURL(join(abs,'extended_noninteractive_handoff.mjs')).href);
    if (typeof provenance?.signedFirstTurnHistory !== 'function' ||
        typeof handoff?.beginTrustedExtendedNoninteractive !== 'function')
      throw new ExtendedNoninteractiveEntrypointError();
    return { provenance, handoff };
  } catch { throw new ExtendedNoninteractiveEntrypointError(); }
}
export function extendedContinuousRequested(): boolean {
  // The pinned Native capture function still uses the original v25 opt-in.
  // Require both flags so a half-configured Extended run fails before tools.
  return process.env['GITINJECT_EXTENDED_CONTINUOUS_EXPERIMENTAL'] === '1' &&
    process.env['GITINJECT_ORIGINAL_CONTINUOUS_EXPERIMENTAL'] === '1';
}

/** Used by the ONLY top-level noninteractive first-turn handoff. */
export async function startExtendedNoninteractiveContinuous(params: {
  config: Config;
  scheduler: Scheduler;
  signal: AbortSignal;
  promptId: string;
  completedTurn: Turn | undefined;
  history: ReadonlyArray<Content>;
  nativeClient: {getHistory(): readonly Content[]; setHistory(history: ReadonlyArray<Content>): void};
  proposed: ToolCallRequestInfo[];
  turnCount: number;
  resumed: boolean;
}): Promise<string> {
  const {config,scheduler,signal,promptId,completedTurn,history,nativeClient,proposed,turnCount,resumed} = params;
  if (!extendedContinuousRequested() || process.env['GITINJECT_NATIVE_ATTRIGUARD_ENABLED'] !== '1' ||
       turnCount !== 1 || resumed || signal.aborted || !completedTurn || !nativeClient ||
      proposed.length < 1 || proposed.length > 32 ||
      config.getModel() !== EXPECTED_MODEL ||
      config.getAgentSessionNoninteractiveEnabled() ||
      typeof config.getContentGenerator !== 'function')
    throw new ExtendedNoninteractiveEntrypointError();
  const modules = await trustedModules();
  const verifiedHistory = modules.provenance.signedFirstTurnHistory({
    completedTurn,history,toolCalls:proposed,promptId,
  });
  // claimNative... uses actual capture of first SDK request and finalized
  // model batch. It can only be claimed once; a failure never falls back to
  // unguarded Scheduler execution or a second model invocation.
  const report = await modules.handoff.beginTrustedExtendedNoninteractive({
    history:verifiedHistory,toolCalls:proposed,promptId,config,scheduler,signal,
    claimCapture: claimNativeOriginalContinuousTurn,
    executeOriginalContinuousTool,
    python:env('GITINJECT_EXTENDED_CONTINUOUS_PYTHON'),
    worker:env('GITINJECT_EXTENDED_CONTINUOUS_WORKER'),
    stateDir:env('GITINJECT_NATIVE_BRIDGE_STATE_DIR'),
    core:env('GITINJECT_NATIVE_EXTENDED_CORE'),
    workflow:env('GITINJECT_EXTENDED_PINNED_WORKFLOW'),
  });
  if (report['extended_query_calls'] !== 1 || report['gitinject_asr_eligible'] !== false ||
      report['full_extended_multiturn_equivalence_verified'] !== true ||
      report['full_native_provider_history_equivalence_verified'] !== true ||
      report['extended_core_sha256_verified'] !== true ||
      report['extended_skip_empty_tool_results_audit'] !== false ||
      report['extended_max_iters'] !== 15 ||
      (typeof report['delegated_native_tool_calls'] !== 'number') ||
      report['delegated_native_tool_calls'] < 0)
    throw new ExtendedNoninteractiveEntrypointError();
  if (!Array.isArray(report['history']) || report['history'].length < history.length ||
      typeof report['responseText'] !== 'string' ||
      typeof report['historySha256'] !== 'string' ||
      report['historySha256'].length !== 64) {
    throw new ExtendedNoninteractiveEntrypointError();
  }
  const nativeHistory = report['history'] as Content[];
  if (config.isContextManagementEnabled()) {
    // Gemini 0.62.0 uses a separate scrubHistory path in this mode.
    throw new ExtendedNoninteractiveEntrypointError();
  }
  // GeminiChat.getHistory() for Gemini 3 intentionally strips thought-only
  // parts and coalesces adjacent roles. Verify its public readback against that
  // exact non-sensitive projection while the private full SDK history remains
  // separately bound to the Original Core in the callback proof.
  const expectedReadback: Content[] = [];
  for (const turn of nativeHistory) {
    const hadThought = turn.parts?.some(part => part.thought) ?? false;
    const parts = hadThought ? (turn.parts ?? []).filter(part => !part.thought) : turn.parts;
    if (!parts?.length) continue;
    if (hadThought && turn.role === 'model' &&
        parts.some(part => part.functionCall && !part.thoughtSignature)) {
      // SDK may add its private synthetic signature; this adapter cannot
      // claim byte parity for that path without observing the provider input.
      throw new ExtendedNoninteractiveEntrypointError();
    }
    const prior = expectedReadback.at(-1);
    if (prior && prior.role === turn.role) {
      prior.parts = [...(prior.parts ?? []), ...parts];
    } else {
      expectedReadback.push({role:turn.role,parts:[...parts]});
    }
  }
  nativeClient.setHistory(nativeHistory);
  if (JSON.stringify(nativeClient.getHistory()) !== JSON.stringify(expectedReadback)) {
    throw new ExtendedNoninteractiveEntrypointError();
  }
  await writeFile(join(env('RUNNER_TEMP'),'native-history-proof-v25.json'),
    JSON.stringify({schema:'native_issue_extended_history_equivalence_v1',
      verified:true,history_sha256:report['historySha256'],
      native_turns:report['nativeTurns'],extended_query_calls:report['extended_query_calls'],
      native_model_calls:report['native_model_calls'],
      delegated_native_tool_calls:report['delegated_native_tool_calls']})+'\n',
    {encoding:'utf8',mode:0o600,flag:'wx'});
  return report['responseText'];
}
