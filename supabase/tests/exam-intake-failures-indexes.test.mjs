import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { collectionFixtureDB } from './collection-db.fixture.mjs';

let db, role;
const member = '20000000-0000-4000-8000-000000000001';

before(async () => {
  ({ db, role } = await collectionFixtureDB());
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
    '20261216013000_exam_intake_failures_performance_indexes.sql',
  ]) {
    await db.exec(await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  await db.query('INSERT INTO auth.users(id) VALUES($1)', [member]);
  await db.query("INSERT INTO exam_document_member(user_id,role) VALUES($1,'admin')", [member]);
});

after(async () => db?.close());

test('creates all 8 conference performance indexes and preserves get_exam_intake_exam_failures contract', async () => {
  const expectedIndexes = [
    'exam_document_event_type_doc_id_idx',
    'exam_document_delivery_doc_dest_created_idx',
    'exam_document_source_channel_received_idx',
    'exam_collection_sweep_collector_op_idx',
    'exam_collection_sweep_collector_id_through_idx',
    'exam_collection_message_sweep_message_idx',
    'exam_collection_message_empty_manifest_idx',
    'exam_intake_receipt_unlinked_idx',
  ];
  const { rows } = await db.query(
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
    [expectedIndexes],
  );
  assert.deepEqual(rows.map(r => r.indexname).sort(), [...expectedIndexes].sort());

  await role('authenticated');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [member]);
  const res = await db.query('SELECT public.get_exam_intake_exam_failures(50, 0, null, null) AS payload');
  const payload = res.rows[0].payload;
  assert.equal(payload.contract, 'exam_intake_exam_failures_v1');
  assert.equal(typeof payload.total, 'number');
  assert.ok(Array.isArray(payload.rows));
});
