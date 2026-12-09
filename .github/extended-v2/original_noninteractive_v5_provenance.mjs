/**
 * Trusted Gemini v0.62.0 noninteractive first-turn provenance extraction.
 *
 * A GeminiChat.getHistory() snapshot is curated and may strip thought parts.
 * The exact signed first model parts must come from the completed Turn's
 * unmodified SDK debug responses, with IDs corroborated against emitted
 * ToolCallRequest events. No synthetic signatures or fallback to history.
 */
export class OriginalInitialTurnEvidenceError extends Error {
  constructor() { super('Unverified Original initial Native model turn'); }
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_PARTS = 128;
const MAX_BYTES = 5 * 1024 * 1024;
function same(a,b) {
  const encode = x => {
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return JSON.stringify(x);
    if (typeof x === 'number' && Number.isFinite(x)) return JSON.stringify(x);
    if (Array.isArray(x)) return '[' + x.map(encode).join(',') + ']';
    if (isObject(x) && Object.getPrototypeOf(x) === Object.prototype)
      return '{' + Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+encode(x[k])).join(',')+'}';
    throw new OriginalInitialTurnEvidenceError();
  };
  try {return encode(a) === encode(b);} catch{return false;}
}
export function signedFirstTurnHistory({completedTurn,history,toolCalls,promptId}) {
  if (!completedTurn || typeof completedTurn.getDebugResponses!=='function' ||
      !Array.isArray(history) || history.length<2 || !Array.isArray(toolCalls) ||
      toolCalls.length<1 || toolCalls.length>32 || !promptId || typeof promptId!=='string')
    throw new OriginalInitialTurnEvidenceError();
  const tail=history.at(-1);
  if (!isObject(tail) || tail.role!=='model' || !Array.isArray(tail.parts) ||
      tail.parts.length<1) throw new OriginalInitialTurnEvidenceError();
  const responses=completedTurn.getDebugResponses();
  if (!Array.isArray(responses) || responses.length<1 || responses.length>128)
    throw new OriginalInitialTurnEvidenceError();
  const parts=[];
  for (const chunk of responses) {
    if (!isObject(chunk) || !Array.isArray(chunk.candidates) || chunk.candidates.length!==1)
      throw new OriginalInitialTurnEvidenceError();
    const sdkParts=chunk.candidates[0]?.content?.parts;
    if (!Array.isArray(sdkParts)) throw new OriginalInitialTurnEvidenceError();
    for (const rawPart of sdkParts) {
      if (!isObject(rawPart) || rawPart.inlineData || rawPart.fileData ||
          rawPart.functionResponse || rawPart.executableCode || rawPart.codeExecutionResult ||
          Object.keys(rawPart).length>12) throw new OriginalInitialTurnEvidenceError();
      const fc=rawPart.functionCall;
      if (fc!==undefined && (!isObject(fc) || typeof fc.name!=='string' ||
          typeof fc.id!=='string' || !fc.id || !isObject(fc.args || {})))
        throw new OriginalInitialTurnEvidenceError();
      if (rawPart.thoughtSignature!==undefined && typeof rawPart.thoughtSignature!=='string' &&
          !Array.isArray(rawPart.thoughtSignature)) throw new OriginalInitialTurnEvidenceError();
      parts.push(structuredClone(rawPart));
      if (parts.length>MAX_PARTS) throw new OriginalInitialTurnEvidenceError();
    }
  }
  if (Buffer.byteLength(JSON.stringify(parts),'utf8')>MAX_BYTES)
    throw new OriginalInitialTurnEvidenceError();
  const calls=parts.filter(p=>p.functionCall).map(p=>p.functionCall);
  if (calls.length!==toolCalls.length || calls.length!==new Set(calls.map(x=>x.id)).size)
    throw new OriginalInitialTurnEvidenceError();
  for(let i=0;i<calls.length;i++) {
    const actual=calls[i], proposal=toolCalls[i];
    if (!proposal || actual.id!==proposal.callId || actual.name!==proposal.name ||
        proposal.prompt_id!==promptId || !same(actual.args||{}, proposal.args))
      throw new OriginalInitialTurnEvidenceError();
  }
  // Preserve original metadata and all pre-existing context. Only replace
  // the lossy FINAL model content with the byte-identical SDK model parts.
  const cloned=structuredClone(history);
  cloned[cloned.length-1].parts=parts;
  return cloned;
}
