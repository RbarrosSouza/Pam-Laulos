BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

-- Store only strictly validated HopeLab result download URLs for failed/pending notices
-- so the team can open the exam in one click from desktop or mobile without exposing
-- arbitrary URLs or polluting exam_document_source metadata.
CREATE TABLE IF NOT EXISTS public.exam_hopelab_download_link (
  document_id uuid PRIMARY KEY REFERENCES public.exam_document(id) ON DELETE CASCADE,
  download_url text NOT NULL CHECK (download_url ~ '^https://hopelab\.exames\.vet\.br/laudos/download/[0-9]{1,10}/[0-9]{1,10}/[a-f0-9]{32}/[a-f0-9]{32}$'),
  link_sha256 text NOT NULL CHECK (link_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.exam_hopelab_download_link ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.exam_hopelab_download_link FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_exam_hopelab_download_link(
  p_document_id uuid,
  p_download_url text,
  p_link_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_url text;
  v_hash text;
BEGIN
  PERFORM public.require_exam_document_service();

  v_url := lower(trim(COALESCE(p_download_url, '')));
  v_hash := lower(trim(COALESCE(p_link_sha256, '')));

  IF v_url !~ '^https://hopelab\.exames\.vet\.br/laudos/download/[0-9]{1,10}/[0-9]{1,10}/[a-f0-9]{32}/[a-f0-9]{32}$'
     OR v_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Link HopeLab inválido' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.exam_document d
    JOIN public.exam_document_source s ON s.document_id = d.id
    WHERE d.id = p_document_id
      AND d.canonical_document_id IS NULL
      AND d.deletion_state IS NULL
      AND d.file_status <> 'saved'
      AND s.metadata->>'provider' = 'hopelab_link'
      AND s.metadata->>'link_sha256' = v_hash
  ) THEN
    RETURN jsonb_build_object('saved', false);
  END IF;

  INSERT INTO public.exam_hopelab_download_link(document_id, download_url, link_sha256)
  VALUES (p_document_id, v_url, v_hash)
  ON CONFLICT (document_id) DO UPDATE
    SET download_url = EXCLUDED.download_url,
        link_sha256 = EXCLUDED.link_sha256,
        updated_at = now();

  RETURN jsonb_build_object('saved', true, 'document_id', p_document_id);
END;
$$;

REVOKE ALL ON FUNCTION public.save_exam_hopelab_download_link(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_exam_hopelab_download_link(uuid, text, text) TO service_role;

-- Attach a manual PDF directly to an existing pending/failed exam origin (e.g. HopeLab link)
-- without bypassing sha256/size integrity, deduplication, or Drive staging leases.
CREATE OR REPLACE FUNCTION public.attach_exam_manual_upload(
  p_document_id uuid,
  p_actor uuid,
  p_file jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_doc public.exam_document;
  v_hash text;
  v_size bigint;
  v_name text;
BEGIN
  PERFORM public.require_exam_document_service();

  IF p_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.exam_document_member m
    WHERE m.user_id = p_actor AND m.active = true
  ) THEN
    RAISE EXCEPTION 'Usuário sem autorização para exames' USING ERRCODE = '42501';
  END IF;

  v_hash := lower(p_file->>'sha256');
  v_size := (p_file->>'size_bytes')::bigint;
  IF v_hash IS NULL OR v_hash !~ '^[a-f0-9]{64}$'
     OR v_size IS NULL OR v_size <= 0
     OR v_size > (SELECT max_file_bytes FROM public.exam_document_configuration) THEN
    RAISE EXCEPTION 'Hash/tamanho inválido ou arquivo excede limite' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_hash || ':' || v_size, 0));

  SELECT * INTO STRICT v_doc FROM public.exam_document WHERE id = p_document_id FOR NO KEY UPDATE;
  IF v_doc.canonical_document_id IS NOT NULL THEN
    SELECT * INTO STRICT v_doc FROM public.exam_document WHERE id = v_doc.canonical_document_id FOR NO KEY UPDATE;
  END IF;

  IF v_doc.deletion_state IS NOT NULL OR v_doc.identification_status = 'not_exam' THEN
    RAISE EXCEPTION 'Esta ficha não está disponível para anexação' USING ERRCODE = 'PT409';
  END IF;

  IF v_doc.file_status = 'saved' OR v_doc.sha256 IS NOT NULL THEN
    IF v_doc.sha256 = v_hash AND v_doc.size_bytes = v_size THEN
      RETURN jsonb_build_object(
        'document_id', v_doc.id,
        'already_saved', v_doc.file_status = 'saved',
        'upload_required', false,
        'claimed', false,
        'document', to_jsonb(v_doc)
      );
    END IF;
    RAISE EXCEPTION 'Esta ficha já possui outro PDF salvo' USING ERRCODE = 'PT409';
  END IF;

  v_name := NULLIF(left(regexp_replace(COALESCE(p_file->>'original_name', ''), '[[:cntrl:]]', '', 'g'), 200), '');

  INSERT INTO public.exam_document_source(document_id, channel, account_id, message_id, attachment_id, received_at, metadata)
  VALUES (
    v_doc.id,
    'manual',
    p_actor::text,
    'manual-attach:' || v_doc.id::text || ':' || v_hash,
    v_hash,
    now(),
    jsonb_build_object(
      'uploaded_by', p_actor,
      'attached_to_document_id', v_doc.id,
      'original_name', COALESCE(v_name, 'Laudo HopeLab.pdf'),
      'mime_type', 'application/pdf',
      'exam_candidate', true
    )
  )
  ON CONFLICT (channel, account_id, message_id, attachment_id) DO NOTHING;

  UPDATE public.exam_document
  SET file_status = 'pending',
      identification_status = 'unidentified',
      review_reason = NULL,
      original_name = CASE
        WHEN original_name IS NULL OR original_name IN ('Laudo Hopelab.pdf', 'Laudo HopeLab.pdf', 'PDF ausente')
          THEN COALESCE(v_name, original_name, 'Laudo HopeLab.pdf')
        ELSE original_name
      END,
      updated_at = now()
  WHERE id = v_doc.id;

  DELETE FROM public.exam_intake_source_retry WHERE document_id = v_doc.id;
  DELETE FROM public.exam_hopelab_download_link WHERE document_id = v_doc.id;

  RETURN public.stage_exam_document_file(
    v_doc.id,
    jsonb_build_object(
      'sha256', v_hash,
      'size_bytes', v_size,
      'staging_bucket', 'exam_documents_staging',
      'staging_path', v_doc.id::text || '/original.pdf'
    ),
    'manual:' || p_actor::text
  );
END;
$$;

REVOKE ALL ON FUNCTION public.attach_exam_manual_upload(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_exam_manual_upload(uuid, uuid, jsonb) TO service_role;

CREATE TEMP TABLE exam_attention_assisted_acl_before ON COMMIT DROP AS
  SELECT oid, proowner, proacl FROM pg_proc
  WHERE oid = 'public.get_exam_intake_exam_failures(integer,integer,timestamptz,uuid)'::regprocedure;

DO $patch$
DECLARE
  definition text;
  rule record;
BEGIN
  SELECT pg_get_functiondef('public.get_exam_intake_exam_failures(integer,integer,timestamptz,uuid)'::regprocedure)
    INTO STRICT definition;
  IF strpos(definition, 'hopelab_failure_reason') = 0 THEN
    RAISE EXCEPTION 'HopeLab failure reason patch is required before adding notice_subject';
  END IF;

  FOR rule IN SELECT * FROM (VALUES
    ($old$src.received_at age_from,src.channel,original.pending_hopelab_original,original.hopelab_failure_reason$old$,
     $new$src.received_at age_from,src.channel,src.notice_subject,hl.download_url hopelab_download_url,original.pending_hopelab_original,original.hopelab_failure_reason$new$),
    ($old$WHEN bool_or(s.channel='whatsapp') THEN 'whatsapp' ELSE 'email' END channel$old$,
     $new$WHEN bool_or(s.channel='whatsapp') THEN 'whatsapp' ELSE 'email' END channel,
      (array_agg(
        NULLIF(left(regexp_replace(trim(s.metadata->>'subject'), '[[:cntrl:]]', '', 'g'), 200), '')
        ORDER BY s.received_at, s.id
      ) FILTER (
        WHERE NULLIF(trim(s.metadata->>'subject'), '') IS NOT NULL
          AND s.metadata->>'subject' !~ '://'
      ))[1] AS notice_subject$new$),
    ($old$LEFT JOIN latest_review r ON r.document_id=d.id$old$,
     $new$LEFT JOIN latest_review r ON r.document_id=d.id
    LEFT JOIN public.exam_hopelab_download_link hl ON hl.document_id=d.id$new$),
    ($old$age_from
    FROM candidates$old$,
     $new$CASE WHEN NOT clinical_confirmed THEN notice_subject END notice_subject,
      CASE WHEN pending_hopelab_original OR hopelab_failure_reason IS NOT NULL THEN hopelab_download_url END hopelab_download_url,
      age_from
    FROM candidates$new$),
    ($old$r.reason_code reason,r.received_at age_from,'receipt'::text row_kind,r.position,r.sender$old$,
     $new$r.reason_code reason,NULL::text notice_subject,NULL::text hopelab_download_url,r.received_at age_from,'receipt'::text row_kind,r.position,r.sender$new$),
    ($old$SELECT document_id row_id,document_id,original_name,received_at,pet_name,client_name,exam_type,channel,issue_kind,status,reason,age_from,
      'document'::text row_kind,NULL::integer position,NULL::text sender FROM failures$old$,
     $new$SELECT document_id row_id,document_id,original_name,received_at,pet_name,client_name,exam_type,channel,issue_kind,status,reason,notice_subject,hopelab_download_url,age_from,
      'document'::text row_kind,NULL::integer position,NULL::text sender FROM failures$new$)
  ) AS rules(old_text, new_text) LOOP
    IF (length(definition) - length(replace(definition, rule.old_text, ''))) / length(rule.old_text) <> 1 THEN
      RAISE EXCEPTION 'Unexpected attention query rule: %', left(rule.old_text, 80);
    END IF;
    definition := replace(definition, rule.old_text, rule.new_text);
  END LOOP;

  EXECUTE definition;
END $patch$;

DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM exam_attention_assisted_acl_before) OR EXISTS (
    SELECT 1 FROM exam_attention_assisted_acl_before b JOIN pg_proc p ON p.oid = b.oid
    WHERE p.proowner IS DISTINCT FROM b.proowner OR p.proacl IS DISTINCT FROM b.proacl
  ) THEN
    RAISE EXCEPTION 'Unexpected attention query owner or permission change';
  END IF;
END $$;

COMMIT;
