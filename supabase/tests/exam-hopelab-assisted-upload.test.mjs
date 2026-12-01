import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { collectionFixtureDB } from './collection-db.fixture.mjs';

let db, role, rpc, run;
const member = '20000000-0000-4000-8000-000000000001';
const outsider = '20000000-0000-4000-8000-000000000099';
const account = 'gmail:fixture@example.invalid';
const collector = 'hopelab-assisted-fixture';
const at = new Date(Date.now() - 40 * 60000).toISOString();

const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
async function memberRole() {
  await role('authenticated');
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [member]);
}

before(async () => {
  ({ db, role, rpc } = await collectionFixtureDB());
  await db.exec('RESET ROLE');
  for (const name of [
    '20261016000006_exam_operational_flow.sql',
    '20261016000007_exam_clinical_group_eligibility.sql',
    '20261016000008_exam_gmail_origin_identity.sql',
    '20261016000009_exam_group_after_processing.sql',
    '20261016000010_exam_group_without_identification.sql',
    '20261016000011_exam_unique_patient_matching.sql',
    '20261027000023_exam_intake_receipts_incidents.sql',
    '20261027000024_exam_hopelab_notice_snapshots.sql',
    '20261027000026_exam_intake_source_lookup.sql',
    '20261028000030_exam_intake_pending_reconciliation.sql',
  ]) {
    await db.exec(await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  const helper = await readFile(new URL('../migrations/20261019000016_exam_hemogram_normalization.sql', import.meta.url), 'utf8');
  await db.exec(helper.slice(
    helper.indexOf('CREATE FUNCTION public.exam_document_exam_component_heading'),
    helper.indexOf('REVOKE ALL ON FUNCTION public.exam_document_exam_component_heading'),
  ));
  for (const name of [
    '20261028000031_exam_intake_exam_failures.sql',
    '20261028000035_exam_attention_scope_update.sql',
    '20261028000036_exam_intake_gmail_part_identity.sql',
    '20261028000037_exam_attention_unreadable_files.sql',
    '20261028000038_exam_intake_receipt_details.sql',
    '20261028000039_exam_attention_completed_delivery.sql',
    '20261028000040_exam_document_deletion.sql',
    '20261104000047_exam_gmail_drive_retry_policy.sql',
    '20261128005000_exam_attention_result_link_notices.sql',
    '20261128010000_exam_hopelab_portal_failure_reasons.sql',
    '20261128020000_exam_attention_hopelab_retry_reason.sql',
    '20261201120000_exam_hopelab_assisted_upload.sql',
  ]) {
    await db.exec(await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  await db.query('INSERT INTO auth.users(id) VALUES($1),($2)', [member, outsider]);
  await db.query("INSERT INTO exam_document_member(user_id,role) VALUES($1,'admin')", [member]);
  await db.query(
    "UPDATE exam_document_configuration SET ingestion_enabled=true,attention_cutoff=now()-interval '2 hours',attention_gmail_collector_id=$1,enabled_destinations=ARRAY['drive','processing','group','nexus']",
    [collector],
  );
  await role('service_role');
  const manifest = {
    provider: 'gmail',
    account_id: account,
    scope_kind: 'mailbox',
    policy_version: 'intake_v2',
    sender_policy: 'all',
    include_spam_trash: true,
    include_deleted: false,
    initial_received_from: new Date(Date.now() - 7200000).toISOString(),
    lookback_seconds: 86400,
  };
  run = await rpc('begin_exam_intake_sweep', [
    collector,
    'a'.repeat(64),
    JSON.stringify(manifest),
    new Date(Date.now() - 7200000).toISOString(),
    new Date(Date.now() - 1000).toISOString(),
    crypto.randomUUID(),
    'audit',
    900,
  ]);
});

after(async () => db?.close());

async function createHopeLabFailure(messageId, digest, subject) {
  await role('service_role');
  const reserved = await rpc('reserve_exam_intake_source', [JSON.stringify({
    channel: 'email',
    account_id: account,
    message_id: messageId,
    attachment_id: 'hopelab-link:' + digest,
    received_at: at,
    original_name: 'Laudo Hopelab.pdf',
    mime_type: 'application/pdf',
    metadata: {
      provider: 'hopelab_link',
      gmail_message_id: messageId,
      source_kind: 'download_link',
      hopelab_notice_protocol: 'gmail_notice_link_v2',
      link_sha256: digest,
      exam_candidate: true,
      mime_type: 'application/pdf',
      subject,
    },
  })]);
  await rpc('record_exam_document_source_error', [reserved.document_id, 'Gmail/Drive [hopelab_portal_returned_html]']);
  return reserved.document_id;
}

test('get_exam_intake_exam_failures surfaces sanitized notice_subject and omits subjects containing URLs', async () => {
  const docSafe = await createHopeLabFailure('msg-hl-1', '1'.repeat(64), 'Exame finalizado - FIFI (Eduarda)');
  const docUrl = await createHopeLabFailure('msg-hl-2', '2'.repeat(64), 'Exame finalizado https://hopelab.exames.vet.br/token');

  await memberRole();
  const page = await rpc('get_exam_intake_exam_failures', [100, 0]);
  const safeRow = page.rows.find((r) => r.document_id === docSafe);
  const urlRow = page.rows.find((r) => r.document_id === docUrl);
  assert.equal(safeRow.reason, 'hopelab_portal_returned_html');
  assert.equal(safeRow.notice_subject, 'Exame finalizado - FIFI (Eduarda)');
  assert.equal(urlRow.notice_subject, null);
});

test('attach_exam_manual_upload stages new PDF on failed HopeLab doc, clears retry and removes from conference queue', async () => {
  const validUrl = 'https://hopelab.exames.vet.br/laudos/download/37/9999/' + 'a'.repeat(32) + '/' + 'b'.repeat(32);
  const urlHash = crypto.createHash('sha256').update(validUrl).digest('hex');
  const docId = await createHopeLabFailure('msg-hl-3', urlHash, 'Exame finalizado: Belinha');
  const fileHash = 'a'.repeat(64);

  await role('service_role');
  await assert.rejects(
    rpc('save_exam_hopelab_download_link', [docId, 'https://evil.invalid/laudos/download/1/2/' + 'a'.repeat(32) + '/' + 'b'.repeat(32), urlHash]),
    /Link HopeLab inválido/,
  );
  const mismatched = await rpc('save_exam_hopelab_download_link', [docId, validUrl, 'f'.repeat(64)]);
  assert.equal(mismatched.saved, false);
  const savedLink = await rpc('save_exam_hopelab_download_link', [docId, validUrl, urlHash]);
  assert.equal(savedLink.saved, true);

  await memberRole();
  const pendingPage = await rpc('get_exam_intake_exam_failures', [100, 0]);
  const pendingRow = pendingPage.rows.find((r) => r.document_id === docId);
  assert.equal(pendingRow.hopelab_download_url, validUrl);

  await role('service_role');
  const staged = await rpc('attach_exam_manual_upload', [
    docId,
    member,
    JSON.stringify({ sha256: fileHash, size_bytes: 2048, original_name: 'belinha-laudo.pdf' }),
  ]);

  assert.equal(staged.document_id, docId);
  assert.equal(staged.claimed, true);
  assert.equal(staged.document.file_status, 'pending');
  assert.equal(staged.document.sha256, fileHash);
  assert.equal(staged.document.size_bytes, 2048);
  assert.equal(staged.document.staging_bucket, 'exam_documents_staging');
  assert.equal(staged.document.staging_path, `${docId}/original.pdf`);
  assert.equal(staged.document.original_name, 'belinha-laudo.pdf');

  await db.exec('RESET ROLE');
  const retryCount = await one('SELECT count(*)::int AS c FROM exam_intake_source_retry WHERE document_id=$1', [docId]);
  assert.equal(retryCount.c, 0);
  const linkCount = await one('SELECT count(*)::int AS c FROM exam_hopelab_download_link WHERE document_id=$1', [docId]);
  assert.equal(linkCount.c, 0);
  const driveTask = await one("SELECT status FROM exam_document_delivery WHERE document_id=$1 AND destination='drive'", [docId]);
  assert.equal(driveTask.status, 'reserved');

  await memberRole();
  const page = await rpc('get_exam_intake_exam_failures', [100, 0]);
  assert.equal(page.rows.some((r) => r.document_id === docId), false);
});

test('attach_exam_manual_upload deduplicates against an already saved canonical document without queueing drive/group again', async () => {
  await role('service_role');
  const existingHash = 'b'.repeat(64);
  const existingRes = await rpc('reserve_exam_intake_source', [JSON.stringify({
    channel: 'whatsapp',
    account_id: 'wa:1',
    message_id: 'wa-msg-1',
    attachment_id: 'wa-att-1',
    received_at: at,
    original_name: 'Luna_existente.pdf',
    mime_type: 'application/pdf',
    metadata: { exam_candidate: true },
  })]);
  const existingFile = { sha256: existingHash, size_bytes: 4096, drive_file_id: 'drive-existing-1', drive_folder_id: 'folder-1' };
  const existingStage = await rpc('stage_exam_document_file', [existingRes.document_id, JSON.stringify(existingFile), 'worker']);
  await rpc('confirm_exam_document_file', [existingRes.document_id, JSON.stringify(existingFile), existingStage.lease_token]);

  const hopelabDocId = await createHopeLabFailure('msg-hl-4', '4'.repeat(64), 'Exame finalizado - LUNA');
  const attached = await rpc('attach_exam_manual_upload', [
    hopelabDocId,
    member,
    JSON.stringify({ sha256: existingHash, size_bytes: 4096, original_name: 'Luna_baixado.pdf' }),
  ]);

  assert.equal(attached.document_id, existingRes.document_id);
  assert.equal(attached.upload_required, false);
  assert.equal(attached.document.file_status, 'saved');

  await db.exec('RESET ROLE');
  const alias = await one('SELECT canonical_document_id FROM exam_document WHERE id=$1', [hopelabDocId]);
  assert.equal(alias.canonical_document_id, existingRes.document_id);
  const driveTasks = await one("SELECT count(*)::int AS c FROM exam_document_delivery WHERE document_id=$1 AND destination='drive'", [hopelabDocId]);
  assert.equal(driveTasks.c, 0);

  await memberRole();
  const page = await rpc('get_exam_intake_exam_failures', [100, 0]);
  assert.equal(page.rows.some((r) => r.document_id === hopelabDocId), false);
});

test('attach_exam_manual_upload enforces membership, deletion, conflicting PDFs and idempotency', async () => {
  const docId = await createHopeLabFailure('msg-hl-5', '5'.repeat(64), 'Exame finalizado - THOR');
  const hash1 = 'c'.repeat(64);
  const hash2 = 'd'.repeat(64);

  await role('service_role');
  await assert.rejects(
    rpc('attach_exam_manual_upload', [docId, outsider, JSON.stringify({ sha256: hash1, size_bytes: 100 })]),
    /sem autorização/,
  );

  await rpc('attach_exam_manual_upload', [docId, member, JSON.stringify({ sha256: hash1, size_bytes: 100, original_name: 'thor.pdf' })]);
  const sameAgain = await rpc('attach_exam_manual_upload', [docId, member, JSON.stringify({ sha256: hash1, size_bytes: 100, original_name: 'thor.pdf' })]);
  assert.equal(sameAgain.document_id, docId);
  assert.equal(sameAgain.upload_required, false);

  await assert.rejects(
    rpc('attach_exam_manual_upload', [docId, member, JSON.stringify({ sha256: hash2, size_bytes: 100, original_name: 'outro.pdf' })]),
    /já possui outro PDF/,
  );

  const deletedDocId = await createHopeLabFailure('msg-hl-6', '6'.repeat(64), 'Exame finalizado - Deleted');
  await db.exec('RESET ROLE');
  await db.query("UPDATE exam_document SET deletion_state='deleted' WHERE id=$1", [deletedDocId]);
  await role('service_role');
  await assert.rejects(
    rpc('attach_exam_manual_upload', [deletedDocId, member, JSON.stringify({ sha256: hash2, size_bytes: 100 })]),
    /não está disponível/,
  );
});
