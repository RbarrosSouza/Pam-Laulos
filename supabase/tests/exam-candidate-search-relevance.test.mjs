import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

let db;
const root = new URL('../../', import.meta.url);
const staff = '10000000-0000-4000-8000-000000000001';
const outsider = '10000000-0000-4000-8000-000000000099';

async function role(name, userId = null) {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.role','${name}',false), set_config('request.jwt.claim.sub','${userId || ''}',false); SET ROLE ${name}`);
}

async function rpc(fn, args = []) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(',');
  return (await db.query(`SELECT public.${fn}(${placeholders}) AS res`, args)).rows[0].res;
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role',true) $$;
    GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
    CREATE TABLE public.clients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"Código" text,"Nome" text,"Celular" text,"E-mail" text);
    CREATE TABLE public.pets(id uuid PRIMARY KEY,client_code text,code text,name text,species text,breed text,chip text);
    CREATE TABLE public.veterinarios(id uuid PRIMARY KEY,nome text);
    CREATE TABLE public.exam_tracking(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sale_id text,pet_id uuid,
      origin text NOT NULL DEFAULT 'venda',client_code text,exam_type text,lab_name text,pet_name_parsed text,client_name_parsed text,
      veterinario_id uuid,sale_product_name text);
    ALTER TABLE public.exam_tracking ENABLE ROW LEVEL SECURITY;
    CREATE POLICY authorized_nexus_sales ON public.exam_tracking FOR INSERT TO authenticated WITH CHECK(true);
    GRANT INSERT ON public.exam_tracking TO authenticated;
    CREATE TABLE public.exames(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pet_id uuid NOT NULL REFERENCES pets(id),nome text NOT NULL,data_exame date NOT NULL DEFAULT current_date,
      arquivo_url text,arquivo_nome text,arquivo_tipo text,arquivo_tamanho integer,observacoes text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    ALTER TABLE public.exames ENABLE ROW LEVEL SECURITY;
    CREATE POLICY old_authenticated_exames ON public.exames FOR ALL TO authenticated USING(true) WITH CHECK(true);
    GRANT SELECT,INSERT,UPDATE,DELETE ON public.exames TO authenticated;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,metadata jsonb);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE POLICY legacy_storage_all ON storage.objects FOR ALL TO anon,authenticated USING(true) WITH CHECK(true);
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated;
    GRANT ALL ON ALL TABLES IN SCHEMA public,storage,auth TO service_role;
  `);

  await db.exec(await readFile(new URL('supabase-migration.sql', root), 'utf8'));
  for (const file of [
    '20260324000001_bridge_tracking_to_card.sql',
    '20260327000001_lab_shipment_and_history.sql',
    '20260324000002_rpc_receive_email_result.sql',
    '20260930000001_exams_in_group.sql',
    '20261010000001_exam_documents.sql',
    '20261016000006_exam_operational_flow.sql',
    '20261026000019_exam_candidate_phone_phonetic_search.sql',
    '20261201233000_exam_candidate_search_relevance_limit.sql',
  ]) {
    await db.exec(await readFile(new URL(`supabase/migrations/${file}`, root), 'utf8'));
  }

  await db.query('INSERT INTO auth.users(id) VALUES($1),($2)', [staff, outsider]);
  await db.query("INSERT INTO exam_document_member(user_id,role) VALUES($1,'admin')", [staff]);

  // 60 A-K pets attended by Dra. Pamela (vet_name contains "mel")
  for (let i = 1; i <= 60; i++) {
    const code = `C-AK-${i}`;
    const petName = `Amora ${String(i).padStart(2, '0')}`;
    const petId = crypto.randomUUID();
    await db.query('INSERT INTO clients("Código","Nome","Celular") VALUES($1,$2,$3)', [code, `Tutor ${i}`, null]);
    await db.query("INSERT INTO pets(id,name,species,client_code) VALUES($1,$2,'Cão',$3)", [petId, petName, code]);
    await db.query("INSERT INTO exam_card(pet_id,client_code,pet_name,vet_name,origin) VALUES($1,$2,$3,'Dra. Pamela','email')", [petId, code, petName]);
  }

  const fixtures = [
    ['C-JADE', 'Thayla kauany de mello euzebio', '(16) 99360-7755', 'Jade'],
    ['C-KARMEL', 'Anderson dos Anjos Rodrigues', null, 'karmel'],
    ['C-CARAMELO', 'Bruno Silva', null, 'Caramelo'],
    ['C-MELISSA', 'Carla Dias', null, 'Melissa'],
    ['C-MEL-ANA', 'Ana Clara', '(16) 99111-1111', 'Mel'],
    ['C-MEL-FAB', 'Fabiana Souza', '(16) 99222-2222', 'Mel'],
    ['C-MEL-ZEL', 'Zélia Santos', '(16) 99333-3333', 'Mel'],
  ];
  for (const [code, tutor, phone, petName] of fixtures) {
    await db.query('INSERT INTO clients("Código","Nome","Celular") VALUES($1,$2,$3)', [code, tutor, phone]);
    await db.query("INSERT INTO pets(id,name,species,client_code) VALUES($1,$2,'Cão',$3)", [crypto.randomUUID(), petName, code]);
  }
});

after(async () => db?.close());

test('search ranks exact "Mel" matches first and returns all 67 results above old limit 50', async () => {
  await role('authenticated', staff);
  const results = await rpc('search_exam_document_candidates', ['mel', 500]);
  assert.equal(results.length, 67);

  // First 3 must be all exact "Mel" matches sorted by tutor
  assert.deepEqual(
    results.slice(0, 3).map((r) => [r.pet_name, r.client_name]),
    [
      ['Mel', 'Ana Clara'],
      ['Mel', 'Fabiana Souza'],
      ['Mel', 'Zélia Santos'],
    ],
  );
  // Prefix match next
  assert.equal(results[3].pet_name, 'Melissa');
  // Partial pet name matches next
  assert.deepEqual(
    results.slice(4, 6).map((r) => r.pet_name),
    ['Caramelo', 'karmel'],
  );
  // Tutor match ("mello") before vet_name matches ("Dra. Pamela")
  assert.equal(results[6].pet_name, 'Jade');
  assert.equal(results[7].last_vet_name, 'Dra. Pamela');
});

test('multi-word search matches pet + tutor and prioritizes exact pet token', async () => {
  await role('authenticated', staff);
  const results = await rpc('search_exam_document_candidates', ['mel fabiana', 500]);
  assert.equal(results.length, 1);
  assert.equal(results[0].pet_name, 'Mel');
  assert.equal(results[0].client_name, 'Fabiana Souza');
});

test('enforces membership and limit bounds up to 1000', async () => {
  await role('authenticated', outsider);
  await assert.rejects(rpc('search_exam_document_candidates', ['mel', 500]));

  await role('authenticated', staff);
  const overLimit = await rpc('search_exam_document_candidates', ['mel', 1001]);
  assert.deepEqual(overLimit, []);
});
