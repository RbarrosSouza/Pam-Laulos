import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const workflow = JSON.parse(
  await readFile(new URL('../../n8n/exames/OPERACIONAL-08-MANUAL-DRIVE.json', import.meta.url), 'utf8'),
);

test('manual drive promotion workflow has valid topology, triggers, placeholders and no hardcoded secrets', () => {
  assert.equal(workflow.name, 'OPERACIONAL 08 — Upload manual para Drive');
  const names = new Set(workflow.nodes.map((n) => n.name));
  assert.equal(names.size, workflow.nodes.length);

  const webhook = workflow.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
  assert.ok(webhook);
  assert.equal(webhook.parameters.path, 'pamvet-exam-drive-wakeup');
  assert.equal(webhook.parameters.httpMethod, 'POST');
  assert.equal(webhook.parameters.authentication, 'headerAuth');

  const schedule = workflow.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
  assert.ok(schedule);

  for (const required of [
    'Configuração',
    'Reservar tarefa',
    'Tem tarefa?',
    'Tarefa disponível',
    'Baixar original do staging',
    'Validar bytes e SHA-256',
    'Já tem ID Drive?',
    'Drive - gerar ID de arquivo',
    'Preparar ID Drive',
    'Reservar ID e upload Drive',
    'Upload reservado',
    'Drive - consultar ID reservado',
    'Validar estado do objeto',
    'Metadados ausentes',
    'Drive - criar metadados com ID fixo',
    'Restaurar contexto Drive',
    'Objeto já tem bytes',
    'Drive - gravar bytes no ID fixo',
    'Drive - conferir bytes salvos',
    'Conferir integridade do original',
    'Confirmar armazenamento',
    'Validar confirmação salva',
    'Registrar falha de envio ao Drive',
  ]) {
    assert.ok(names.has(required), `Missing node ${required}`);
  }

  const serialized = JSON.stringify(workflow);
  assert.doesNotMatch(serialized, /sb_secret_|eyJ[A-Za-z0-9_-]{10,}|ya29\.|GOCSPX-/);
  assert.match(serialized, /SELECT_EXAM_INGESTION_HEADER_AUTH/);
  assert.match(serialized, /SELECT_DRIVE_OAUTH/);
  assert.match(serialized, /SELECT_PRIVATE_DRIVE_FOLDER_ID/);
});

test('all Code nodes compile and core validation logic handles staged PDFs and confirmation', async () => {
  for (const node of workflow.nodes) {
    if (node.type === 'n8n-nodes-base.code') {
      assert.doesNotThrow(() => new vm.Script('(async function(){\n' + node.parameters.jsCode + '\n})'), node.name);
    }
  }

  const bytes = Buffer.from('%PDF-1.4\nManual HopeLab test.\n%%EOF');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const docId = '11111111-1111-4111-8111-111111111111';
  const taskId = '22222222-2222-4222-8222-222222222222';
  const leaseToken = '33333333-3333-4333-8333-333333333333';

  const byName = (name) => workflow.nodes.find((n) => n.name === name);
  const runNode = async (name, $json, refs = {}, binaryBytes = bytes) => {
    const code = byName(name).parameters.jsCode;
    return new vm.Script('(async function(){' + code + '}).call(this)').runInNewContext({
      Buffer,
      require: () => crypto,
      $json,
      $execution: { id: 'exec-1' },
      $: (refName) => ({
        first: () => ({ json: refs[refName] }),
        item: { json: refs[refName], binary: { data: { fileName: 'laudo.pdf' } } },
      }),
      helpers: {
        getBinaryDataBuffer: async () => binaryBytes,
        prepareBinaryData: async (b, fileName, mimeType) => ({ bytes: Buffer.from(b), fileName, mimeType }),
      },
    });
  };

  const cfg = { enabled: true, serviceUrl: 'https://proj.supabase.co/functions/v1/exam-document-service', driveFolderId: 'folder-1', maxBytes: 20971520, worker: 'n8n:manual-drive:exec-1' };
  const taskResp = {
    tasks: [{
      id: taskId,
      document_id: docId,
      destination: 'drive',
      lease_token: leaseToken,
      document: {
        id: docId,
        sha256,
        size_bytes: bytes.length,
        staging_bucket: 'exam_documents_staging',
        staging_path: `${docId}/original.pdf`,
        file_status: 'pending',
        original_name: 'fifi.pdf',
        received_at: '2026-12-01T12:00:00Z',
        drive_file_id: null,
        drive_folder_id: null,
      },
    }],
  };
  const [task] = await runNode('Tarefa disponível', taskResp, { Configuração: cfg });
  assert.equal(task.json.folderId, 'folder-1');

  const [validated] = await runNode('Validar bytes e SHA-256', {}, { Configuração: cfg, 'Tarefa disponível': task.json });
  assert.equal(validated.json.sha256, sha256);
  assert.equal(validated.json.sizeBytes, bytes.length);

  const [prepared] = await runNode('Preparar ID Drive', { ids: ['drive-file-99'] }, { 'Validar bytes e SHA-256': validated.json });
  assert.equal(prepared.json.driveFileId, 'drive-file-99');

  const stage = {
    document_id: docId,
    drive_file_id: 'drive-file-99',
    claimed: true,
    lease_token: leaseToken,
    delivery_id: taskId,
    document: {
      id: docId,
      sha256,
      size_bytes: bytes.length,
      file_status: 'pending',
      drive_file_id: 'drive-file-99',
      drive_folder_id: 'folder-1',
      original_name: 'fifi.pdf',
      received_at: '2026-12-01T12:00:00Z',
    },
  };
  const [inspected] = await runNode('Validar estado do objeto', { statusCode: 404, body: {} }, {
    'Reservar ID e upload Drive': stage,
    'Validar bytes e SHA-256': validated.json,
  });
  assert.equal(inspected.json.exists, false);
  assert.match(inspected.json.driveName, /^Recebido - 2026-12-01 - 11111111 - fifi\.pdf$/);

  const [saved] = await runNode('Validar confirmação salva', {
    document_id: docId,
    document: { ...stage.document, file_status: 'saved' },
  }, {
    'Reservar ID e upload Drive': stage,
    'Validar bytes e SHA-256': validated.json,
  });
  assert.equal(saved.json.status, 'saved');
});
