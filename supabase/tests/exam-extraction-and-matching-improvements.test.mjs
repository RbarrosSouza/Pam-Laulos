// PGlite contract test for 20261216030000_exam_extraction_and_matching_improvements.sql
// Verifies composite exam_type evidence, wrapped HopeLab header lines,
// Dr(a)/M.V requester honorifics/aliases, and unique multi-token tutor matching.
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
  const id = crypto.randomUUID(), code = 'IMP-' + (++sequence);
  await db.query('INSERT INTO clients("Código","Nome") VALUES($1,$2)', [code, tutor]);
  await db.query("INSERT INTO pets(id,client_code,name,species) VALUES($1,$2,$3,'Canina')", [id, code, name]);
  return { id, code, name, tutor };
}

async function save() {
  const n = ++sequence;
  const reserved = await rpc('reserve_exam_document_source', [JSON.stringify({
    channel: 'email', account_id: 'synthetic', message_id: 'imp-' + n, attachment_id: 'pdf',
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
  'exam_document_exam_type_evidence_matches(text,jsonb,boolean)',
  'exam_document_requester_header_matches(text,text,text,text)',
  'normalize_exam_vet_name(text)',
  'exam_document_requester_evidence_matches(text,text)',
  'auto_link_exam_document(uuid,jsonb)',
  'apply_exam_document_link(uuid,uuid,uuid[],bigint,jsonb,uuid,text)',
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
  ]) {
    await db.exec(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  await db.exec('GRANT ALL ON public.exam_card,public.exam_item,public.exam_card_log,public.sales_header,public.veterinarios,public.exam_tracking TO service_role');
  await worker();
  await db.exec("UPDATE exam_document_configuration SET ingestion_enabled=true,enabled_destinations=ARRAY['drive','processing','group','nexus'],notification_cutoff=now()-interval '1 day',group_destination_key='synthetic-group'");

  const beforeMeta = (await meta()).rows;
  await db.exec('RESET ROLE');
  await db.exec(await readFile(new URL('../migrations/20261216030000_exam_extraction_and_matching_improvements.sql', import.meta.url), 'utf8'));
  await worker();

  await check('migration preserves ACLs/contracts and populates documentary vet aliases idempotently', async () => {
    assert.deepEqual((await meta()).rows, beforeMeta);
    const p = await one('SELECT nome_laudo_aliases FROM veterinarios WHERE id=$1', [vetPamela]);
    const t = await one('SELECT nome_laudo_aliases FROM veterinarios WHERE id=$1', [vetThatiane]);
    assert(p.nome_laudo_aliases.includes('Pamela Brenda Decio Barros de Souza'));
    assert(p.nome_laudo_aliases.includes('Pamela Brenda Décio'));
    assert.deepEqual(t.nome_laudo_aliases, ['Thatiane']);
  });

  await check('composite + biochemical exam types auto-link when every part has literal evidence', async () => {
    const mel = await patient('MEL', 'FABIANA SANTOS');
    const page = 'Paciente: MEL\nTutor: FABIANA\nData coleta: 09/12/2026\nALT (TGP)\nResultado 45\nCreatinina\nResultado 1,0\nUreia\nResultado 30';
    const validated = validateExamExtraction({ pages: [page], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'MEL', client_name: 'FABIANA', exam_type: 'ALT (TGP) + Creatinina + Ureia', exam_date: '2026-12-09' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Paciente: MEL' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: FABIANA' },
              { field: 'exam_date', page: 1, excerpt: 'Data coleta: 09/12/2026' },
              { field: 'exam_type', page: 1, excerpt: 'ALT (TGP)' },
              { field: 'exam_type', page: 1, excerpt: 'Creatinina' },
              { field: 'exam_type', page: 1, excerpt: 'Ureia' },
            ],
          }),
        },
      }],
    });
    assert.equal(validated.classification, 'exam');
    const linked = await process(await save(), validated);
    assert.equal(linked.pet_id, mel.id);
    assert.equal(linked.identification_status, 'confirmed');
    const groupTask = (await rpc('reserve_exam_document_delivery', ['group', 'synthetic-group-worker', 10])).tasks.find(t => t.document_id === linked.id);
    assert(groupTask, 'composite + exam should qualify for group delivery');
  });

  await check('wrapped breed header in HopeLab table resolves veterinarian and Data de Atendimento', async () => {
    const olivia = await patient('OLIVIA MARIA', 'BARBARA REIS');
    const header = [
      'Clínica veterinária Médico veterinário CRMV',
      'PAMVET PAMELA BRENDA DÉCIO 49116',
      'Paciente Idade Sexo',
      'OLIVIA MARIA 5a Fêmea',
      'Responsável Raça Data coleta',
      'BARBARA Canino / WEST WHITE HIGHLAND',
      'TERRIER',
      '11/12/2026',
    ].join('\n');
    const validated = validateExamExtraction({ pages: [header + '\nCITOLOGIA'], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'OLIVIA MARIA', client_name: 'BARBARA', exam_type: 'CITOLOGIA', exam_date: '2026-12-11', requesting_vet_name: 'PAMELA BRENDA DÉCIO' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Paciente Idade Sexo\nOLIVIA MARIA 5a Fêmea' },
              { field: 'client_name', page: 1, excerpt: 'Responsável Raça Data coleta\nBARBARA Canino / WEST WHITE HIGHLAND\nTERRIER\n11/12/2026' },
              { field: 'exam_type', page: 1, excerpt: 'CITOLOGIA' },
              { field: 'exam_date', page: 1, excerpt: 'Responsável Raça Data coleta\nBARBARA Canino / WEST WHITE HIGHLAND\nTERRIER\n11/12/2026' },
              { field: 'requesting_vet_name', page: 1, excerpt: header.split('\n').slice(0, 2).join('\n') },
            ],
          }),
        },
      }],
    });
    assert.equal(validated.classification, 'exam');
    const linked = await process(await save(), validated);
    assert.equal(linked.pet_id, olivia.id);
    assert.equal((await responsible(linked.id)).veterinarian_id, vetPamela);
  });

  await check('multi-token tutor prefix and trailing initial auto-link only when unique, while ambiguity stays review', async () => {
    const menina = await patient('Menina', 'Rafael Cordonet Silva');
    const sabino = await patient('SABINO GIOVANI', 'Ana Carolina Tunis Barros');
    const validatedMenina = validateExamExtraction({ pages: ['Paciente: Menina\nTutor: Rafael Cordonet\nEXAME\nData coleta: 04/12/2026\nSolicitante: M.V Thatiane'], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'Menina', client_name: 'Rafael Cordonet', exam_type: 'EXAME', exam_date: '2026-12-04', requesting_vet_name: 'M.V Thatiane' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Paciente: Menina' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: Rafael Cordonet' },
              { field: 'exam_type', page: 1, excerpt: 'EXAME' },
              { field: 'exam_date', page: 1, excerpt: 'Data coleta: 04/12/2026' },
              { field: 'requesting_vet_name', page: 1, excerpt: 'Solicitante: M.V Thatiane' },
            ],
          }),
        },
      }],
    });
    const linkedMenina = await process(await save(), validatedMenina);
    assert.equal(linkedMenina.pet_id, menina.id);
    assert.equal((await responsible(linkedMenina.id)).veterinarian_id, vetThatiane);
    assert.equal((await one("SELECT details FROM exam_document_event WHERE document_id=$1 AND event_type='link_auto_confirmed'", [linkedMenina.id])).details.matching_rule, 'unique_tutor_prefix');

    const validatedSabino = validateExamExtraction({ pages: ['Animal: SABINO GIOVANI\nTutor: Ana Carolina Tunis B\nBIOQUÍMICA\nData de Atendimento: 04/12/2026\nSolicitante: Dr(a)Pamela Brenda Decio Barros de Souza'], totalPages: 1 }, {
      choices: [{
        message: {
          content: JSON.stringify({
            classification: 'exam', single_patient: true,
            fields: { pet_name: 'SABINO GIOVANI', client_name: 'Ana Carolina Tunis B', exam_type: 'BIOQUÍMICA', exam_date: '2026-12-04', requesting_vet_name: 'Pamela Brenda Decio Barros de Souza' },
            evidence: [
              { field: 'pet_name', page: 1, excerpt: 'Animal: SABINO GIOVANI' },
              { field: 'client_name', page: 1, excerpt: 'Tutor: Ana Carolina Tunis B' },
              { field: 'exam_type', page: 1, excerpt: 'BIOQUÍMICA' },
              { field: 'exam_date', page: 1, excerpt: 'Data de Atendimento: 04/12/2026' },
              { field: 'requesting_vet_name', page: 1, excerpt: 'Solicitante: Dr(a)Pamela Brenda Decio Barros de Souza' },
            ],
          }),
        },
      }],
    });
    const linkedSabino = await process(await save(), validatedSabino);
    assert.equal(linkedSabino.pet_id, sabino.id);
    assert.equal((await responsible(linkedSabino.id)).veterinarian_id, vetPamela);

    // Ambiguous multi-token prefix must remain review
    await patient('Menina', 'Rafael Cordonet Oliveira');
    const ambiguous = await process(await save(), validatedMenina);
    assert.equal(ambiguous.pet_id, null);
    assert.match(ambiguous.review_reason, /Mais de um/);
  });

  await check('vet normalization strips honorifics safely without mangling ordinary names like Draco', async () => {
    await db.exec('RESET ROLE');
    assert.equal((await one("SELECT public.normalize_exam_vet_name('Dr(a)Pamela Brenda Decio Barros de Souza') AS n")).n, 'pamela brenda decio barros de souza');
    assert.equal((await one("SELECT public.normalize_exam_vet_name('M.V Thatiane') AS n")).n, 'thatiane');
    assert.equal((await one("SELECT public.normalize_exam_vet_name('Draco Silva') AS n")).n, 'draco silva');
    await worker();
  });

  console.log(`${passed} improvement checks passed`);
} finally {
  await db.close();
}
