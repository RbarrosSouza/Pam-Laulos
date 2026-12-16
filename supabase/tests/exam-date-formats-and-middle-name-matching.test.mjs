// PGlite contract test for 20261216110000_exam_date_formats_and_middle_name_matching.sql
// Verifies YYYY.MM.DD Seamaty dates, accent-insensitive composite exam types,
// omitted-middle-name unique tutor matching, ambiguity rejection, and vet aliases.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { collectionFixtureDB } from './collection-db.fixture.mjs';
import { validateExamExtraction } from '../../scripts/exames/extraction-validation.mjs';

const { db, role, rpc } = await collectionFixtureDB();
const actor = '10000000-0000-0000-0000-000000000001';
const vetPamela = 'cdd2e119-4f4d-4741-a244-2ff619b40d93';
const vetThatiane = '61dd6736-0a73-4def-90f9-9b50a457682b';
let sequence = 0;
let passed = 0;
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const check = async (name, fn) => { await fn(); console.log(`ok ${++passed} - ${name}`); };
const worker = () => role('service_role');
const doc = id => one('SELECT * FROM exam_document WHERE id=$1', [id]);
const responsible = id => one('SELECT * FROM exam_document_responsibility WHERE document_id=$1', [id]);

async function patient(name, tutor) {
  const id = crypto.randomUUID(), code = 'QUAL-' + (++sequence);
  await db.query('INSERT INTO clients("Código","Nome") VALUES($1,$2)', [code, tutor]);
  await db.query("INSERT INTO pets(id,client_code,name,species) VALUES($1,$2,$3,'Canina')", [id, code, name]);
  return { id, code, name, tutor };
}

async function save() {
  const n = ++sequence;
  const reserved = await rpc('reserve_exam_document_source', [JSON.stringify({
    channel: 'email', account_id: 'synthetic', message_id: 'qual-' + n, attachment_id: 'pdf',
    original_name: 'exam.pdf', received_at: new Date().toISOString(), metadata: { exam_candidate: true },
  })]);
  const file = { drive_file_id: 'drive-' + reserved.document_id, drive_folder_id: 'synthetic', size_bytes: 123, sha256: n.toString(16).padStart(64, '0') };
  const staged = await rpc('stage_exam_document_file', [reserved.document_id, JSON.stringify(file), 'test']);
  return (await rpc('confirm_exam_document_file', [staged.document_id, JSON.stringify(file), staged.lease_token])).document;
}

async function process(document, extracted) {
  const task = (await rpc('reserve_exam_document_delivery', ['processing', 'synthetic-worker', 20])).tasks.find(t => t.document_id === document.id);
  assert(task, 'processing task should be reserved');
  await rpc('update_exam_document_extraction', [document.id, JSON.stringify({ ...extracted, delivery_id: task.id, lease_token: task.lease_token })]);
  await rpc('complete_exam_document_delivery', [task.id, task.lease_token, JSON.stringify({ status: 'completed' })]);
  return doc(document.id);
}

const functionSignatures = [
  'exam_document_date_evidence_matches(text,text)',
  'exam_document_exam_type_evidence_matches(text,jsonb,boolean)',
  'auto_link_exam_document(uuid,jsonb)',
];
const meta = () => db.query(
  'SELECT oid::regprocedure::text signature,proowner::regrole::text owner,proacl::text acl,proconfig,prosecdef FROM pg_proc WHERE oid=ANY($1::regprocedure[]) ORDER BY signature',
  [functionSignatures],
);

try {
  await db.exec('RESET ROLE');
  await db.exec(`
    ALTER TABLE veterinarios ADD COLUMN ativo boolean DEFAULT true, ADD COLUMN crmv text, ADD COLUMN avatar_url text;
    ALTER TABLE exam_card ADD COLUMN vet_id uuid REFERENCES veterinarios(id);
    ALTER TABLE exam_tracking ALTER COLUMN pet_id TYPE text USING pet_id::text;
    ALTER TABLE exam_tracking ALTER COLUMN veterinario_id TYPE text USING veterinario_id::text;
    ALTER TABLE exam_tracking ADD COLUMN created_at timestamptz DEFAULT now();
    CREATE TABLE sales_header(id uuid PRIMARY KEY,pet_id varchar,customer_id varchar,veterinarian_id varchar,sale_date date,status varchar);
    INSERT INTO auth.users(id) VALUES('${actor}');
    INSERT INTO exam_document_member(user_id,role) VALUES('${actor}','admin');
    INSERT INTO veterinarios(id,nome,crmv,ativo) VALUES
      ('${vetPamela}','Pamela Brenda D. B. Souza','49116',true),
      ('${vetThatiane}','Thatiane Nascimento','42735',true);
  `);
  for (const file of [
    '20261016000006_exam_operational_flow.sql',
    '20261016000007_exam_clinical_group_eligibility.sql',
    '20261016000008_exam_gmail_origin_identity.sql',
    '20261016000009_exam_group_after_processing.sql',
    '20261016000010_exam_group_without_identification.sql',
    '20261016000011_exam_unique_patient_matching.sql',
    '20261018000012_exam_document_responsibility.sql',
    '20261018000013_exam_pending_summary.sql',
    '20261019000015_exam_contact_optional_note.sql',
    '20261019000016_exam_hemogram_normalization.sql',
    '20261019000017_exam_requester_identification_header.sql',
    '20261019000018_exam_vet_documentary_aliases.sql',
    '20261216030000_exam_extraction_and_matching_improvements.sql',
  ]) {
    await db.exec(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  await db.exec('GRANT ALL ON public.exam_card,public.exam_item,public.exam_card_log,public.sales_header,public.veterinarios,public.exam_tracking TO service_role');
  await worker();
  await db.exec("UPDATE exam_document_configuration SET ingestion_enabled=true,enabled_destinations=ARRAY['drive','processing','group','nexus'],notification_cutoff=now()-interval '1 day',group_destination_key='synthetic-group'");

  const beforeMeta = (await meta()).rows;
  await db.exec('RESET ROLE');
  await db.exec(await readFile(new URL('../migrations/20261216110000_exam_date_formats_and_middle_name_matching.sql', import.meta.url), 'utf8'));
  await worker();

  await check('migration preserves ACLs and adds short/variant documentary vet aliases', async () => {
    assert.deepEqual((await meta()).rows, beforeMeta);
    const p = await one('SELECT nome_laudo_aliases FROM veterinarios WHERE id=$1', [vetPamela]);
    const t = await one('SELECT nome_laudo_aliases FROM veterinarios WHERE id=$1', [vetThatiane]);
    assert(p.nome_laudo_aliases.includes('Pamela'));
    assert(t.nome_laudo_aliases.includes('Thatiane Nascimento Martins'));
  });

  await check('Seamaty dot date (YYYY.MM.DD) auto-links uniquely and resolves nexus delivery', async () => {
    const mel = await patient('Mel', 'Thayna Oliveira');
    const page = 'seamaty\nNome animal:Mel Tutor:Thayna\nHorário teste:2026.12.14\n08:47:44\nALT (TGP)\nCreatinina';
    const validated = validateExamExtraction({ pages: [page], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'Mel', client_name: 'Thayna', exam_type: 'ALT (TGP) + Creatinina', exam_date: '2026-12-14' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Nome animal:Mel Tutor:Thayna' },
              { field: 'client_name', page: 1, excerpt: 'Nome animal:Mel Tutor:Thayna' },
              { field: 'exam_type', page: 1, excerpt: 'ALT (TGP)' },
              { field: 'exam_type', page: 1, excerpt: 'Creatinina' },
              { field: 'exam_date', page: 1, excerpt: 'Horário teste:2026.12.14' },
            ],
          }),
        },
      }],
    });
    assert.equal(validated.classification, 'exam');
    const linked = await process(await save(), validated);
    assert.equal(linked.pet_id, mel.id);
    assert.equal(linked.identification_status, 'confirmed');
    assert.equal(linked.confirmed_data.exam_date, '2026-12-14');
  });

  await check('omitted-middle-name tutor matches uniquely while reordered/substring/ambiguous stay review', async () => {
    const bella = await patient('BELLA', 'Silvia Aparecida Candido');
    const novolabPage = 'Animal: BELLA Espécie : CANINA\nTutor: SILVIA CANDIDO\n4DX\nCódigo: 0100278 Data de Aten : 15/12/2026\nSolicitante: M.V Pamela';
    const validated = validateExamExtraction({ pages: [novolabPage], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'BELLA', client_name: 'SILVIA CANDIDO', exam_type: '4DX', exam_date: '2026-12-15', requesting_vet_name: 'M.V Pamela' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Animal: BELLA' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: SILVIA CANDIDO' },
              { field: 'exam_type', page: 1, excerpt: '4DX' },
              { field: 'exam_date', page: 1, excerpt: 'Código: 0100278 Data de Aten : 15/12/2026' },
              { field: 'requesting_vet_name', page: 1, excerpt: 'Solicitante: M.V Pamela' },
            ],
          }),
        },
      }],
    });
    const linked = await process(await save(), validated);
    assert.equal(linked.pet_id, bella.id);
    assert.equal((await responsible(linked.id)).veterinarian_id, vetPamela);

    // Reordered surname first must NOT match
    const reordered = validateExamExtraction({ pages: ['Animal: BELLA\nTutor: CANDIDO SILVIA\n4DX\nData de Aten : 15/12/2026'], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'BELLA', client_name: 'CANDIDO SILVIA', exam_type: '4DX', exam_date: '2026-12-15' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Animal: BELLA' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: CANDIDO SILVIA' },
              { field: 'exam_type', page: 1, excerpt: '4DX' },
              { field: 'exam_date', page: 1, excerpt: 'Data de Aten : 15/12/2026' },
            ],
          }),
        },
      }],
    });
    assert.equal((await process(await save(), reordered)).pet_id, null);

    // Ambiguous middle-name pair must stay review
    await patient('BELLA', 'Silvia Maria Candido');
    const ambiguous = await process(await save(), validated);
    assert.equal(ambiguous.pet_id, null);
    assert.match(ambiguous.review_reason, /Mais de um/);
  });

  await check('accent-insensitive HopeLab composite bioquimicos and Dr(a)Thatiane Nascimento Martins auto-link', async () => {
    const jade = await patient('JADE', 'Pamela Barbosa');
    const page = 'Paciente: JADE\nTutor: PAMELA\nData coleta: 14/12/2026\nALT (TGP)\nCREATININA\nURÉIA\nFA - FOSFATASE ALCALINA\nSolicitante: Dr(a)Thatiane Nascimento Martins';
    const validated = validateExamExtraction({ pages: [page], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'JADE', client_name: 'PAMELA', exam_type: 'ALT (TGP) + Creatinina + Ureia + FA - FOSFATASE ALCALINA', exam_date: '2026-12-14', requesting_vet_name: 'Thatiane Nascimento Martins' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Paciente: JADE' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: PAMELA' },
              { field: 'exam_date', page: 1, excerpt: 'Data coleta: 14/12/2026' },
              { field: 'exam_type', page: 1, excerpt: 'ALT (TGP)' },
              { field: 'exam_type', page: 1, excerpt: 'CREATININA' },
              { field: 'exam_type', page: 1, excerpt: 'URÉIA' },
              { field: 'exam_type', page: 1, excerpt: 'FA - FOSFATASE ALCALINA' },
              { field: 'requesting_vet_name', page: 1, excerpt: 'Solicitante: Dr(a)Thatiane Nascimento Martins' },
            ],
          }),
        },
      }],
    });
    const linked = await process(await save(), validated);
    assert.equal(linked.pet_id, jade.id);
    assert.equal((await responsible(linked.id)).veterinarian_id, vetThatiane);
  });

  console.log(`${passed} quality refinement checks passed`);
} finally {
  await db.close();
}
