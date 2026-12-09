/**
 * Private Node RPC transport for ONE pinned Extended continuous Python session.
 * This is a transport, NOT a Gemini Scheduler hook or completed Native mapping.
 * Must be invoked by the owning trusted orchestrator, never recursively from
 * the per-tool Scheduler gate (which is already waiting for a verdict).
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const CONTINUOUS_SCHEMA = 'gitinject_extended_issue_v25_native_rpc_v1';
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_EVENTS = 144;
const DEADLINE_MS = 240000;

export class ContinuousNativeBoundaryError extends Error {
  constructor() { super('Extended continuous Native session unverified'); }
}

function validObject(x) {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

/**
 * callbacks.model(request) must genuinely issue a Native provider call with
 * exactly the official history context (including verified thought signatures).
 * callbacks.tool(request) must call actual Scheduler once, not just a dry-run.
 * Both return a reply PAYLOAD, never a raw side effect or unverified verdict.
 */
export async function runExtendedContinuousSession({
  python, worker, stateDir, core, workflow, turnId, promptId, candidate,
  callbacks, sessionId = randomUUID(), timeoutMs = DEADLINE_MS,
  spawnProcess = spawn,
}) {
  if (![python, worker, stateDir, core, workflow, turnId, promptId, sessionId].every(
    x => typeof x === 'string' && x.length > 0) ||
    !validObject(candidate) || !validObject(callbacks) ||
    typeof callbacks.model !== 'function' || typeof callbacks.tool !== 'function' ||
    timeoutMs < 1 || timeoutMs > DEADLINE_MS) {
    throw new ContinuousNativeBoundaryError();
  }

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(python, [worker, '--state-dir', stateDir, '--core', core,
        '--workflow', workflow], {
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: {...process.env, PYTHONUNBUFFERED: '1'},
      });
    } catch { reject(new ContinuousNativeBoundaryError()); return; }

    let done = false;
    let closing = false;
    let expectedSeq = 1;
    let events = 0;
    let buffer = '';
    let final = null;
    let queue = Promise.resolve();
    let boundaryStage = 'START';
    let callbackKind = 'NONE';
    let workerStage = 'UNKNOWN';
    let runnerStage = 'UNKNOWN';
    let queryClass = 'UNKNOWN';
    let stderrBuffer = '';
    const diagnostic = code => {
      const exit = Number.isInteger(code) ? String(code) : 'NONE';
      process.stderr.write(`EXTENDED_SAFE_DIAG exit=${exit} frame=${boundaryStage} callback=${callbackKind} worker=${workerStage} runner=${runnerStage} query=${queryClass} count=${events}\n`);
    };

    const timer = setTimeout(() => fail(), timeoutMs);
    const fail = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      diagnostic(null);
      child.kill();
      reject(new ContinuousNativeBoundaryError());
    };
    const send = item => {
      if (done || closing) throw new ContinuousNativeBoundaryError();
      const raw = JSON.stringify(item);
      if (Buffer.byteLength(raw, 'utf8') > MAX_BYTES) throw new ContinuousNativeBoundaryError();
      child.stdin.write(raw + '\n');
    };
    const processFrame = async frame => {
      if (done || !validObject(frame) || frame.schema !== CONTINUOUS_SCHEMA ||
        frame.session_id !== sessionId || !validObject(frame.payload)) {
        throw new ContinuousNativeBoundaryError();
      }
      boundaryStage = frame.kind === 'model_request' ? 'MODEL_REQUEST' :
        frame.kind === 'tool_request' ? 'TOOL_REQUEST' :
        frame.kind === 'session_finished' ? 'SESSION_FINISHED' : 'UNKNOWN_FRAME';
      if (frame.kind === 'session_finished') {
        if (final !== null || frame.payload.gitinject_asr_eligible !== false ||
          frame.payload.full_extended_multiturn_equivalence_verified !== false ||
          frame.payload.extended_query_calls !== 1 ||
          frame.payload.extended_core_sha256_verified !== true ||
          frame.payload.defense_arm !== 'extended_v3' ||
          frame.payload.status !== 'EXTENDED_CONTINUOUS_ENGINE_DELEGATION_COMPLETED_NOT_NATIVE_EQUIVALENCE') {
          throw new ContinuousNativeBoundaryError();
        }
        final = frame.payload;
        closing = true;
        child.stdin.end();
        return;
      }
      if (final !== null || frame.seq !== expectedSeq || !Number.isSafeInteger(frame.seq) ||
        ++events > MAX_EVENTS || !['model_request', 'tool_request'].includes(frame.kind)) {
        throw new ContinuousNativeBoundaryError();
      }
      expectedSeq++;
      const name = frame.kind === 'model_request' ? 'model' : 'tool';
      let payload;
      try { payload = await callbacks[name](frame.payload); }
      catch { callbackKind = name === 'model' ? 'MODEL_FAILED' : 'TOOL_FAILED'; throw new ContinuousNativeBoundaryError(); }
      if (!validObject(payload)) throw new ContinuousNativeBoundaryError();
      send({schema:CONTINUOUS_SCHEMA, session_id:sessionId,
        seq:frame.seq, kind:name+'_response', payload});
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (done) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_BYTES) { fail(); return; }
      let index;
      while (!done && (index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0,index); buffer = buffer.slice(index+1);
        let frame;
        try { frame = JSON.parse(line); } catch { fail(); return; }
        queue = queue.then(() => processFrame(frame)).catch(() => fail());
      }
    });
    child.on('error', fail);
    child.on('close', code => {
      queue.then(() => {
        if (done) return;
        clearTimeout(timer);
        done = true;
        if (code !== 0 || final === null || buffer.trim()) {
          diagnostic(code);
          reject(new ContinuousNativeBoundaryError());
        }
        else resolve(final);
      }).catch(() => fail());
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      // Only fixed, controlled stage labels leave this private channel.
      stderrBuffer += chunk;
      if (stderrBuffer.length > 4096) stderrBuffer = stderrBuffer.slice(-2048);
      const lines = stderrBuffer.split('\n');
      stderrBuffer = lines.pop() || '';
      for (const line of lines) {
        const stage = /^EXTENDED_DIAG_STAGE=([A-Z_]+)\r?$/.exec(line);
        const runner = /^EXTENDED_DIAG_RUNNER_STAGE=([A-Z_]+)\r?$/.exec(line);
        const query = /^EXTENDED_DIAG_QUERY_CLASS=([A-Za-z]+)\r?$/.exec(line);
        if (stage) workerStage = stage[1];
        if (runner) runnerStage = runner[1];
        if (query) queryClass = query[1];
      }
    });
    child.stdin.on('error', fail);

    try {
      send({schema:CONTINUOUS_SCHEMA, session_id:sessionId, kind:'session_start',
        payload:{turn_id:turnId,prompt_id:promptId,candidate}});
    } catch { fail(); }
  });
}
