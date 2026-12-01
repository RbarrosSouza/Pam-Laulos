import test from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';import vm from 'node:vm';
import {buildWorkflows} from '../operacional-build.mjs';
import {buildGmailDriveRecoveryCandidate,patchPublishedGmailHopeLabReceipts} from './gmail-drive-recovery-build.mjs';
import {canRecoverReservedDrive,inspectReservedDrive,decodeReservedDriveOriginal,classifyGmailDriveFailure} from './gmail-drive-recovery-runtime.mjs';
const bytes=Buffer.from('%PDF-1.4\nFICTITIOUS ORIGINAL A\n%%EOF'),regenerated=Buffer.from('%PDF-1.4\nFICTITIOUS REGENERATION B\n%%EOF');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const docId='11111111-1111-4111-a111-111111111111';
const origin=(id=docId)=>({documentId:id,skip:false,message:{id:'abcdef01'},attachment:{gmailAttachmentId:'fixture',size:bytes.length},source:{message_id:'abcdef01',metadata:{provider:'gmail'},original_name:'fixture.pdf',attachment_id:'part-'+id},reservation:{document_id:id,document:{id,file_status:'failed',drive_file_id:'drive-'+id,drive_folder_id:'folder',sha256:hash(bytes),size_bytes:bytes.length}}});
const metadata=o=>({statusCode:200,body:{id:o.reservation.document.drive_file_id,mimeType:'application/pdf',trashed:false,ownedByMe:true,shared:false,parents:['folder'],size:String(bytes.length),appProperties:{exam_document_id:o.documentId,sha256:hash(bytes)}}});
const evalNode=async(w,name,json,o,pdf=bytes)=>{
 const n=w.nodes.find(n=>n.name===name);return new vm.Script('(async function(){'+n.parameters.jsCode+'}).call(this)').runInNewContext({Buffer,require:()=>crypto,$json:json,$input:{first:()=>({json,binary:{data:{fixture:true}}})},$:name=>({first:()=>({json:{maxBytes:20971520,driveFolderId:'fixture-folder'}}),item:{json:o}}),helpers:{getBinaryDataBuffer:async()=>pdf,prepareBinaryData:async(b,name,mime)=>({data:Buffer.from(b),fileName:name,mimeType:mime})}});
};

test('lost Drive confirmation reconciles original A before mutable Hopelab can return B',async()=>{
 const o=origin();assert(canRecoverReservedDrive(o));assert.notEqual(hash(bytes),hash(regenerated));
 // The old provider-first path observes B, which cannot replace A's reserved hash.
 assert.notEqual(hash(regenerated),o.reservation.document.sha256);
 const inspected=inspectReservedDrive(metadata(o),o);assert.equal(inspected.restoreReservedOriginal,true);
 const {intake:baseline}=await buildWorkflows(),{workflow}=buildGmailDriveRecoveryCandidate(baseline);
 assert.equal(workflow.connections['Precisa baixar'].main[0][0].node,'Original reservado recuperável');
 assert.equal(workflow.connections['Original reservado contém bytes'].main[0][0].node,'Drive - recuperar bytes reservados');
 const validated=await evalNode(workflow,'Validar bytes e SHA-256',{restoreReservedOriginal:true},o);
 assert.equal(validated[0].json.sha256,hash(bytes));assert.equal(validated[0].json.recoveredReservedOriginal,true);
 assert.equal(validated[0].json.documentId,o.documentId);assert.equal(validated[0].json.folderId,'folder');
 assert.equal(workflow.connections['Marcar original reservado recuperado'].main[0][0].node,'Validar bytes e SHA-256');
});

test('zero-byte and missing objects return to provider without changing reserved identity; conflicts never overwrite',()=>{
 const o=origin();for(const response of [{statusCode:404},{...metadata(o),body:{...metadata(o).body,size:'0'}}])assert.equal(inspectReservedDrive(response,o).restoreReservedOriginal,false);
 for(const mutate of [f=>{f.parents=['wrong'];},f=>{f.appProperties.sha256='f'.repeat(64);},f=>{f.size=1;},f=>{f.trashed=true;},f=>{f.shared=true;}]){const r=metadata(o);mutate(r.body);assert.throws(()=>inspectReservedDrive(r,o),/conflict/);}
 assert.throws(()=>inspectReservedDrive({statusCode:503},o),/lookup_failed/);
 assert.throws(()=>decodeReservedDriveOriginal.call({},regenerated,o,{maxBytes:20971520}),/conflict/);
});

test('recovery refuses another origin even in the same multi-attachment execution',async()=>{
 const {intake:baseline}=await buildWorkflows(),{workflow}=buildGmailDriveRecoveryCandidate(baseline);
 const a=origin(),b=origin('22222222-2222-4222-a222-222222222222');
 assert.throws(()=>inspectReservedDrive(metadata(a),b),/binding_conflict/);
 for(const o of [a,b]){const r=await evalNode(workflow,'Validar bytes e SHA-256',{restoreReservedOriginal:true},o);assert.equal(r[0].json.documentId,o.documentId);assert.equal(r[0].json.reservation.document.drive_file_id,o.reservation.document.drive_file_id);}
});

test('patch preserves configuration, credential references, IDs and settings and fails closed on drift',async()=>{
 const {intake:baseline}=await buildWorkflows();baseline.settings={saveDataSuccessExecution:'none',custom:'preserve'};baseline.nodes.find(n=>n.name==='Configuração').parameters.jsCode+='\n// existing private operator configuration';
 const {workflow,manifest}=buildGmailDriveRecoveryCandidate(baseline);
 assert.deepEqual(workflow.settings,baseline.settings);
 for(const n of baseline.nodes){const after=workflow.nodes.find(a=>a.name===n.name);assert.equal(after.id,n.id);assert.deepEqual(after.credentials,n.credentials);}
 assert.deepEqual(workflow.nodes.find(n=>n.name==='Configuração'),baseline.nodes.find(n=>n.name==='Configuração'));
 assert(manifest.changedNodes.includes('Validar bytes e SHA-256'));assert.throws(()=>buildGmailDriveRecoveryCandidate(workflow),/already_applied/);
 const drift=structuredClone(baseline);drift.nodes.find(n=>n.name==='Decidir recebimento').parameters.jsCode='return [];';assert.throws(()=>buildGmailDriveRecoveryCandidate(drift),/contract_drift/);
});

test('failure routes produce only bounded stage codes and never provider secrets',async()=>{
 const {intake:baseline}=await buildWorkflows(),{workflow}=buildGmailDriveRecoveryCandidate(baseline),o=origin();
 for(const [nodeName,expected] of [['Drive - gravar bytes no ID fixo','drive_upload_failed'],['Gmail - baixar PDF reservado','gmail_download_failed'],['Drive - recuperar bytes reservados','drive_readback_failed']]){
  const marker=workflow.connections[nodeName].main[1][0].node;
  const marked=await evalNode(workflow,marker,{error:{message:'secret signed-url token'}},o);
  const found=await evalNode(workflow,'Identificar falha exata de origem',marked[0].json,o);
  assert.equal(found[0].json.originFailureCode,expected);assert(!JSON.stringify(found).includes('secret'));
 }
 assert.equal(classifyGmailDriveFailure({error:'gmail_pdf_signature_missing [line 3]'},'original_validation_failed'),'invalid_pdf_signature');
 assert.equal(classifyGmailDriveFailure({error:'prefix gmail_pdf_signature_missing'},'gmail_download_failed'),'gmail_download_failed');
});

test('backoff is pending without source_failed or provider work, not a fake saved receipt',async()=>{
 const {intake:baseline}=await buildWorkflows(),{workflow}=buildGmailDriveRecoveryCandidate(baseline);
 const o=origin(),response={...o.reservation,intake_retry:{deferred:true,next_attempt_at:'2026-11-05T00:00:00Z'}};
 const decision=await evalNode(workflow,'Decidir recebimento',response,{...o,reservation:undefined});assert.equal(decision[0].json.skip,true);assert.equal(decision[0].json.pending,true);
 const receiptNode=workflow.nodes.find(n=>n.name==='Próximo anexo');const code=receiptNode.parameters.jsCode;
 const receipt=await new vm.Script('(async()=>{'+code+'})()').runInNewContext({$input:{all:()=>decision},$:()=>({item:{json:o}})});
 assert.equal(receipt[0].json.disposition,'pending');assert.equal(receipt[0].json.reason,'primary_deferred');
});

test('HTML and wrong MIME remain pending through the current HopeLab child and its retry cooldown',async()=>{
 const {intake}=await buildWorkflows();
 intake.nodes=intake.nodes.filter(node=>!node.type.endsWith('.scheduleTrigger')&&!node.type.endsWith('.manualTrigger'));
 intake.nodes.push({id:'fixture-trigger',name:'Receber mensagem prospectiva',type:'n8n-nodes-base.executeWorkflowTrigger',position:[0,0],parameters:{}},
   {id:'fixture-preserve',name:'Preservar falha exata para recibo',type:'n8n-nodes-base.code',position:[0,0],parameters:{jsCode:'return [];'}});
 const {workflow}=buildGmailDriveRecoveryCandidate(intake);
 // Simulate the deployed pre-change receipt layout without changing its identity.
 const published=structuredClone(workflow),next=published.nodes.find(node=>node.name==='Próximo anexo');
 next.parameters.jsCode=next.parameters.jsCode.replace(/  if \(disposition === 'pending' && !origin\.missing && source\.metadata\?\.provider === 'hopelab_link'\) \{[\s\S]*?^  \}\n/m,'');
 const patched=patchPublishedGmailHopeLabReceipts(published);
 assert.deepEqual(patched.connections,published.connections);
 assert.deepEqual(patched.settings,published.settings);
 const unchanged=published.nodes.filter(node=>!['Validar bytes e SHA-256','Identificar falha exata de origem','Registrar falha de origem','Próximo anexo'].includes(node.name));
 for (const node of unchanged) assert.deepEqual(patched.nodes.find(item=>item.id===node.id),node);
 const url='https://hopelab.exames.vet.br/laudos/download/123/456/'+'a'.repeat(32)+'/'+'b'.repeat(32);
 const digest=hash(url),id='hopelab-link:'+digest;
 const hop={...origin(),attachment:{downloadUrl:url},messageAttachmentCount:1,source:{message_id:'abcdef01',attachment_id:id,original_name:'Laudo HopeLab.pdf',metadata:{provider:'hopelab_link',link_sha256:digest}}};
 const readReceipt=(json,exactOrigin=hop)=>new vm.Script('(async()=>{'+patched.nodes.find(node=>node.name==='Próximo anexo').parameters.jsCode+'})()')
   .runInNewContext({$input:{all:()=>[{json}]},$:()=>({item:{json:exactOrigin}})});
 for(const [mime,error,expected] of [['text/html; charset=utf-8','hopelab_portal_returned_html','hopelab_portal_returned_html'],['application/zip','hopelab_pdf_mime_unproven','hopelab_pdf_invalid_response']]) {
   await assert.rejects(evalNode(patched,'Validar bytes e SHA-256',{statusCode:200,headers:{'content-type':mime}},hop,Buffer.from('<html>private provider body</html>')),new RegExp(error));
   const result=await evalNode(patched,'Identificar falha exata de origem',{error:{message:error+' [line 12]'},originFailureStage:'original_validation_failed'},hop);
   assert.equal(result[0].json.originFailureCode,expected);
   assert(!JSON.stringify(result).includes('private'));
   const expression=patched.nodes.find(node=>node.name==='Registrar falha de origem').parameters.jsonBody.slice(3,-2);
   assert.doesNotMatch(expression,/\}\}/,'n8n ends expression at the first closing brace pair');
   const request=new vm.Script(expression).runInNewContext({$json:result[0].json,$:()=>({item:{json:hop}})});
   assert.equal(request.action,'source_error');
   assert.equal(request.payload.document_id,docId);
   assert.equal(request.payload.error,'Gmail/Drive ['+expected+']');
   assert.equal(request.payload.hopelab_download_url,url);
   assert(!String(request.payload.error).includes(url));
   assert(!String(request.payload.review_reason).includes(url));
   assert(!JSON.stringify(request).includes('private'));
   const [receipt]=await readReceipt({pending:true,failureReason:expected});
   assert.equal(receipt.json.reason,expected);
   assert.equal(receipt.json.disposition,'pending');
   const [deferred]=await readReceipt({pending:true,reservation:{intake_retry:{deferred:true,reason_code:expected}}});
   assert.equal(deferred.json.reason,expected);
   const [generic]=await readReceipt({pending:true,failureReason:expected},origin());
   assert.notEqual(generic.json.reason,expected);
 }
 const [saved]=await evalNode(patched,'Validar bytes e SHA-256',{statusCode:200,headers:{'Content-Type':'application/pdf'}},hop,bytes);
 assert.equal(saved.json.sha256,hash(bytes));
});
