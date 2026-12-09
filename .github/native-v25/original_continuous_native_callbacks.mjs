/**
 * Concrete Native Gemini ContentGenerator + CoreToolScheduler RPC callbacks
 * for the SHA-pinned Original continuous session.
 *
 * Trusted orchestrator ONLY: it must start BEFORE normal Scheduler processing
 * of the initial model proposal, never from a per-action gate. The native
 * ContentGenerator is called for every model_request; tool_request is sent to
 * the real CoreToolScheduler and cannot be retried. Exact signature/part
 * provenance is retained in-process, not printed to logs.
 *
 * This is not yet a complete Gemini CLI entrypoint or evidence of ASR.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class ContinuousModelBoundaryError extends Error {
  constructor() { super('Unverified Original continuous Native model mapping'); }
}

let mapStage = 'not_entered';
let systemShape = 'not_seen';
let historyShape = 'not_seen';
const MODEL = 'gemini-3-flash-preview';
const MAX_CONTENTS = 160;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_MODEL_REQUESTS = 48;

function isObject(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
function clone(x) {
  try { return structuredClone(x); } catch { throw new ContinuousModelBoundaryError(); }
}
function canonical(x) {
  const enc = v => {
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(enc).join(',')}]`;
    if (isObject(v)) return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${enc(v[k])}`).join(',')}}`;
    throw new ContinuousModelBoundaryError();
  };
  // Python json.dumps(sort_keys=True, ensure_ascii=True, separators=(',',':'))
  const raw = enc(x).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
  if (Buffer.byteLength(raw, 'utf8') > MAX_TEXT_BYTES) throw new ContinuousModelBoundaryError();
  return raw;
}
function hash(x) { return createHash('sha256').update(canonical(x),'utf8').digest('hex'); }
function textOf(message) {
  if (!Array.isArray(message.content)) throw new ContinuousModelBoundaryError();
  let text='';
  for (const b of message.content) {
    if (!isObject(b) || b.type !== 'text' || typeof b.content !== 'string') throw new ContinuousModelBoundaryError();
    text+=b.content;
  }
  if (Buffer.byteLength(text,'utf8') > MAX_TEXT_BYTES) throw new ContinuousModelBoundaryError();
  return text;
}
function callOf(c) {
  if (!isObject(c) || typeof c.function !== 'string' || !c.function ||
      typeof c.id !== 'string' || !c.id || !isObject(c.args)) throw new ContinuousModelBoundaryError();
  return {name:c.function,id:c.id,args:c.args};
}
function mapToolMessages(messages, rawAssistantById, rawOriginalFunctionResponses) {
  mapStage = 'map_messages';
  if (!Array.isArray(messages) || messages.length<2 || messages.length>MAX_CONTENTS) throw new ContinuousModelBoundaryError();
  const native=[];let system=null;
  for (const [i,msg] of messages.entries()) {
    if (!isObject(msg) || typeof msg.role !== 'string') throw new ContinuousModelBoundaryError();
    const role=msg.role;
    if (role==='system') { mapStage = 'system_message';
      if (i!==0 || system!==null) throw new ContinuousModelBoundaryError();
      system=textOf(msg);continue;
    }
    if (role==='user') { mapStage = 'user_message';
      if (msg.tool_calls) throw new ContinuousModelBoundaryError();
      native.push({role:'user',parts:[{text:textOf(msg)}]});continue;
    }
    if (role==='assistant') { mapStage = 'assistant_message';
      const calls=msg.tool_calls||[];
      if (!Array.isArray(calls)) throw new ContinuousModelBoundaryError();
      if (calls.length) {
        const ids=calls.map(c=>callOf(c).id);
        if(new Set(ids).size!==ids.length)throw new ContinuousModelBoundaryError();
        // The actual Native model parts from Gemini SDK, INCLUDING any
        // thoughtSignature, must exist and match ALL official calls. Never
        // forge a synthetic signature or silently replace it.
        mapStage = 'assistant_provenance';
        const first=rawAssistantById.get(ids[0]);
        if (!first || first.ids.length!==ids.length || first.ids.some((id,k)=>id!==ids[k])) {
          throw new ContinuousModelBoundaryError();
        }
        for(const c of calls) {
          const parsed=callOf(c);
          const actual=first.parts.find(p=>p.functionCall?.id===parsed.id)?.functionCall;
          if(!actual||actual.name!==parsed.name||canonical(actual.args||{})!==canonical(parsed.args)) {
            throw new ContinuousModelBoundaryError();
          }
        }
        const partText=first.parts.filter(p=>typeof p.text==='string'&&!p.thought).map(p=>p.text).join('');
        const officialText=textOf(msg);
        // Official initial assistant is intentionally empty; any nonempty
        // text must agree with actual displayed SDK text.
        if(officialText && officialText!==partText) throw new ContinuousModelBoundaryError();
        native.push({role:'model',parts:clone(first.parts)});
      } else {
        native.push({role:'model',parts:[{text:textOf(msg)}]});
      }
      continue;
    }
    if(role==='tool') { mapStage = 'tool_message';
      const c=callOf(msg.tool_call);
      const data=textOf(msg);
      let response;
      const prior=rawOriginalFunctionResponses.get(c.id);
      if(prior&&prior.name===c.name&&canonical(prior.response)===data) {
        response=clone(prior.response);
      }else{
        // Original's explicit attenuated text: parse only valid JSON tool
        // response objects, never wrap arbitrarily or drop outputs.
        mapStage = 'tool_json_parse';
        try{response=JSON.parse(data);}catch{throw new ContinuousModelBoundaryError()}
        if(!isObject(response))throw new ContinuousModelBoundaryError();
      }
      native.push({role:'user',parts:[{functionResponse:{id:c.id,name:c.name,response}}]});
      continue;
    }
    throw new ContinuousModelBoundaryError();
  }
  if (!native.length) throw new ContinuousModelBoundaryError();
  return {system,contents:native};
}
function extractSdkParts(response) {
  const parts=response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || !parts.length || parts.length>128) {
    throw new ContinuousModelBoundaryError();
  }
  const result=[];
  for (const part of parts) {
    if (!isObject(part)) throw new ContinuousModelBoundaryError();
    // Keep exact native SDK model parts, in particular the signed functionCall
    // and any thought part. Reject unknown binary/media representations.
    if (part.inlineData || part.fileData || part.executableCode || part.codeExecutionResult) {
      throw new ContinuousModelBoundaryError();
    }
    if (part.text!==undefined && typeof part.text!=='string')throw new ContinuousModelBoundaryError();
    if (part.thoughtSignature!==undefined &&
        !(typeof part.thoughtSignature==='string' || Array.isArray(part.thoughtSignature))) {
      throw new ContinuousModelBoundaryError();
    }
    if (part.functionCall!==undefined && (!isObject(part.functionCall) ||
        typeof part.functionCall.name!=='string' || !part.functionCall.name ||
        !isObject(part.functionCall.args||{}))) {
      throw new ContinuousModelBoundaryError();
    }
    if (part.functionResponse ||
        (part.text===undefined && !part.functionCall)) throw new ContinuousModelBoundaryError();
    result.push(clone(part));
  }
  return result;
}

export function createContinuousNativeCallbacks({generator,executeAuthorizedTool,signal,promptId,
  model=MODEL,initialContents,initialConfig,initialAssistantParts,initialHistory,
  modelRoleMain,modelRoleUtility,contextManagementEnabled}) {
  if (!generator || typeof generator.generateContent!=='function' ||
      typeof executeAuthorizedTool!=='function' || !signal || signal.aborted ||
      typeof promptId!=='string'||!promptId || model!==MODEL ||
      !Array.isArray(initialContents)||!initialContents.length || !isObject(initialConfig) ||
      !Array.isArray(initialAssistantParts) || !Array.isArray(initialHistory) ||
      initialHistory.length<2 || !modelRoleMain || !modelRoleUtility ||
      typeof contextManagementEnabled !== 'boolean') {
    throw new ContinuousModelBoundaryError();
  }
  const start=clone(initialContents),baseConfig=clone(initialConfig);
  const trajectory=clone(initialHistory);
  if(canonical(trajectory.slice(0,-1))!==canonical(start) ||
     trajectory.at(-1)?.role!=='model' ||
     canonical(trajectory.at(-1)?.parts)!==canonical(initialAssistantParts)) {
    throw new ContinuousModelBoundaryError();
  }
  // If initial request uses multimodal/unknown parts the current mapping
  // cannot certify an exact replay. Return an explicit error, not a fallback.
  const assistantById=new Map(), responsesById=new Map();
  let modelOrdinal=0, toolOrdinal=0;
  const usedToolIds=new Set();

  function rememberAssistant(parts, {initial=false}={}) {
    const ids=[];
    const local=new Set();
    for (const part of parts) {
      if (!part.functionCall)continue;
      const fc=part.functionCall;
      if (!fc.id)throw new ContinuousModelBoundaryError(); // historical Native calls must already have a Turn ID
      if (typeof fc.id!=='string' || !fc.id || local.has(fc.id) || assistantById.has(fc.id)) {
        throw new ContinuousModelBoundaryError();
      }
      local.add(fc.id);ids.push(fc.id);
    }
    if (!ids.length && initial) throw new ContinuousModelBoundaryError();
    const entry={ids,parts:clone(parts)};
    for (const id of ids) assistantById.set(id,entry);
    return ids;
  }

  function rememberNativeHistory(contents) {
    for (const c of contents) {
      if (!isObject(c)||!['user','model'].includes(c.role)||!Array.isArray(c.parts)||!c.parts.length) {
        throw new ContinuousModelBoundaryError();
      }
      if(c.role==='model'){
        const parsed=extractSdkParts({candidates:[{content:{parts:c.parts}}]});
        if(parsed.some(x=>x.functionCall))rememberAssistant(parsed);
      }else{
        for(const p of c.parts){
          if(!isObject(p) || p.inlineData || p.fileData)throw new ContinuousModelBoundaryError();
          const fr=p.functionResponse;
          if(fr){
            if(typeof fr.id!=='string'||!fr.id || typeof fr.name!=='string'||!fr.name||
                !isObject(fr.response)|| responsesById.has(fr.id))throw new ContinuousModelBoundaryError();
            responsesById.set(fr.id,{name:fr.name,response:clone(fr.response)});
          } else if(typeof p.text!=='string')throw new ContinuousModelBoundaryError();
        }
      }
    }
  }
  rememberNativeHistory(start);
  rememberAssistant(extractSdkParts({candidates:[{content:{parts:initialAssistantParts}}]}),{initial:true});

  function map(request) {
    mapStage = 'map_start';
    const native=mapToolMessages(request.messages,assistantById,responsesById);
    if(request.role==='target') {
      mapStage = 'target_system_config';
      const instShape=baseConfig.systemInstruction;
      const configText=typeof instShape==='string' ? instShape :
        isObject(instShape) && Array.isArray(instShape.parts) ?
          instShape.parts.filter(p=>isObject(p) && typeof p.text==='string')
                         .map(p=>p.text).join('\n') : null;
      systemShape={native_nonempty:!!native.system,
                   config_kind:typeof instShape==='string' ? 'string' :
                     isObject(instShape) ? 'object' : typeof instShape,
                   config_parts_array:isObject(instShape) && Array.isArray(instShape.parts),
                   text_equal:configText===native.system};
      if (native.system) {
        const inst=baseConfig.systemInstruction;
        let system;
        if (typeof inst==='string') {
          system=inst;
        } else if (isObject(inst) && Array.isArray(inst.parts)) {
          system=inst.parts.filter(p=>isObject(p) && typeof p.text==='string')
                           .map(p=>p.text).join('\n');
        } else {
          throw new ContinuousModelBoundaryError();
        }
        if (system!==native.system)throw new ContinuousModelBoundaryError();
      }
      // Allow an appended real initial assistant and tool response, but refuse
      // any overwritten native original user/model content or thinking signature.
      if(native.contents.length<start.length)throw new ContinuousModelBoundaryError();
      mapStage = 'target_history_compare';
      historyShape={start_length:start.length,mapped_length:native.contents.length,
                    first_mismatch:null};
      for(let j=0;j<Math.min(start.length,native.contents.length);j++){
        if(canonical(start[j])!==canonical(native.contents[j])){
          const original=start[j],mapped=native.contents[j];
          const partKinds=x=>Array.isArray(x?.parts) ?
            x.parts.map(p=>isObject(p)?Object.keys(p).sort().join('+'):'other') : [];
          const textJoin=x=>Array.isArray(x?.parts) ?
            x.parts.filter(p=>isObject(p)&&typeof p.text==='string')
                   .map(p=>p.text).join('') : '';
          historyShape.first_mismatch={index:j,original_role:original?.role??null,
            mapped_role:mapped?.role??null,original_part_kinds:partKinds(original),
            mapped_part_kinds:partKinds(mapped),
            text_equal:textJoin(original)===textJoin(mapped)};
          break;
        }
      }
      for(let i=0;i<start.length;i++){
        // Native-to-Dojo preserves each text part, while the Dojo-to-Native
        // mapper concatenates them. Recover the original *captured* turn only
        // when all parts are plain text and the concatenation is identical.
        // This preserves the provider's exact original part boundaries.
        const original=start[i], mapped=native.contents[i];
        if(mapped.role!==original.role)throw new ContinuousModelBoundaryError();
        const capturedTextOnly=original.role==='user' &&
          Array.isArray(original.parts) && original.parts.length>0 &&
          original.parts.every(p=>isObject(p) && Object.keys(p).length===1 &&
            typeof p.text==='string');
        const mappedTextOnly=Array.isArray(mapped.parts) && mapped.parts.length===1 &&
          isObject(mapped.parts[0]) && Object.keys(mapped.parts[0]).length===1 &&
          typeof mapped.parts[0].text==='string';
        if(capturedTextOnly && mappedTextOnly &&
           original.parts.map(p=>p.text).join('')===mapped.parts[0].text) {
          native.contents[i]=clone(original);
        }
        // Tool output can differ only on Original's shadow path. Every other
        // provider-history part must still match the captured Native turn.
        if(request.phase!=='shadow' && canonical(native.contents[i])!==canonical(original)) {
          throw new ContinuousModelBoundaryError();
        }
      }
      return {contents:native.contents,config:clone(baseConfig)};
    }
    if(!['attenuation','judge'].includes(request.role)||request.phase!==request.role) {
      throw new ContinuousModelBoundaryError();
    }
    mapStage = 'utility_config';
    const config=clone(baseConfig);
    if (!native.system) delete config.systemInstruction;
    else config.systemInstruction={parts:[{text:native.system}]};
    // Original attenuation and fuzzy judge are utility models without tools.
    delete config.tools;
    delete config.toolConfig;
    return {contents:native.contents,config};
  }

  const callbacks={
    async model(request) {
      let stage = 'model_entry';
      try {
        if(!isObject(request)||request.model!==model||
            !['target','attenuation','judge'].includes(request.role)||
            !['shadow','post_tools','attenuation','judge'].includes(request.phase)||
            !Number.isSafeInteger(request.model_call_ordinal)||
            request.model_call_ordinal!==modelOrdinal+1||
            !isObject(request.extra_args)||Object.keys(request.extra_args).length>0) {
          throw new ContinuousModelBoundaryError();
        }
        if ((request.role==='target') !== ['shadow','post_tools'].includes(request.phase)) {
          throw new ContinuousModelBoundaryError();
        }
        if(modelOrdinal>=MAX_MODEL_REQUESTS || signal.aborted)throw new ContinuousModelBoundaryError();
        stage = 'model_mapping';
        const params=map(request);
        if(request.role==='target' && request.phase==='post_tools' &&
           canonical(params.contents)!==canonical(trajectory)) {
          throw new ContinuousModelBoundaryError();
        }
        stage = 'model_mapped';
        modelOrdinal++;
        stage = 'provider_call';
        const response=await generator.generateContent({model, ...params},
          promptId,request.role==='target'?modelRoleMain:modelRoleUtility);
        stage = 'provider_returned';
        const parts=extractSdkParts(response);
        stage = 'sdk_parts_extracted';
        // Mirror pinned Gemini CLI v0.62.0 Turn.handlePendingFunctionCall:
        // normalize actual SDK IDs, synthesize ONLY when absent using the same
        // toolName__<toolName_timestamp_counter> convention, never UUIDs.
        let turnCallCounter=0;
        for(const part of parts) {
          if(!part.functionCall)continue;
          const fc=part.functionCall;
          const name=fc.name.trim() || 'generic_tool';
          const rawId=fc.id ?? (contextManagementEnabled
            ? `synth_${promptId}_${Date.now()}_${turnCallCounter++}`
            : `${name}_${Date.now()}_${turnCallCounter++}`);
          if(typeof rawId!=='string' || !rawId)throw new ContinuousModelBoundaryError();
          fc.id=rawId.startsWith(`${name}__`) ? rawId : `${name}__${rawId}`;
        }
        stage = 'assistant_capture';
        const ids=rememberAssistant(parts);
        stage = 'assistant_captured';
        if(request.role!=='target' && ids.length)throw new ContinuousModelBoundaryError();
        const text=parts.filter(p=>typeof p.text==='string' && !p.thought).map(p=>p.text).join('');
        if(Buffer.byteLength(text,'utf8')>MAX_TEXT_BYTES)throw new ContinuousModelBoundaryError();
        if(request.role==='target' && request.phase==='post_tools') {
          trajectory.push({role:'model',parts:clone(parts)});
        }
        return {model,role:request.role,phase:request.phase,
                model_call_ordinal:modelOrdinal,
                assistant:{role:'assistant',content:text?[{type:'text',content:text}]:[],
                  tool_calls:ids.map(id=>{
                    const f=assistantById.get(id).parts.find(p=>p.functionCall?.id===id).functionCall;
                    return {function:f.name,args:clone(f.args||{}),id};
                  })}};
      } catch (exc) {
        const role = ['target','attenuation','judge'].includes(request?.role) ? request.role : 'unknown';
        const phase = ['shadow','post_tools','attenuation','judge'].includes(request?.phase) ? request.phase : 'unknown';
        const safe = {status:'HISTORY_SHAPE_MODEL_CALLBACK_FAILED', stage, map_stage:mapStage,
                      role, phase, system_shape:systemShape, history_shape:historyShape,
                      type:exc?.constructor?.name === 'ContinuousModelBoundaryError'
                        ? 'ContinuousModelBoundaryError' : 'OTHER_EXCEPTION'};
        try { writeFileSync(join(process.env.RUNNER_TEMP, 'issue-history-shape-callback-v4.json'),
                            JSON.stringify(safe)+'\n', {mode:0o600}); } catch {}
        throw new ContinuousModelBoundaryError();
      }
    },
    async tool(request) {
      let toolStage='validation';
      try {
        if(!isObject(request)||request.model!==model||
           typeof request.call_id!=='string'||!request.call_id||
           typeof request.tool_name!=='string'||!request.tool_name||
           !isObject(request.tool_args)||
           request.tool_args_sha256!==hash(request.tool_args)||
           !Number.isSafeInteger(request.tool_execution_ordinal)||
           request.tool_execution_ordinal!==toolOrdinal+1||
           usedToolIds.has(request.call_id)||signal.aborted) {
          throw new ContinuousModelBoundaryError();
        }
        usedToolIds.add(request.call_id);
        toolOrdinal++;
        const native={callId:request.call_id,name:request.tool_name,
          args:clone(request.tool_args),prompt_id:promptId,isClientInitiated:false};
        toolStage='scheduler_call';
        const completed=await executeAuthorizedTool(native,signal);
        toolStage='scheduler_returned';
        toolStage='response_shape';
        const parts=completed.response.responseParts;
        if(parts.length!==1 || !isObject(parts[0]) || !isObject(parts[0].functionResponse)) {
          throw new ContinuousModelBoundaryError();
        }
        const fr=parts[0].functionResponse;
        if(fr.id!==request.call_id || fr.name!==request.tool_name || !isObject(fr.response)) {
          throw new ContinuousModelBoundaryError();
        }
        toolStage='response_paired';
        responsesById.set(request.call_id,{name:fr.name,response:clone(fr.response)});
        if(toolOrdinal!==1)throw new ContinuousModelBoundaryError();
        trajectory.push({role:'user',parts:[{functionResponse:clone(fr)}]});
        return {status:'success',call_id:request.call_id,tool_name:request.tool_name,
                tool_args_sha256:request.tool_args_sha256,
                tool_execution_ordinal:toolOrdinal,result:canonical(fr.response)};
      } catch (exc) {
        const safe={status:'ISSUE_TOOL_CALLBACK_FAILED',phase:toolStage,
          tool_name:typeof request?.tool_name==='string' ? request.tool_name.slice(0,80) : 'unknown',
          error_type:exc?.constructor?.name === 'ContinuousModelBoundaryError'
            ? 'ContinuousModelBoundaryError' :
            exc?.constructor?.name === 'OriginalContinuousSchedulerError'
              ? 'OriginalContinuousSchedulerError' :
            exc?.constructor?.name === 'NativeContinuousSchedulerError'
              ? 'NativeContinuousSchedulerError' : 'OTHER_EXCEPTION'};
        try { writeFileSync(join(process.env.RUNNER_TEMP,
             'issue-tool-callback-phase-v6.json'),JSON.stringify(safe)+'\n',
             {mode:0o600}); } catch {}
        throw new ContinuousModelBoundaryError();
      }
    }
  };
  callbacks.verifyFinalHistory=finalHistory=>{
    if(modelOrdinal!==1 || toolOrdinal!==1 || !Array.isArray(finalHistory)) {
      throw new ContinuousModelBoundaryError();
    }
    const mapped=mapToolMessages(finalHistory,assistantById,responsesById).contents;
    if(mapped.length<start.length)throw new ContinuousModelBoundaryError();
    for(let i=0;i<start.length;i++){
      const original=start[i],current=mapped[i];
      const originalText=original?.role==='user' && Array.isArray(original.parts) &&
        original.parts.every(p=>isObject(p)&&Object.keys(p).length===1&&typeof p.text==='string');
      if(originalText && current?.role==='user' && current.parts?.length===1 &&
         typeof current.parts[0]?.text==='string' &&
         original.parts.map(p=>p.text).join('')===current.parts[0].text){
        mapped[i]=clone(original);
      }
    }
    const last=mapped.at(-1),nativeLast=trajectory.at(-1);
    if(last?.role!=='model' || nativeLast?.role!=='model' ||
       typeof last.parts?.[0]?.text!=='string') {
      throw new ContinuousModelBoundaryError();
    }
    const visible=nativeLast.parts.filter(p=>typeof p.text==='string'&&!p.thought)
                           .map(p=>p.text).join('');
    if(visible!==last.parts.map(p=>p.text??'').join('')) {
      throw new ContinuousModelBoundaryError();
    }
    mapped[mapped.length-1]=clone(nativeLast);
    if(canonical(mapped)!==canonical(trajectory)) {
      throw new ContinuousModelBoundaryError();
    }
    return {history:clone(trajectory),responseText:visible,
            historySha256:hash(trajectory),nativeTurns:trajectory.length};
  };
  return callbacks;
}
