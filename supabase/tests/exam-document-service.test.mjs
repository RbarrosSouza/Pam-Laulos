// Executes the actual Edge handler with isolated Supabase/Storage/OAuth adapters.
// SQL behavior is covered separately by exam-documents.test.mjs. No live service is contacted.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {verifyHopelabNoticeV2Reservation} from '../../scripts/exames/intake/hopelab-notice-v2-runtime.mjs';
const require=createRequire(import.meta.url);
const ts=require('typescript');
const documentId='30000000-0000-0000-0000-000000000001';
const sourceId='30000000-0000-0000-0000-000000000002';
const petId='20000000-0000-0000-0000-000000000001';
const userId='10000000-0000-0000-0000-000000000001';
const taskId='40000000-0000-0000-0000-000000000001';
const token='50000000-0000-0000-0000-000000000001';
const fixtureBytes=new TextEncoder().encode('%PDF-1.4\nSynthetic fixture; no patient data.\n%%EOF');
const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',fixtureBytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
const env=new Map([['SUPABASE_URL','https://fixture.invalid'],['SUPABASE_SERVICE_ROLE_KEY','fixture-service-secret'],['EXAM_INGESTION_API_KEY','fixture-worker-secret']]);
const objects=new Map();
const calls=[];
const clientKeys=[];
const authCalls=[];
const readWarnings=[];
let missingObjectCode='404';
let signedUrlMissing=false;
let docs, tasks, stageClaimed=true, uploadFails=false, recorded=[], composioCalls=[], composioFails=false, driveFetchEnabled=false, intakeClaim=null, v2SourceReserved=false, deleteStorageFails=false, stagedExcluded=false;
function reset() {
  missingObjectCode='404'; signedUrlMissing=false; readWarnings.length=0; objects.clear(); calls.length=0; clientKeys.length=0; authCalls.length=0; recorded=[];
  env.set("EXAM_INGESTION_API_KEY","fixture-worker-secret"); stageClaimed=true; uploadFails=false;
  env.delete('EXAM_INTAKE_MONITOR_API_KEY'); intakeClaim=null; v2SourceReserved=false;
  deleteStorageFails=false;
  stagedExcluded=false;
  env.delete("EXAM_SUPABASE_SECRET_KEY_NAME"); env.delete("SUPABASE_SECRET_KEYS");
  composioCalls=[]; composioFails=false; driveFetchEnabled=false;
  docs=[{id:documentId,sha256:hash,size_bytes:fixtureBytes.byteLength,mime_type:'application/pdf',original_name:'fixture.pdf',
    file_status:'pending',identification_status:'confirmed',pet_id:petId,confirmed_data:{exam_date:'2026-10-09',exam_type:'Fixture'},
    staging_bucket:'exam_documents_staging',staging_path:`${documentId}/original.pdf`,storage_bucket:null,storage_path:null,drive_file_id:null}];
  tasks=[{id:taskId,document_id:documentId,destination:'nexus',status:'reserved',lease_token:token,lease_until:new Date(Date.now()+600_000).toISOString()}];
  env.delete('GOOGLE_DRIVE_ACCESS_TOKEN'); env.delete('GOOGLE_DRIVE_REFRESH_TOKEN');
  for(const key of ['EXAM_DRIVE_READER','COMPOSIO_CONSUMER_API_KEY','COMPOSIO_DRIVE_ACCOUNT','COMPOSIO_FILE_DOWNLOAD_HOSTS','COMPOSIO_STAGING_SCOPE']) env.delete(key);
}
function tableRows(name) {
  if(name==='exam_document') return docs;
  if(name==='exam_document_delivery') return tasks;
  if(name==='exam_document_member') return [{user_id:userId,active:true}];
  if(name==='exam_document_configuration') return [{max_file_bytes:20*1024*1024}];
  return [];
}
function table(name) {
  let filters=[],mode='select',patch;
  const chain={
    select(){return chain},eq(k,v){filters.push([k,v]);return chain},
    update(value){mode='update';patch=value;return chain},
    insert(value){mode='insert';patch=value;return chain},
    async result(single=false){
      const rows=tableRows(name).filter(r=>filters.every(([k,v])=>r[k]===v));
      if(mode==='update'){rows.forEach(r=>Object.assign(r,patch));return {data:rows,error:null}}
      if(mode==='insert'){recorded.push({table:name,value:patch});return {data:null,error:null}}
      return {data:single ? rows[0] || null : rows,error:single && !rows[0] ? {code:'NOT_FOUND'} : null};
    },maybeSingle(){return chain.result(true)},single(){return chain.result(true)},
    then(resolve,reject){return chain.result().then(resolve,reject)},
  };
  return chain;
}
const client={
  auth:{async getUser(access){authCalls.push(access);return access==='fixture-user-token' ? {data:{user:{id:userId}},error:null}
    : access==='fixture-outsider-token' ? {data:{user:{id:sourceId}},error:null} : {data:{user:null},error:{message:'invalid'}}}},
  from:table,
  storage:{from(bucket){return {
    async download(path){const bytes=objects.get(`${bucket}:${path}`);return bytes ? {data:new Blob([bytes]),error:null} : {data:null,error:{statusCode:missingObjectCode}}},
    async upload(path,bytes,options){calls.push({op:'upload',bucket,path,options});
      if(uploadFails) return {error:{statusCode:'503'}};
      if(objects.has(`${bucket}:${path}`)) return {error:{statusCode:'409'}};
      objects.set(`${bucket}:${path}`,new Uint8Array(bytes));return {error:null};},
    async createSignedUrl(path,ttl){calls.push({op:'signed',bucket,path,ttl});return signedUrlMissing ? {data:null,error:{statusCode:'404'}} : {data:{signedUrl:'https://fixture.invalid/signed-private-url'},error:null}},
    async remove(paths){calls.push({op:'remove',bucket,paths});if(deleteStorageFails)return {error:{statusCode:'503'}};for(const path of paths)objects.delete(`${bucket}:${path}`);return {error:null}},
  }}},
  async rpc(name,args){calls.push({op:'rpc',name,args});
    if(name==='begin_exam_document_deletion') return {data:{state:'deleting',storage_bucket:null,storage_path:null,staging_bucket:'exam_documents_staging',staging_path:`${documentId}/original.pdf`},error:null};
    if(name==='finish_exam_document_deletion') return {data:{state:'deleted'},error:null};
    if(name==='reserve_exam_intake_alert') return {data:intakeClaim || {claimed:false},error:null};
    if(name==='reserve_exam_document_source') return {data:{document_id:sourceId},error:null};
    if(name==='reserve_exam_intake_source') {
      const source=args.p_source;
      v2SourceReserved=source?.metadata?.hopelab_notice_protocol==='gmail_notice_link_v2';
      return {data:v2SourceReserved ? {document_id:documentId,hopelab_notice_v2:{contract:'hopelab_notice_v2_hold_v1',source_id:sourceId,notice_id:source.message_id,url_sha256:source.metadata.link_sha256,group_hold_enforced:true}} : {document_id:sourceId},error:null};
    }
    if(name==='stage_exam_intake_file') return {data:{document_id:documentId,document:{...docs[0]},claimed:stageClaimed,delivery_id:taskId,lease_token:token,...(v2SourceReserved?{notice_snapshots_recorded:1,group_hold:true}:{})},error:null};
    if(name==='attach_exam_manual_upload') return {data:stagedExcluded?{document_id:documentId,excluded:true,claimed:false,upload_required:false}:{document_id:documentId,document:{...docs[0]},claimed:stageClaimed,delivery_id:taskId,lease_token:token},error:null};
    if(name==='stage_exam_document_file') return {data:stagedExcluded?{document_id:documentId,excluded:true,claimed:false,upload_required:false}:{document_id:documentId,document:{...docs[0]},claimed:stageClaimed,delivery_id:taskId,lease_token:token},error:null};
    if(name==='complete_exam_document_delivery') return {data:{task:{status:'completed'},exame_id:'fixture-exam'},error:null};
    return {data:{name,args},error:null};
  },
};
// Execute the real OAuth reader with an injected HTTP provider; no real account/network.
async function fixtureFetch(url,init) {
  calls.push({op:'fetch',url:String(url),init});
  if(!driveFetchEnabled) throw new Error('Unexpected external request in isolated tests');
  if(String(url).includes('fields=')) return Response.json({id:'fixture-drive',parents:['fixture-folder'],mimeType:'application/pdf',trashed:false,size:String(fixtureBytes.length),sha256Checksum:hash});
  return new Response(fixtureBytes,{headers:{'Content-Type':'application/pdf'}});
}
const readerExports={};
const readerSource=await readFile(new URL('../functions/exam-document-service/composio-original-reader.ts',import.meta.url),'utf8');
const readerScript=ts.transpileModule(readerSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
vm.runInNewContext(readerScript,{exports:readerExports,Request,Response,URL,URLSearchParams,AbortController,
  crypto,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,Date,setTimeout,clearTimeout,fetch:fixtureFetch});
const keyExports={};
const keySource=await readFile(new URL('../functions/exam-document-service/supabase-privileged-key.ts',import.meta.url),'utf8');
vm.runInNewContext(ts.transpileModule(keySource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:keyExports});
let handler;
const source=await readFile(new URL('../functions/exam-document-service/index.ts',import.meta.url),'utf8');
const intakeSource=await readFile(new URL('../functions/exam-document-service/intake-service-routes.ts',import.meta.url),'utf8');
const intakeExports={};
vm.runInNewContext(ts.transpileModule(intakeSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:intakeExports,TextEncoder});
const pipelineExports={};
const pipelineSource=await readFile(new URL('../functions/exam-document-service/pipeline-service-routes.ts',import.meta.url),'utf8');
vm.runInNewContext(ts.transpileModule(pipelineSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:pipelineExports,TextEncoder,URL,AbortSignal,fetch:async()=>{throw new Error('Unexpected pipeline transport in handler fixture')}});
const jevObserverExports={};
const jevObserverSource=await readFile(new URL('../functions/exam-document-service/jev-observer-service.ts',import.meta.url),'utf8');
vm.runInNewContext(ts.transpileModule(jevObserverSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:jevObserverExports});
const monitorAuthExports={};
const monitorAuthSource=await readFile(new URL('../functions/exam-document-service/intake-monitor-auth.ts',import.meta.url),'utf8');
vm.runInNewContext(ts.transpileModule(monitorAuthSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:monitorAuthExports});
const script=ts.transpileModule(source.replace(/^import .*;\s*$/gm,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
vm.runInNewContext(script,{...pipelineExports,...jevObserverExports,...monitorAuthExports,intakeActions:intakeExports.intakeActions,runIntakeAction:intakeExports.runIntakeAction,selectExamSupabasePrivilegedKey:keyExports.selectExamSupabasePrivilegedKey,createClient:(_url,key)=>{clientKeys.push(key);return client},Deno:{env:{get:k=>env.get(k)},serve(fn){handler=fn}},Request,Response,File,Blob,FormData,URL,URLSearchParams,
  crypto,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,Date,
  ComposioOriginalError:readerExports.ComposioOriginalError,
  console:{warn:(...args)=>readWarnings.push(args)},
  oauthDriveReaderConfig:readerExports.oauthDriveReaderConfig,
  readOAuthDriveOriginal:readerExports.readOAuthDriveOriginal,
  // The adapter itself, including real SDK JSON/SSE transport, is tested by composio-original-reader.test.ts.
  composioReaderConfig(get){
    const value={apiKey:get('COMPOSIO_CONSUMER_API_KEY'),driveAccount:get('COMPOSIO_DRIVE_ACCOUNT'),downloadHosts:[get('COMPOSIO_FILE_DOWNLOAD_HOSTS')]};
    if(!value.apiKey || !value.driveAccount || !value.downloadHosts[0]) throw Object.assign(new Error('Leitura Composio incompleta no servidor'),{status:503});
    return value;
  },
  async readComposioDriveOriginal(expected,config){composioCalls.push({expected,config});
    if(composioFails) throw Object.assign(new Error('Leitura Composio indisponível; preservar pendência'),{status:503});
    return fixtureBytes.slice().buffer;
  },
  fetch:async(url,init)=>{calls.push({op:'fetch',url:String(url),init});
    if(driveFetchEnabled) return new Response(fixtureBytes);throw new Error('Unexpected external request in isolated tests');
  },
});
async function request(action,payload={},auth='fixture-worker-secret') {
  return handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{'Content-Type':'application/json',...(auth ? {Authorization:`Bearer ${auth}`} : {})},body:JSON.stringify({action,payload})}));
}
async function monitorRequest(action,payload={},auth='e'.repeat(64)) {
  return handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${auth}`,'X-Exam-Intake-Monitor':'1'},body:JSON.stringify({action,payload})}));
}
async function manual() {
  const form=new FormData();form.set('action','upload');form.set('payload',JSON.stringify({message_id:'fixture-upload'}));
  form.set('file',new File([fixtureBytes],'fixture.pdf',{type:'application/pdf'}));
  return handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{Authorization:'Bearer fixture-user-token'},body:form}));
}
let count=0;
async function check(name,run){reset();await run();count++;console.log(`ok ${count} - ${name}`)}
await check('missing authorization is refused',async()=>assert.equal((await request('file',{document_id:documentId},null)).status,401));
await check('named modern key reaches the actual handler client without changing worker authorization',async()=>{
  env.set('EXAM_SUPABASE_SECRET_KEY_NAME','exams-only');
  env.set('SUPABASE_SECRET_KEYS',JSON.stringify({default:'sb_secret_wrong_fixture','exams-only':'sb_secret_selected_fixture'}));
  assert.equal((await request('reserve_source',{})).status,200);
  assert.deepEqual(clientKeys,['sb_secret_selected_fixture']);
});
await check('invalid explicit modern key stops before client/auth/RPC and does not expose values or use legacy',async()=>{
  env.set('EXAM_SUPABASE_SECRET_KEY_NAME','missing-name');
  env.set('SUPABASE_SECRET_KEYS',JSON.stringify({default:'sb_secret_hidden_fixture'}));
  const res=await request('reserve_source',{});assert.equal(res.status,503);
  assert.deepEqual(await res.json(),{error:'EXAM_SUPABASE_SECRET_KEY_NOT_FOUND',code:'EXAM_DOCUMENT_ERROR'});
  assert.equal(clientKeys.length,0);assert.equal(calls.length,0);
});
async function rawAuthorizationRequest(value) {
  return handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{'Content-Type':'application/json',Authorization:value},body:JSON.stringify({action:'reserve_source',payload:{}})}));
}
await check('raw 32-byte worker token reaches worker action only when equal to the dedicated secret',async()=>{
  env.set('EXAM_INGESTION_API_KEY','c'.repeat(64));
  assert.equal((await rawAuthorizationRequest('c'.repeat(64))).status,200);
  assert.equal(calls.filter(c=>c.op==='rpc').length,1);
});
await check('different raw worker token is refused before all RPCs',async()=>{
  env.set('EXAM_INGESTION_API_KEY','c'.repeat(64));
  assert.equal((await rawAuthorizationRequest('d'.repeat(64))).status,401);assert.equal(calls.length,0);assert.equal(authCalls.length,0);
});
await check('missing dedicated worker key refuses raw token',async()=>{
  env.delete('EXAM_INGESTION_API_KEY');assert.equal((await rawAuthorizationRequest('c'.repeat(64))).status,401);assert.equal(calls.length,0);assert.equal(authCalls.length,0);
});
await check('raw user JWT-like marker cannot bypass Bearer and active membership',async()=>{
  assert.equal((await rawAuthorizationRequest('fixture-user-token')).status,401);assert.equal(calls.length,0);assert.equal(authCalls.length,0);
});
await check('malformed raw scheme, length and whitespace cannot become worker authorization',async()=>{
  env.set('EXAM_INGESTION_API_KEY','c'.repeat(64));
  for(const value of ['Token '+'c'.repeat(64),'c'.repeat(63),'c'.repeat(65),'Bearer'+'c'.repeat(64),'c'.repeat(32)+' '+'c'.repeat(32),'c'.repeat(64)+','+'c'.repeat(64),'C'.repeat(64)])
    assert.equal((await rawAuthorizationRequest(value)).status,401);
  assert.equal(calls.length,0);
});
await check('expired/unknown user tokens are refused',async()=>assert.equal((await request('file',{document_id:documentId},'invalid-user')).status,401));
await check('authenticated outsider cannot retrieve clinical PDF',async()=>assert.equal((await request('file',{document_id:documentId},'fixture-outsider-token')).status,403));
await check('member cannot use ingestion/service actions',async()=>assert.equal((await request('reserve_source',{},'fixture-user-token')).status,403));
await check('pipeline claims, dispatch and rename remain worker-only and outside monitor scope',async()=>{
  for(const action of pipelineExports.pipelineActions) {
    assert.equal((await request(action,{},'fixture-user-token')).status,403);
  }
  assert.equal(calls.length,0);
  env.set('EXAM_INTAKE_MONITOR_API_KEY','e'.repeat(64));
  assert.equal((await monitorRequest('worker_acquire',{stage:'group',worker:'n8n:123'})).status,403);
  assert.equal(calls.length,0);
});
await check('pipeline reserve uses its global fence while the legacy consumer remains compatible',async()=>{
  assert.equal((await request('reserve_tasks',{destination:'group',worker:'n8n:123',worker_lease_token:token})).status,200);
  assert.equal(calls[0].name,'reserve_exam_pipeline_tasks');assert.equal(calls[0].args.p_worker_lease_token,token);
  calls.length=0;
  assert.equal((await request('reserve_tasks',{destination:'group',worker:'legacy:123'})).status,200);
  assert.equal(calls[0].name,'reserve_exam_document_delivery');
});
await check('actual pipeline handler hashes the caption before obtaining the unique dispatch grant',async()=>{
  const caption='🧪 Exame sintético';
  assert.equal((await request('group_begin',{delivery_id:taskId,lease_token:token,presentation_revision:'a'.repeat(32),content:caption})).status,200);
  assert.equal(calls.length,1);assert.equal(calls[0].name,'begin_exam_group_dispatch');
  assert.equal(calls[0].args.p_content_sha256,Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(caption))).toString('hex'));
});
await check('JEV observer reserve and begin reach only their fenced RPCs with the existing worker credential',async()=>{
  assert.equal((await request('jev_observe_reserve',{worker:'n8n:observer-fixture',model:'ignored',enabled:true})).status,200);
  assert.equal((await request('jev_observe_begin',{observation_id:taskId,lease_token:token,document_id:documentId})).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    {op:'rpc',name:'reserve_exam_jev_observation',args:{p_worker:'n8n:observer-fixture'}},
    {op:'rpc',name:'begin_exam_jev_observation',args:{p_observation_id:taskId,p_lease_token:token}},
  ]);
  assert.equal(authCalls.length,0);
});
await check('JEV observer refuses unauthenticated, member and monitor callers before any RPC',async()=>{
  env.set('EXAM_INTAKE_MONITOR_API_KEY','e'.repeat(64));
  for(const action of jevObserverExports.jevObserverActions){
    assert.equal((await request(action,{},null)).status,401);
    assert.equal((await request(action,{},'invalid-user')).status,401);
    assert.equal((await request(action,{},'fixture-user-token')).status,403);
    assert.equal((await monitorRequest(action,{})).status,403);
  }
  assert.equal(calls.length,0);
});
await check('JEV observer result strips provider bodies, patient fields and credentials before its ledger RPC',async()=>{
  const safe={status:'completed',route:'general_extraction',confidence:0.9,cost_usd:0.001,duration_ms:12,model:'typesafe/jev-1.14',error_code:null};
  const outcome={...safe,provider_body:{content:'synthetic PDF text'},patient_name:'synthetic patient',api_key:'synthetic-secret',request_text:'synthetic request'};
  const result=await request('jev_observe_result',{observation_id:taskId,lease_token:token,outcome});
  assert.equal(result.status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'complete_exam_jev_observation',args:{p_observation_id:taskId,p_lease_token:token,p_outcome:safe}}]);
  const body=await result.json();assert.deepEqual(body.args.p_outcome,safe);
});
await check('daily summary preview/reserve/begin/result are worker-only, including active members',async()=>{
  for(const action of ['pending_summary_preview','pending_summary_reserve','pending_summary_begin','pending_summary_result']){
    assert.equal((await request(action,{},'fixture-user-token')).status,403);
    assert.equal((await request(action,{},'fixture-outsider-token')).status,403);
    assert.equal((await request(action,{},null)).status,401);
  }
  assert.equal(calls.length,0);
});
await check('summary preview performs one read-only RPC and no provider/storage call or client clock override',async()=>{
  assert.equal((await request('pending_summary_preview',{day:'1900-01-01',as_of:'1900-01-01T00:00:00Z',destination_key:'forged'})).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'preview_exam_pending_summary',args:{}}]);
});
await check('summary reserve forwards only the worker; destination/day/dry-run cannot bypass server gates',async()=>{
  assert.equal((await request('pending_summary_reserve',{worker:'n8n:fixture',day:'1900-01-01',destination_key:'forged',dry_run:false,as_of:'1900-01-01'})).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'reserve_exam_pending_summary',args:{p_worker:'n8n:fixture'}}]);
});
await check('summary begin hashes the actual final content and never accepts a caller-provided hash',async()=>{
  const content='🧪 Resumo fixture\nSem dados clínicos.',expected=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  assert.equal((await request('pending_summary_begin',{summary_id:taskId,lease_token:token,destination_key:'fixture-group',content,content_sha256:'forged'})).status,200);
  const actual=calls[0];assert.equal(actual.name,'begin_exam_pending_summary');assert.equal(actual.args.p_content_sha256,expected);
  assert.equal(actual.args.p_content_characters,Array.from(content).length);assert.equal(actual.args.p_destination_key,'fixture-group');
  assert.equal(JSON.stringify(calls).includes(content),false);assert.equal(calls.length,1);
});
await check('summary begin rejects absent/blank/oversize/NUL content or invalid UUID before any RPC',async()=>{
  for(const content of [undefined,null,'','   ','a'.repeat(12001),'bad\u0000content'])
    assert.equal((await request('pending_summary_begin',{summary_id:taskId,lease_token:token,destination_key:'fixture',content})).status,400);
  assert.equal((await request('pending_summary_begin',{summary_id:'invalid',lease_token:token,content:'fixture'})).status,400);
  assert.equal(calls.length,0);
});
await check('summary result requires UUID fences and forwards outcome only to the summary ledger RPC',async()=>{
  const outcome={status:'created',external_id:'9001',external_status:'sent',content_sha256:hash};
  assert.equal((await request('pending_summary_result',{summary_id:taskId,lease_token:'invalid',outcome})).status,400);assert.equal(calls.length,0);
  assert.equal((await request('pending_summary_result',{summary_id:taskId,lease_token:token,outcome})).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'record_exam_pending_summary_result',args:{p_summary_id:taskId,p_lease_token:token,p_outcome:outcome}}]);
});
await check('member cannot begin staging or report a helper result',async()=>{
  for(const action of ['begin_staging','staging_result']) assert.equal((await request(action,{},'fixture-user-token')).status,403);
  assert.equal(calls.length,0);
});
await check('shared staging stays disabled until server scope is configured',async()=>{
  assert.equal((await request('begin_staging',{})).status,503);
  env.set('COMPOSIO_STAGING_SCOPE','invalid scope');assert.equal((await request('begin_staging',{})).status,503);
  assert.equal(calls.length,0);
});
await check('begin staging uses the server scope and performs no helper/external call',async()=>{
  env.set('COMPOSIO_STAGING_SCOPE','fixture-workspace:fixture-account');
  const origin={channel:'email',account_id:'fixture-account',message_id:'fixture-message',attachment_id:'fixture-attachment'};
  assert.equal((await request('begin_staging',{source:origin,file:{sha256:hash,size_bytes:fixtureBytes.length},provider_scope:'payload-cannot-change-scope',deadline_seconds:45})).status,200);
  assert.deepEqual(calls.map(c=>c.name),['begin_exam_document_staging']);
  assert.equal(calls[0].args.p_provider_scope,'fixture-workspace:fixture-account');
  assert.deepEqual(calls[0].args.p_source,origin);
  assert.equal(calls[0].args.p_deadline_seconds,45);
  assert.equal((await request('begin_staging',{source:origin})).status,200);
  assert.equal(calls[1].args.p_file,null);
});
await check('result action requires UUID operation and nonce before its worker RPC',async()=>{
  const outcome={state:'reported',sha256:hash,size_bytes:fixtureBytes.length,helper_reference_sha256:'a'.repeat(64)};
  assert.equal((await request('staging_result',{operation_id:taskId,outcome})).status,400);
  assert.equal(calls.length,0);
  assert.equal((await request('staging_result',{operation_id:taskId,dispatch_nonce:token,outcome})).status,200);
  assert.deepEqual(calls.map(c=>c.name),['record_exam_document_staging']);
  assert.equal(calls[0].args.p_dispatch_nonce,token);
  assert.deepEqual(calls[0].args.p_outcome,outcome);
});
await check('private PDF read checks original hash and returns verified bytes',async()=>{
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  const res=await request('file',{document_id:documentId},'fixture-user-token');assert.equal(res.status,200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()),fixtureBytes);assert.match(res.headers.get('cache-control'),/no-store/);
});
await check('private PDF read refuses corrupted object',async()=>{
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,new Uint8Array(fixtureBytes.length));
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,409);
});
await check('manual retry repairs the canonical staged object, not the duplicate origin',async()=>{
  const res=await manual();assert.equal(res.status,201);assert.equal((await res.json()).document_id,documentId);
  assert.ok(objects.has(`exam_documents_staging:${documentId}/original.pdf`));
  assert.equal(calls.find(c=>c.op==='upload').path,`${documentId}/original.pdf`);
  assert.equal(recorded.find(x=>x.value.event_type==='manual_uploaded').value.actor_id,userId);
});
await check('manual retry with active lease cannot report upload success when bytes are missing',async()=>{
  stageClaimed=false;const res=await manual();assert.equal(res.status,503);assert.equal(recorded.length,0);
});
await check('manual upload of a deleted fingerprint returns conflict and uploads no bytes',async()=>{
  stagedExcluded=true;const res=await manual();assert.equal(res.status,409);assert.match((await res.json()).error,/ficha excluída/);
  assert.equal(calls.some(c=>c.op==='upload'),false);assert.equal(recorded.length,0);
});
await check('failed manual storage releases lease for a recoverable retry',async()=>{
  uploadFails=true;assert.equal((await manual()).status,503);assert.equal(tasks[0].status,'failed');assert.equal(tasks[0].lease_until,null);
});
await check('Nexus attaches deterministic private copy and verifies it before completing SQL',async()=>{
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  const res=await request('attach_nexus',{delivery_id:taskId,lease_token:token});assert.equal(res.status,200);
  const effect=calls.find(c=>c.name==='complete_exam_document_delivery');
  assert.equal(effect.args.p_outcome.storage_path,`${petId}/${documentId}/original.pdf`);assert.equal(effect.args.p_outcome.sha256,hash);
  assert.ok(objects.has(`exam_documents_private:${petId}/${documentId}/original.pdf`));
});
await check('Nexus refuses an already-existing different object instead of replacing it',async()=>{
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  objects.set(`exam_documents_private:${petId}/${documentId}/original.pdf`,new Uint8Array(fixtureBytes.length));
  assert.equal((await request('attach_nexus',{delivery_id:taskId,lease_token:token})).status,409);
  assert.equal(calls.some(c=>c.op==='upload'),false);
});
await check('expired Nexus lease performs no external upload',async()=>{
  tasks[0].lease_until=new Date(Date.now()-1).toISOString();
  assert.equal((await request('attach_nexus',{delivery_id:taskId,lease_token:token})).status,409);assert.equal(calls.some(c=>c.op==='upload'),false);
});
await check('server lacking private Drive OAuth returns explicit configuration error',async()=>{
  docs[0].staging_bucket=null;docs[0].staging_path=null;docs[0].drive_file_id='fixture-drive';
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,503);
});
function driveOriginal() {
  docs[0].staging_bucket=null;docs[0].staging_path=null;docs[0].drive_file_id='fixture-drive';docs[0].drive_folder_id='fixture-folder';
}
function useComposio() {
  env.set('EXAM_DRIVE_READER','composio');env.set('COMPOSIO_CONSUMER_API_KEY','ck_offline_fixture');
  env.set('COMPOSIO_DRIVE_ACCOUNT','googledrive_fixture');env.set('COMPOSIO_FILE_DOWNLOAD_HOSTS','fixture.r2.cloudflarestorage.com');
}
await check('default Drive reader keeps the existing OAuth path',async()=>{
  driveOriginal();env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,200);
  assert.equal(composioCalls.length,0);assert.equal(calls.filter(c=>c.op==='fetch').length,2);
  assert.match(calls.filter(c=>c.op==='fetch').at(-1).url,/www.googleapis.com\/drive\/v3\/files\/fixture-drive\?alt=media&supportsAllDrives=true$/);
  assert.equal(calls.find(c=>c.op==='fetch').init.headers.Authorization,'Bearer fixture-oauth');
});
await check('explicit Composio mode passes persisted ID, folder, size and hash to the reader',async()=>{
  driveOriginal();useComposio();const res=await request('file',{document_id:documentId},'fixture-user-token');assert.equal(res.status,200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()),fixtureBytes);assert.equal(composioCalls.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(composioCalls[0].expected)),{fileId:'fixture-drive',folderId:'fixture-folder',sha256:hash,sizeBytes:fixtureBytes.length});
  assert.equal(composioCalls[0].config.driveAccount,'googledrive_fixture');assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('Composio failure does not fall back to configured OAuth credentials',async()=>{
  driveOriginal();useComposio();composioFails=true;env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,503);
  assert.equal(composioCalls.length,1);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('explicit Composio missing config and unknown reader mode fail closed',async()=>{
  driveOriginal();env.set('EXAM_DRIVE_READER','composio');env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,503);
  env.set('EXAM_DRIVE_READER','unknown');assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,503);
  assert.equal(composioCalls.length,0);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('private Storage stays first even with Composio selected but unconfigured',async()=>{
  env.set('EXAM_DRIVE_READER','composio');docs[0].drive_file_id='fixture-drive';
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,200);
  assert.equal(composioCalls.length,0);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('missing staging object on saved document falls back to Google Drive for file and attach_nexus',async()=>{
  docs[0].file_status='saved';docs[0].drive_file_id='fixture-drive';docs[0].drive_folder_id='fixture-folder';
  env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  const fileRes=await request('file',{document_id:documentId},'fixture-user-token');
  assert.equal(fileRes.status,200);assert.deepEqual(new Uint8Array(await fileRes.arrayBuffer()),fixtureBytes);
  assert.equal(calls.filter(c=>c.op==='fetch').length,2);
  objects.delete(`exam_documents_private:${petId}/${documentId}/original.pdf`);calls.length=0;
  const nexusRes=await request('attach_nexus',{delivery_id:taskId,lease_token:token});
  assert.equal(nexusRes.status,200);
  assert.equal(calls.filter(c=>c.op==='fetch').length,2);
  assert.equal(calls.find(c=>c.name==='complete_exam_document_delivery').args.p_outcome.storage_path,`${petId}/${documentId}/original.pdf`);
});
await check('missing staging object does NOT fall back to Drive when file_status is pending',async()=>{
  docs[0].file_status='pending';docs[0].drive_file_id='fixture-drive';docs[0].drive_folder_id='fixture-folder';
  env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  const res=await request('file',{document_id:documentId},'fixture-user-token');
  assert.equal(res.status,503);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('missing private storage object does NOT fall back to Drive',async()=>{
  docs[0].file_status='saved';docs[0].storage_bucket='exam_documents_private';docs[0].storage_path=`${petId}/${documentId}/original.pdf`;
  docs[0].drive_file_id='fixture-drive';docs[0].drive_folder_id='fixture-folder';
  env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  const res=await request('file',{document_id:documentId},'fixture-user-token');
  assert.equal(res.status,503);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('non-404 staging error does NOT fall back to Drive',async()=>{
  missingObjectCode='503';docs[0].file_status='saved';docs[0].drive_file_id='fixture-drive';docs[0].drive_folder_id='fixture-folder';
  env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=true;
  const res=await request('file',{document_id:documentId},'fixture-user-token');
  assert.equal(res.status,503);assert.equal(calls.some(c=>c.op==='fetch'),false);
});
await check('file_url directs to authenticated file action when staging is missing on saved Drive document',async()=>{
  signedUrlMissing=true;docs[0].file_status='saved';docs[0].drive_file_id='fixture-drive';
  const res=await request('file_url',{document_id:documentId},'fixture-user-token');
  assert.equal(res.status,409);assert.match((await res.json()).error,/Original no Drive/);
});
await check('signed URLs expire and never become permanent document fields',async()=>{
  const res=await request('file_url',{document_id:documentId},'fixture-user-token');assert.equal(res.status,200);
  assert.equal((await res.json()).expires_in,60);assert.equal(calls.find(c=>c.op==='signed').ttl,60);
});
await check('intake routes remain worker-only for authenticated team members',async()=>{
  for(const action of ['intake_begin','intake_resume','intake_event','intake_finish','intake_health','intake_status','intake_lookup_source','intake_list_pending_sources','intake_resolve_receipt_saved','intake_alert_reserve','intake_alert_begin','intake_alert_result','reserve_intake_source','stage_intake_file']) assert.equal((await request(action,{},'fixture-user-token')).status,403);
  assert.equal(calls.filter(c=>c.op==='rpc').length,0);
});
await check('intake event requires fenced identifiers before recording any receipt',async()=>{
  const res=await request('intake_event',{sweep_id:sourceId,run_token:token,event:{kind:'heartbeat'}});assert.equal(res.status,200);
  const call=calls.find(c=>c.name==='record_exam_intake_event');assert.equal(call.args.p_sweep_id,sourceId);assert.equal(call.args.p_run_token,token);
  calls.length=0;assert.equal((await request('intake_event',{sweep_id:'bad',run_token:token,event:{}})).status,400);assert.equal(calls.length,0);
});
await check('intake alert hashes its final content on the server and rejects an empty message',async()=>{
  const res=await request('intake_alert_begin',{alert_id:taskId,lease_token:token,destination_key:'whatsapp_primary',content:'Falha na coleta',content_sha256:'untrusted'});assert.equal(res.status,200);
  const expected=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('Falha na coleta'));
  assert.equal(calls.find(c=>c.name==='begin_exam_intake_alert').args.p_content_sha256,[...new Uint8Array(expected)].map(b=>b.toString(16).padStart(2,'0')).join(''));
  calls.length=0;assert.equal((await request('intake_alert_begin',{alert_id:taskId,lease_token:token,content:' '})).status,400);assert.equal(calls.length,0);
});
await check('new version staging cannot inject privileged staging paths',async()=>{
  assert.equal((await request('stage_intake_file',{document_id:documentId,file:{sha256:hash,size_bytes:100,staging_bucket:'private-injection',staging_path:'overwrite'},worker:'ingestion'})).status,200);
  const file=calls.find(c=>c.name==='stage_exam_intake_file').args.p_file;assert.equal(file.staging_bucket,undefined);assert.equal(file.staging_path,undefined);assert.equal(file.sha256,hash);
});
await check('dedicated monitor reaches exactly the five monitor actions without user membership',async()=>{
  const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);
  const actions=[['intake_health',{}],['intake_status',{}],['intake_alert_reserve',{worker:'gas-monitor'}],['intake_alert_begin',{alert_id:taskId,lease_token:token,destination_key:'whatsapp_primary',content:'Pendência'}],['intake_alert_result',{alert_id:taskId,lease_token:token,outcome:{status:'uncertain',content_sha256:hash}}]];
  for(const [action,payload] of actions){const res=await monitorRequest(action,payload,monitor);assert.equal(res.status,200,action);const body=await res.json();if(action==='intake_status')assert.equal(body.authorization_scope,'intake_monitor');}
  assert.equal(authCalls.length,0);assert.equal(calls.filter(c=>c.op==='rpc').length,5);
});
await check('broad worker never receives the dedicated monitor scope ACK',async()=>{
  env.set('EXAM_INTAKE_MONITOR_API_KEY','e'.repeat(64));const res=await request('intake_status');assert.equal(res.status,200);assert.equal((await res.json()).authorization_scope,undefined);
});
await check('monitor cannot read originals, create sources, mutate collectors or use other worker routes',async()=>{
  const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);
  for(const action of ['file','file_url','upload','attach_nexus','reserve_source','stage_file','reserve_intake_source','stage_intake_file','extract','extraction_result','reserve_tasks','task_result','source_error','reconcile','collection_checkpoint','collection_begin','collection_event','collection_commit','intake_begin','intake_resume','intake_event','intake_finish','intake_lookup_source','intake_list_pending_sources','intake_resolve_receipt_saved','reaction_preview','reaction_reserve_tasks','reaction_begin','reaction_result','pending_summary_preview','pending_summary_reserve','pending_summary_begin','pending_summary_result','unknown'])assert.equal((await request(action,{},monitor)).status,403,action);
  assert.equal(calls.length,0);assert.equal(authCalls.length,0);
});
await check('monitor rejects multipart before parsing or storage access',async()=>{
  const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);
  const res=await handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{Authorization:'Bearer '+monitor,'Content-Type':'multipart/form-data; boundary=invalid'},body:'not a form'}));
  assert.equal(res.status,403);assert.equal(calls.length,0);
});
await check('monitor supports exact raw dedicated token while explicit misconfigured monitor intent has no fallback',async()=>{
  const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);
  const raw=await handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{Authorization:monitor,'Content-Type':'application/json'},body:JSON.stringify({action:'intake_status',payload:{}})}));assert.equal(raw.status,200);assert.equal((await raw.json()).authorization_scope,'intake_monitor');
  calls.length=0;env.set('EXAM_INGESTION_API_KEY',monitor);let res=await monitorRequest('intake_status',{},monitor);assert.equal(res.status,401);assert.equal((await res.json()).error,'Autenticação do monitor inválida');assert.equal(calls.length,0);
  env.set('EXAM_INTAKE_MONITOR_API_KEY','invalid');res=await monitorRequest('intake_status',{},monitor);assert.equal(res.status,401);assert.equal((await res.json()).error,'Autenticação do monitor inválida');assert.equal(calls.length,0);
});
await check('monitor alert reservation strips source/document identifiers and unrelated metadata',async()=>{
  const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);intakeClaim={claimed:true,alert:{id:taskId,lease_token:token,destination_key:'whatsapp_primary',worker:'other-private-data'},incident:{stage:'health',code:'collector_heartbeat_stale',document_id:documentId,receipt_id:sourceId,incident_key:'private-key'}};
  const res=await request('intake_alert_reserve',{worker:'gas-monitor'},monitor);assert.equal(res.status,200);assert.deepEqual(await res.json(),{claimed:true,alert:{id:taskId,lease_token:token,destination_key:'whatsapp_primary'},incident:{stage:'health',code:'collector_heartbeat_stale'}});
});
await check('published reaction routes retain worker RPC arguments after intake integration',async()=>{
  const requests=[['reaction_preview',{},'preview_exam_contact_reactions',{}],['reaction_reserve_tasks',{worker:'reaction-worker',limit:2},'reserve_exam_contact_reactions',{p_worker:'reaction-worker',p_limit:2}],['reaction_begin',{reaction_id:taskId,lease_token:token,destination_key:'whatsapp_primary',external_message_id:'42',emoji:'👀',actor_id:7},'begin_exam_contact_reaction',{p_reaction_id:taskId,p_lease_token:token,p_destination_key:'whatsapp_primary',p_external_message_id:'42',p_emoji:'👀',p_actor_id:7}],['reaction_result',{reaction_id:taskId,lease_token:token,outcome:{status:'uncertain'}},'record_exam_contact_reaction_result',{p_reaction_id:taskId,p_lease_token:token,p_outcome:{status:'uncertain'}}]];
  for(const [action,payload,name,args] of requests){assert.equal((await request(action,payload)).status,200);assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))),{op:'rpc',name,args});}
  calls.length=0;assert.equal((await request('reaction_begin',{reaction_id:taskId,lease_token:token,actor_id:'7'})).status,400);assert.equal(calls.length,0);
});
await check('reaction reconciliation has a separate worker-only token and cannot dispatch',async()=>{
  reset();
  const proof={status:'confirmed',own_reaction_verified:true,evidence_complete:true,provider_contract:'pamvet_check_v1'};
  const cases=[
    ['reaction_reserve_reconciliations',{worker:'reconcile-worker',limit:3},'reserve_exam_contact_reconciliations',{p_worker:'reconcile-worker',p_limit:3}],
    ['reaction_reconcile_result',{reaction_id:taskId,reconcile_token:token,outcome:proof},'record_exam_contact_reconciliation_result',{p_reaction_id:taskId,p_reconcile_token:token,p_outcome:proof}],
  ];
  for(const [action,payload,name,args] of cases){
    calls.length=0;
    assert.equal((await request(action,payload)).status,200);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))),{op:'rpc',name,args});
    assert.equal(calls.some(c=>c.name==='begin_exam_contact_reaction'),false);
    calls.length=0;
    assert.equal((await request(action,payload,'fixture-user-token')).status,403);
    assert.equal(calls.some(c=>c.op==='rpc'),false);
    const monitor='e'.repeat(64);env.set('EXAM_INTAKE_MONITOR_API_KEY',monitor);
    assert.equal((await monitorRequest(action,payload,monitor)).status,403);
    assert.equal(calls.some(c=>c.op==='rpc'),false);
  }
  calls.length=0;
  // A dispatch lease cannot substitute for the independent reconciliation claim.
  assert.equal((await request('reaction_reconcile_result',{reaction_id:taskId,lease_token:token,outcome:{status:'confirmed'}})).status,400);
  assert.equal(calls.some(c=>c.op==='rpc'),false);
});
await check('existing n8n reserve_source and stage_file preserve a v2 wrapper ACK and snapshot result end to end',async()=>{
  const origin={source:{channel:'email',account_id:'gmail:offline@example.invalid',message_id:'1111222233334444',attachment_id:'hopelab-link:'+hash,metadata:{provider:'hopelab_link',hopelab_notice_protocol:'gmail_notice_link_v2',gmail_message_id:'1111222233334444',link_sha256:hash}}};
  const reserve=await request('reserve_source',{source:origin.source});assert.equal(reserve.status,200);const ack=await reserve.json();assert.doesNotThrow(()=>verifyHopelabNoticeV2Reservation(origin,ack));
  assert.equal(calls.at(-1).name,'reserve_exam_intake_source');assert.deepEqual(calls.at(-1).args.p_source,origin.source);
  const staged=await request('stage_file',{document_id:ack.document_id,file:{sha256:hash,size_bytes:fixtureBytes.length,drive_file_id:'offline-drive',staging_bucket:'forbidden',staging_path:'forbidden'},worker:'n8n-intake'});assert.equal(staged.status,200);const result=await staged.json();assert.equal(result.notice_snapshots_recorded,1);assert.equal(result.group_hold,true);
  assert.equal(calls.at(-1).name,'stage_exam_intake_file');assert.equal(calls.at(-1).args.p_worker,'n8n-intake');assert.equal(calls.at(-1).args.p_file.staging_bucket,undefined);assert.equal(calls.at(-1).args.p_file.staging_path,undefined);
  assert.equal(calls.some(c=>['reserve_exam_document_source','stage_exam_document_file'].includes(c.name)),false);
});
await check('legacy n8n actions use transparent wrappers without fabricating a v2 ACK or snapshot',async()=>{
  const source={channel:'email',account_id:'offline@example.invalid',message_id:'legacy-fixture',attachment_id:'pdf'};
  let res=await request('reserve_source',{source});assert.equal(res.status,200);assert.deepEqual(await res.json(),{document_id:sourceId});
  res=await request('stage_file',{document_id:sourceId,file:{sha256:hash,size_bytes:fixtureBytes.length}});assert.equal(res.status,200);const stage=await res.json();assert.equal(stage.claimed,true);assert.equal(stage.notice_snapshots_recorded,undefined);assert.equal(stage.group_hold,undefined);
  assert.deepEqual(calls.filter(c=>c.op==='rpc').map(c=>c.name),['reserve_exam_intake_source','stage_exam_intake_file']);
});
await check('source lookup is worker-only and forwards bounded identities to its read-only RPC without writes',async()=>{
  const identities=[{account_id:'gmail:fixture@example.invalid',message_id:'1111222233334444',attachment_id:'gmail-part:0',partition_key:'mailbox'}];
  const res=await request('intake_lookup_source',{collector_id:'gmail-audit',identities,document_id:'ignored',status:'saved'});assert.equal(res.status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'lookup_exam_intake_sources',args:{p_collector_id:'gmail-audit',p_identities:identities}}]);
  assert.equal(recorded.length,0);assert.equal(objects.size,0);
});
await check('malformed, empty, extra-field or oversized lookups fail before any RPC',async()=>{
  const identity={account_id:'gmail:fixture@example.invalid',message_id:'1111222233334444',attachment_id:'pdf'};
  for(const payload of [{},{collector_id:'gmail-audit',identities:[]},{collector_id:'gmail-audit',identities:Array(101).fill(identity)},{collector_id:'gmail-audit',identities:[{...identity,source_id:sourceId}]},{collector_id:'gmail-audit',identities:[{...identity,account_id:''}]},{collector_id:'gmail-audit',identities:[{...identity,message_id:7}]}])assert.equal((await request('intake_lookup_source',payload)).status,400);
  assert.equal(calls.length,0);
});
await check('pending receipt pagination and resolution forward only validated worker arguments',async()=>{
  const page={collector_id:'gmail_audit_v2',after_receipt_id:sourceId,limit:50};
  assert.equal((await request('intake_list_pending_sources',page)).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))),{op:'rpc',name:'list_exam_intake_pending_sources',args:{p_collector_id:page.collector_id,p_after_receipt_id:sourceId,p_limit:50}});
  const resolution={receipt_id:sourceId,source_id:taskId,document_id:documentId};
  assert.equal((await request('intake_resolve_receipt_saved',resolution)).status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))),{op:'rpc',name:'resolve_exam_intake_receipt_saved',args:{p_receipt_id:sourceId,p_source_id:taskId,p_document_id:documentId}});
  assert.equal(recorded.length,0);assert.equal(objects.size,0);
});
await check('invalid receipt page and resolution fail before RPC',async()=>{
  for(const bad of [{},{collector_id:''},{collector_id:'gmail_audit_v2',limit:0},{collector_id:'gmail_audit_v2',limit:101},{collector_id:'gmail_audit_v2',limit:'50'},{collector_id:'gmail_audit_v2',after_receipt_id:'bad'},{collector_id:'gmail_audit_v2',other:true}]) assert.equal((await request('intake_list_pending_sources',bad)).status,400);
  for(const bad of [{},{receipt_id:sourceId,source_id:'bad',document_id:documentId},{receipt_id:sourceId,source_id:taskId,document_id:documentId,other:true}]) assert.equal((await request('intake_resolve_receipt_saved',bad)).status,400);
  assert.equal(calls.length,0);
});
await check('bad monitor configuration never interrupts a valid ingestion worker or member original-file read',async()=>{
  for(const bad of ['short-invalid-secret','fixture-worker-secret']){
    env.set('EXAM_INTAKE_MONITOR_API_KEY',bad);assert.equal((await request('reserve_source',{})).status,200);
    objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,200);
    const rpcCount=calls.filter(c=>c.op==='rpc').length,authCount=authCalls.length;
    const refused=await monitorRequest('intake_status',{},bad);assert.equal(refused.status,401);assert.equal(calls.filter(c=>c.op==='rpc').length,rpcCount);assert.equal(authCalls.length,authCount);
    const ordinary=await request('intake_status');assert.equal(ordinary.status,200);assert.equal((await ordinary.json()).authorization_scope,undefined);
  }
});
await check('equal valid 64-character secrets keep worker/JWT live but monitor intent cannot get ACK or reach RPC',async()=>{
  const shared='a'.repeat(64);env.set('EXAM_INGESTION_API_KEY',shared);env.set('EXAM_INTAKE_MONITOR_API_KEY',shared);
  assert.equal((await request('reserve_source',{},shared)).status,200);objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,200);
  const before=calls.length;for(const action of ['intake_status','intake_health','intake_alert_reserve'])assert.equal((await monitorRequest(action,{},shared)).status,401);assert.equal(calls.length,before);
  const ordinary=await request('intake_status',{},shared);assert.equal(ordinary.status,200);assert.equal((await ordinary.json()).authorization_scope,undefined);
});
await check('audit resume forwards the complete fence and idempotency nonce through the actual worker handler',async()=>{
  const payload={collector_id:'gmail_audit_v2',scope_key:hash,request_id:sourceId,sweep_id:documentId,run_token:token,resume_request_id:taskId,ttl_seconds:3600};
  const res=await request('intake_resume',payload);assert.equal(res.status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{op:'rpc',name:'resume_exam_intake_sweep',args:{p_collector_id:payload.collector_id,p_scope_key:hash,p_request_id:sourceId,p_sweep_id:documentId,p_run_token:token,p_resume_request_id:taskId,p_ttl_seconds:3600}}]);
  assert.equal(recorded.length,0);assert.equal(objects.size,0);
});
await check('audit resume refuses malformed identity, missing fence, and coercible TTL before any RPC',async()=>{
  const payload={collector_id:'gmail_audit_v2',scope_key:hash,request_id:sourceId,sweep_id:documentId,run_token:token,resume_request_id:taskId};
  for(const bad of [{...payload,collector_id:''},{...payload,scope_key:'bad'},{...payload,request_id:'bad'},{...payload,sweep_id:null},{...payload,run_token:undefined},{...payload,resume_request_id:undefined},{...payload,ttl_seconds:59},{...payload,ttl_seconds:3601},{...payload,ttl_seconds:900.5},{...payload,ttl_seconds:'900'},{...payload,mode:'operational'}])assert.equal((await request('intake_resume',bad)).status,400);
  assert.equal(calls.length,0);
});
await check('deletion requires a real member, exact confirmation and version; storage succeeds before finish',async()=>{
  const payload={document_id:documentId,expected_version:1,confirmation:'DELETAR'};
  assert.equal((await request('delete',payload)).status,403);
  assert.equal((await request('delete',{...payload,confirmation:'deletar'},'fixture-user-token')).status,400);
  assert.equal((await request('delete',{...payload,expected_version:0},'fixture-user-token')).status,400);
  assert.equal((await request('delete',payload,'fixture-outsider-token')).status,403);
  assert.equal(calls.length,0);
  objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  const response=await request('delete',payload,'fixture-user-token');assert.equal(response.status,200);assert.deepEqual(await response.json(),{state:'deleted'});
  assert.deepEqual(calls.map(x=>x.op==='rpc'?x.name:x.op),['begin_exam_document_deletion','remove','finish_exam_document_deletion']);
  assert.equal(objects.size,0);
});
await check('storage failure leaves deletion resumable and never reports success',async()=>{
  deleteStorageFails=true;
  const payload={document_id:documentId,expected_version:1,confirmation:'DELETAR'};
  assert.equal((await request('delete',payload,'fixture-user-token')).status,503);
  assert.equal(calls.some(x=>x.name==='finish_exam_document_deletion'),false);
  deleteStorageFails=false;assert.equal((await request('delete',payload,'fixture-user-token')).status,200);
});
await check('deletion status is member-only and never invokes deletion or storage',async()=>{
 const payload={document_id:documentId};
 assert.equal((await request('delete_status',payload)).status,403);
 assert.equal((await request('delete_status',payload,'fixture-outsider-token')).status,403);
 for(const state of ['deleting','deleted',null]){
  docs[0].deletion_state=state;const res=await request('delete_status',payload,'fixture-user-token');assert.equal(res.status,200);assert.deepEqual(await res.json(),{state:state||'active'});
 }
 assert.equal((await request('delete_status',{document_id:'invalid'},'fixture-user-token')).status,400);
 assert.equal(calls.length,0);assert.equal(recorded.length,0);
});
console.log(`PASS: ${count} Edge handler scenarios with isolated adapters; live Supabase/Drive/WhatsApp still require homologation.`);

await check('controlled original-read failures record a safe diagnostic without native credentials',async()=>{
  driveOriginal();env.set('GOOGLE_DRIVE_ACCESS_TOKEN','fixture-oauth');driveFetchEnabled=false;
  assert.equal((await request('file',{document_id:documentId},'fixture-user-token')).status,503);
  assert.equal(readWarnings.length,1);assert.equal(readWarnings[0][0],'EXAM_ORIGINAL_READ_FAILURE');
  assert.match(readWarnings[0][1],/Leitura OAuth indisponível/);assert.doesNotMatch(JSON.stringify(readWarnings),/fixture-oauth|https:|Authorization/);
});

await check('Nexus accepts named NoSuchKey as an absent target and verifies the uploaded PDF',async()=>{
  missingObjectCode='NoSuchKey';objects.set(`exam_documents_staging:${documentId}/original.pdf`,fixtureBytes);
  const res=await request('attach_nexus',{delivery_id:taskId,lease_token:token});assert.equal(res.status,200);
  assert.ok(objects.has(`exam_documents_private:${petId}/${documentId}/original.pdf`));
});

await check('manual upload with target_document_id attaches PDF to existing origin and preserves wakeup intent',async()=>{
  const form=new FormData();
  form.set('action','upload');
  form.set('payload',JSON.stringify({target_document_id:documentId}));
  form.set('file',new File([fixtureBytes],'hopelab-fifi.pdf',{type:'application/pdf'}));
  const res=await handler(new Request('https://fixture.invalid/exam-document-service',{method:'POST',headers:{Authorization:'Bearer fixture-user-token'},body:form}));
  assert.equal(res.status,201);
  const body=await res.json();
  assert.equal(body.document_id,documentId);
  assert.equal(body.attached_to_document_id,documentId);
  assert.equal(body.drive_pending,true);
  const attachCall=calls.find(c=>c.name==='attach_exam_manual_upload');
  assert.ok(attachCall);
  assert.equal(attachCall.args.p_document_id,documentId);
  assert.equal(attachCall.args.p_actor,userId);
  assert.equal(attachCall.args.p_file.sha256,hash);
  assert.equal(attachCall.args.p_file.size_bytes,fixtureBytes.byteLength);
  assert.equal(attachCall.args.p_file.original_name,'hopelab-fifi.pdf');
  assert.equal(calls.some(c=>c.name==='get_exam_pipeline_wakeup_configuration'),true);
  const ev=recorded.find(x=>x.value.event_type==='manual_uploaded');
  assert.equal(ev.value.details.attached_to_document_id,documentId);
});

await check('source_error preserves only strictly valid HopeLab download URLs without breaking error recording',async()=>{
  const validUrl='https://hopelab.exames.vet.br/laudos/download/37/1234/'+'a'.repeat(32)+'/'+'b'.repeat(32);
  const resValid=await request('source_error',{document_id:documentId,error:'Gmail/Drive [hopelab_portal_returned_html]',hopelab_download_url:validUrl});
  assert.equal(resValid.status,200);
  const saveCall=calls.find(c=>c.name==='save_exam_hopelab_download_link');
  assert.ok(saveCall);
  assert.equal(saveCall.args.p_document_id,documentId);
  assert.equal(saveCall.args.p_download_url,validUrl);

  calls.length=0;
  const resInvalid=await request('source_error',{document_id:documentId,error:'Gmail/Drive [hopelab_portal_returned_html]',hopelab_download_url:'https://evil.invalid/steal'});
  assert.equal(resInvalid.status,200);
  assert.equal(calls.some(c=>c.name==='save_exam_hopelab_download_link'),false);
});
