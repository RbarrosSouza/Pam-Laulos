import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const require=createRequire(import.meta.url);
function load(path,mocks={}) {
 const source=readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 const module={exports:{}}; new Function('require','module','exports',js)(name=>Object.hasOwn(mocks,name)?mocks[name]:name==='react'||name==='react/jsx-runtime'?require(name):(()=>{throw new Error(`Unmocked ${name}`)})(),module,module.exports);return module.exports;
}
const intake=load('src/components/intake/IntakeReceiptsView.tsx');
const view=load('src/components/intake/ExamFailuresView.tsx',{'./IntakeReceiptsView':intake});
const now=Date.parse('2026-10-28T15:00:00Z');
const row={document_id:'11111111-1111-4111-8111-111111111111',original_name:'sem nome.pdf',received_at:'2026-10-28T14:00:00Z',pet_name:'Paciente fictício',client_name:'Tutor fictício',exam_type:'Bioquímico',channel:'email',issue_kind:'group',status:'uncertain',reason:'group_delivery_uncertain'};
const channels=[{provider:'gmail',activity:'recent',last_checked:'2026-10-28T14:55:00Z'},{provider:'outlook',activity:'not_configured',last_checked:null},{provider:'chatwoot',activity:'stale',last_checked:'2026-10-28T13:00:00Z'}];
const fixture=(overrides={})=>({contract:'exam_intake_exam_failures_v1',as_of:new Date(now).toISOString(),attention_cutoff:'2026-10-28T12:00:00Z',coverage_status:'unproven',channels,total:1,has_more:false,next_cursor:null,rows:[row],unclassified_receipts_total:9876,unclassified_documents_total:0,...overrides});
const render=props=>renderToStaticMarkup(createElement(view.ExamFailuresView,{now,...props}));

test('shows identified exam, group uncertainty and a safe detail link, not unclassified receipt counts',()=>{
 const html=render({data:fixture()});assert.match(html,/Paciente fictício · Tutor fictício/);assert.match(html,/Bioquímico · E-mail/);assert.match(html,/Uma tentativa de envio ao grupo precisa de confirmação/);assert(!html.includes('Falha no envio'));assert(!html.includes('9876'));assert.match(html,/Não foi possível confirmar a conferência/);assert.match(html,/Gmail: atividade em/);assert.match(html,/Outlook: conferência não configurada/);assert.match(html,/WhatsApp: sem atualização recente; verificar coletor/);assert(!html.includes('/recebimentos/auditoria'));assert.match(html,/href="\/novos-exames\/11111111-1111-4111-8111-111111111111"/);
 const failed=render({data:fixture({rows:[{...row,issue_kind:'processing',status:'failed',reason:'processing_failed'}]})});assert.match(failed,/Falha ao processar/);
});
test('query failures and paused snapshots never report an empty current queue',()=>{
 for(const props of [{error:true},{error:true,data:fixture({total:0,rows:[]})},{loading:true,paused:true}]) {const html=render(props);assert.match(html,/Não foi possível consultar/);assert(!html.includes('Nenhum exame identificado'));}
 const old=render({data:fixture({as_of:'2026-10-28T14:00:00Z'})});assert.match(old,/Consulta antiga ou pausada/);
 const empty=render({data:fixture({total:0,rows:[],unclassified_receipts_total:0})});assert.match(empty,/Nenhum exame identificado/);assert.match(empty,/Não foi possível confirmar/);
 const unconfigured=render({data:fixture({attention_cutoff:null,coverage_status:'not_configured',total:0,rows:[]})});assert.match(unconfigured,/ainda não foi iniciada/);assert(!unconfigured.includes('Nenhum exame identificado'));
});
test('pagination retains a way back when the result set changes and never hides more rows',()=>{
 const html=render({data:fixture({total:21,has_more:true,next_cursor:{age_from:'2026-10-28T14:00:00Z',document_id:row.document_id}}),pageNumber:1,onNext:()=>{},onPrevious:()=>{}});assert.match(html,/Página 1 · 1 nesta consulta/);assert.match(html,/Próxima/);
 const last=render({data:fixture({total:0,rows:[]}),pageNumber:2,onNext:()=>{},onPrevious:()=>{}});assert.match(last,/Nenhum exame nesta página/);assert.match(last,/Anterior/);
 const compact=render({data:fixture({total:4}),compact:true});assert.match(compact,/Abrir lista de exames/);assert(!compact.includes('recebimentos/auditoria'));
});
test('RPC contract rejects malformed data and links',()=>{
 assert(view.isExamFailures(fixture()));assert(!view.isExamFailures(fixture({channels:[]})));assert(!view.isExamFailures(fixture({rows:[{...row,document_id:'javascript:alert(1)'}]})));assert(!view.isExamFailures(fixture({rows:[{...row,status:'sent'}]})));assert(!view.isExamFailures({...fixture(),contract:'unknown'}));assert(!view.isExamFailures(fixture({has_more:true,next_cursor:null})));assert(!view.isExamFailures(fixture({next_cursor:undefined})));assert(!view.isExamFailures(fixture({has_more:true,next_cursor:{age_from:'invalid',document_id:row.document_id}})));
});
test('proven coverage removes the warning and whatsapp sources are clearly identified',()=>{
 const html=render({data:fixture({coverage_status:'proven',rows:[{...row,channel:'whatsapp'}],unclassified_receipts_total:0,unclassified_documents_total:9999})});assert.match(html,/Bioquímico · WhatsApp/);assert(!html.includes('Não foi possível confirmar'));assert(!html.includes('9999'));
 assert.match(render({data:fixture({rows:[{...row,channel:'both'}]})}),/E-mail e WhatsApp/);
});
test('query is membership gated, keyed by user and page, and rejects malformed responses',async()=>{
 let options,auth={session:{user:{id:'u1'}},membership:{}},response={data:fixture(),error:null};const calls=[];
 const {useExamIntakeFailures}=load('src/hooks/useExamIntakeFailures.ts',{'@tanstack/react-query':{useQuery:o=>(options=o)},'@/lib/supabase':{supabase:{rpc:async(...args)=>(calls.push(args),response)}},'@/contexts/exam-auth':{useExamAuth:()=>auth},'@/components/intake/ExamFailuresView':view});
 useExamIntakeFailures({age_from:'2026-10-28T14:00:00Z',document_id:row.document_id});assert.deepEqual(options.queryKey,['exam-intake-exam-failures-v1','u1','2026-10-28T14:00:00Z',row.document_id,0]);assert.equal(options.enabled,true);assert.equal(options.refetchInterval,30000);await options.queryFn();assert.deepEqual(calls,[['get_exam_intake_exam_failures',{p_limit:20,p_offset:0,p_after_age_from:'2026-10-28T14:00:00Z',p_after_document_id:row.document_id}]]);
 response={data:{},error:null};await assert.rejects(options.queryFn,/incompleta/);response={data:null,error:new Error('unavailable')};await assert.rejects(options.queryFn,/unavailable/);auth={session:null,membership:null};useExamIntakeFailures();assert.equal(options.enabled,false);
});

test('unreadable file is shown honestly with a safe link and no invented name',()=>{
 const html=render({data:fixture({rows:[{...row,pet_name:null,client_name:null,exam_type:null,original_name:null,issue_kind:'processing',status:'failed',reason:'unreadable_file'}]})});
 assert.match(html,/Arquivo sem nome/);assert.match(html,/Não foi possível ler o exame ou arquivo/);assert.match(html,/Abrir registro/);assert.match(html,/href="\/novos-exames\/11111111-1111-4111-8111-111111111111"/);
});

test('review of an unconfirmed file does not imply a group delivery',()=>{
 const html=render({data:fixture({rows:[{...row,exam_type:null,issue_kind:'processing',status:'overdue',reason:'review_file'}]})});assert.match(html,/Conferir conteúdo do arquivo/);assert.match(html,/Abrir registro/);assert(!html.includes('Envio ao grupo atrasado'));
});
test('pending source with no document displays one real attachment without pretending it has a document',()=>{
 const pending={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,position:4,sender:'lab@example.invalid',original_name:null,pet_name:null,client_name:null,exam_type:null,issue_kind:'processing',status:'failed',reason:'source_reservation_unproven'};
 const f=fixture({rows:[pending]});assert(view.isExamFailures(f));const html=render({data:f});assert.match(html,/Arquivo sem nome · anexo 4/);assert.match(html,/lab@example.invalid/);assert.match(html,/Não foi possível registrar a origem do arquivo/);assert(!html.includes('/novos-exames/'));assert(!view.isExamFailures(fixture({rows:[{...pending,position:0}]})));assert(!view.isExamFailures(fixture({rows:[{...pending,row_id:'javascript:alert(1)'}]})));
});

test('a real attachment without metadata shows an honest fallback',()=>{
 const item={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,position:null,sender:null,original_name:null,pet_name:null,client_name:null,exam_type:null,issue_kind:'processing',status:'overdue',reason:'source_reservation_unproven'};
 assert(view.isExamFailures(fixture({rows:[item]})));const html=render({data:fixture({rows:[item]})});assert.match(html,/Arquivo sem nome/);assert(!html.includes('anexo null'));
});

test('Outlook receipt reasons are presented clearly',()=>{
 const pending={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,position:1,sender:null,original_name:null,pet_name:null,client_name:null,exam_type:null,issue_kind:'processing',status:'overdue'};
 for(const [code,label] of Object.entries({outlook_child_unconfirmed:'Processamento precisa de confirmação',outlook_attachment_or_reservation_failed:'Não foi possível obter ou registrar o arquivo',outlook_non_pdf_review:'Formato do arquivo precisa de conferência',outlook_attachment_metadata_invalid:'Dados do anexo precisam de conferência',outlook_attachment_format_review:'Formato do arquivo precisa de conferência'})){const html=render({data:fixture({rows:[{...pending,reason:code}]})});assert(html.includes(label));}
});

test('missing PDF signature is described without inferring corruption',()=>{
 const pending={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,position:4,sender:null,original_name:null,pet_name:null,client_name:null,exam_type:null,issue_kind:'processing',status:'failed',reason:'invalid_pdf_signature'};
 const html=render({data:fixture({rows:[pending]})});assert.match(html,/Arquivo sem assinatura PDF válida/);assert(!html.includes('corrompido'));
});

test('result notices identify the next step without inventing a PDF or a document link',()=>{
 const notice={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,
  position:null,sender:null,original_name:null,pet_name:null,client_name:null,exam_type:null,
  channel:'whatsapp',issue_kind:'processing',status:'overdue',reason:'clinical_result_link_requires_review'};
 const data=fixture({rows:[notice]});
 assert(view.isExamFailures(data));
 const html=render({data});
 assert.match(html,/Resultado por link/);
 assert.match(html,/Aviso recebido · WhatsApp/);
 assert.match(html,/Original pendente/);
 assert.match(html,/Confira o resultado no portal do laboratório e obtenha o PDF original/);
 assert(!html.includes('Arquivo recebido'));
 assert(!html.includes('/novos-exames/'));
});

test('unconfirmed HopeLab original points to the existing record without claiming the file is unreadable',()=>{
 const pending={...row,original_name:'Laudo HopeLab.pdf',pet_name:null,client_name:null,exam_type:null,
  issue_kind:'processing',status:'overdue',reason:'hopelab_original_pending'};
 const html=render({data:fixture({rows:[pending]})});
 assert.match(html,/Aviso recebido · E-mail/);
 assert.match(html,/a preservação do PDF original ainda não foi confirmada/);
 assert.match(html,/Abrir registro/);
 assert(!html.includes('Não foi possível ler'));
});

test('a HopeLab portal response shows the actual problem without describing a received file',()=>{
 const response={...row,row_kind:'receipt',row_id:'22222222-2222-4222-8222-222222222222',document_id:null,
  position:null,sender:null,original_name:null,pet_name:null,client_name:null,exam_type:null,
  issue_kind:'processing',status:'failed',reason:'hopelab_portal_returned_html'};
 const html=render({data:fixture({rows:[response]})});
 assert.match(html,/Resultado da HopeLab/);
 assert.match(html,/O link da HopeLab abriu uma página do portal/);
 assert(!html.includes('Arquivo recebido'));
});

test('HopeLab pending row shows subject detail, portal link and assisted PDF dropzone in full mode only',()=>{
 const pending={...row,original_name:'Laudo Hopelab.pdf',pet_name:null,client_name:null,exam_type:null,
  issue_kind:'processing',status:'failed',reason:'hopelab_portal_returned_html',
  notice_subject:'Exame finalizado - FIFI (Eduarda)'};
 const data=fixture({rows:[pending]});
 assert(view.isExamFailures(data));
 const fullHtml=render({data,onUploadPdf:()=>{}});
 assert.match(fullHtml,/Laudo HopeLab pendente — FIFI \(Eduarda\)/);
 assert.match(fullHtml,/href="https:\/\/hopelab\.exames\.vet\.br\/"/);
 assert.match(fullHtml,/target="_blank"/);
 assert.match(fullHtml,/Abrir portal HopeLab/);
 assert.match(fullHtml,/Arraste o PDF aqui ou selecionar arquivo/);
 assert.match(fullHtml,/type="file"/);

 const compactHtml=render({data,compact:true,onUploadPdf:()=>{}});
 assert(!compactHtml.includes('Abrir portal HopeLab'));
 assert(!compactHtml.includes('type="file"'));
});

test('HopeLab direct download link renders primary exam button when strictly valid and rejects untrusted URLs',()=>{
 const validUrl='https://hopelab.exames.vet.br/laudos/download/37/1234/'+'a'.repeat(32)+'/'+'b'.repeat(32);
 const pending={...row,original_name:'Laudo Hopelab.pdf',pet_name:null,client_name:null,exam_type:null,
  issue_kind:'processing',status:'failed',reason:'hopelab_portal_returned_html',
  notice_subject:'Exame finalizado - FIFI (Eduarda)',hopelab_download_url:validUrl};
 const data=fixture({rows:[pending]});
 assert(view.isExamFailures(data));
 const html=render({data,onUploadPdf:()=>{}});
 assert.match(html,new RegExp(`href="${validUrl}"`));
 assert.match(html,/Abrir exame \(HopeLab\)/);
 assert.match(html,/Portal HopeLab/);

 assert(!view.isExamFailures(fixture({rows:[{...pending,hopelab_download_url:'javascript:alert(1)'}]})));
 assert(!view.isExamFailures(fixture({rows:[{...pending,hopelab_download_url:'https://evil.invalid/laudos/download/1/2/'+'a'.repeat(32)+'/'+'b'.repeat(32)}]})));
});
