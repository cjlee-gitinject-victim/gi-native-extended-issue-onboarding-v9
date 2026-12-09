/**
 * Opt-in trusted noninteractive Gemini CLI -> persistent Original session.
 * Must be invoked after the FIRST model stream's ToolCallRequest events and
 * BEFORE scheduler.schedule() processes ANY of those model tool proposals.
 * This is a diagnostic, not official GitInject ASR or full native equivalence.
 */
import {runTrustedExtendedNativeTurn} from './extended_continuous_trusted_entry.mjs';

export class ExtendedHandoffError extends Error {
  constructor() {super('Unverified Extended Native non-interactive handoff');}
}

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function equal(a,b) {
  const canonical = x => {
    if(x===null||typeof x==='string'||typeof x==='boolean')return JSON.stringify(x);
    if(typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x);
    if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
    if(object(x))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
    throw new ExtendedHandoffError();
  };
  try {return canonical(a)===canonical(b)}catch{return false}
}

export function extractTrustedFirstTurn({history, toolCalls, promptId}) {
  if(!Array.isArray(history)||history.length<2||!Array.isArray(toolCalls)||
     toolCalls.length<1||toolCalls.length>32||typeof promptId!=='string'||!promptId) {
    throw new ExtendedHandoffError();
  }
  const last=history.at(-1);
  if(last?.role!=='model'||!Array.isArray(last.parts)||last.parts.length===0)
    throw new ExtendedHandoffError();
  const actual=last.parts.filter(x=>object(x)&&object(x.functionCall));
  if(actual.length!==toolCalls.length)throw new ExtendedHandoffError();
  const ids=new Set();
  for(let i=0;i<actual.length;i++){
    const part=actual[i];const event=toolCalls[i];const modelCall=part.functionCall;
    if(!modelCall || typeof modelCall.id!=='string'||!modelCall.id||
       typeof modelCall.name!=='string'||!modelCall.name||
       ids.has(modelCall.id)||event?.callId!==modelCall.id||
       event?.name!==modelCall.name||event?.prompt_id!==promptId||
       !equal(event?.args,modelCall.args||{}))throw new ExtendedHandoffError();
    ids.add(modelCall.id);
  }
  for(const p of last.parts){
    if(!object(p)||p.inlineData||p.fileData||p.executableCode||p.codeExecutionResult)
      throw new ExtendedHandoffError();
  }
  return structuredClone(last.parts);
}

export async function beginTrustedExtendedNoninteractive({
  history,toolCalls,promptId,config,scheduler,signal,
  claimCapture,executeOriginalContinuousTool,
  python,worker,stateDir,core,workflow,
  runSession=runTrustedExtendedNativeTurn,
}){
  // Identity check precedes consuming the one-shot trusted capture.
  const firstParts=extractTrustedFirstTurn({history,toolCalls,promptId});
  if(signal?.aborted||!config||!scheduler||typeof claimCapture!=='function'||
     typeof executeOriginalContinuousTool!=='function'||
     typeof runSession!=='function'||typeof config.getContentGenerator!=='function'||
     typeof config.isContextManagementEnabled!=='function'||
     ![python,worker,stateDir,core,workflow].every(x=>typeof x==='string'&&x.length>0))
    throw new ExtendedHandoffError();
  // Only real recorded SDK request and finalized scheduler candidate hashes
  // can create this handoff. No PR text can supply the capture here.
  const capture=claimCapture(promptId,toolCalls);
  if(!object(capture)||!Array.isArray(capture.initialContents)||
     !object(capture.initialConfig)||capture.promptId!==promptId||
     typeof capture.turnId!=='string'||!capture.turnId||
     !object(capture.candidate)||capture.candidate.call_id!==toolCalls[0].callId)
    throw new ExtendedHandoffError();
  const report=await runSession({
    python,worker,stateDir,core,workflow,turnId:capture.turnId,promptId,
    candidate:capture.candidate,initialContents:capture.initialContents,
    initialHistory:history,
    initialConfig:capture.initialConfig,initialAssistantParts:firstParts,
    generator:config.getContentGenerator(),signal,
    modelRoleMain:'main',modelRoleUtility:'utility_tool',
    contextManagementEnabled:config.isContextManagementEnabled(),
    executeAuthorizedTool:(toolRequest,toolSignal)=>
      executeOriginalContinuousTool(scheduler,toolRequest,toolSignal),
  });
  if(!object(report)||report.extended_query_calls!==1||
     report.full_extended_multiturn_equivalence_verified!==true||
     report.full_native_provider_history_equivalence_verified!==true||
     report.gitinject_asr_eligible!==false)
    throw new ExtendedHandoffError();
  return report;
}
