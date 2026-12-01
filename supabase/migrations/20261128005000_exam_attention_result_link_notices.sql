-- Expose clinical link notices and unresolved HopeLab originals in the existing queue.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

CREATE TEMP TABLE exam_attention_link_acl_before ON COMMIT DROP AS
 SELECT oid,proowner,proacl FROM pg_proc
 WHERE oid='public.get_exam_intake_exam_failures(integer,integer,timestamptz,uuid)'::regprocedure;

DO $patch$
DECLARE
  definition text;
  rule record;
BEGIN
  SELECT pg_get_functiondef('public.get_exam_intake_exam_failures(integer,integer,timestamptz,uuid)'::regprocedure)
    INTO STRICT definition;
  IF strpos(definition, 'exam_intake_receipt_detail')=0 OR strpos(definition, 'unclassified_receipts_total')=0 THEN
    RAISE EXCEPTION 'Unexpected attention query contract; review before updating';
  END IF;

  FOR rule IN SELECT * FROM (VALUES
    ($old$src.received_at age_from,src.channel$old$,
     $new$src.received_at age_from,src.channel,original.pending_hopelab_original$new$),
    ($old$) source_pdf_candidate,$old$,
     $new$) source_pdf_candidate,
      bool_or(s.metadata->>'provider'='hopelab_link'
        AND s.metadata->>'source_kind'='download_link'
        AND s.metadata->'exam_candidate'='true'::jsonb
        AND s.metadata->>'link_sha256' ~ '^[a-f0-9]{64}$'
        AND s.attachment_id='hopelab-link:'||(s.metadata->>'link_sha256')) AS hopelab_result_link,$new$),
    ($old$    ) proof
    WHERE d.canonical_document_id IS NULL$old$,
     $new$    ) proof
    CROSS JOIN LATERAL (SELECT COALESCE(src.hopelab_result_link
      AND d.file_status='pending' AND d.staging_path IS NULL AND d.storage_path IS NULL
      AND d.deletion_state IS NULL
      AND src.received_at<=now()-interval '10 minutes',false) AS pending_hopelab_original) original
    WHERE d.canonical_document_id IS NULL$new$),
    ($old$AND (proof.clinical_confirmed OR ($old$,
     $new$AND (proof.clinical_confirmed OR original.pending_hopelab_original OR ($new$),
    ($old$CASE WHEN NOT clinical_confirmed AND processing_status IS DISTINCT FROM 'completed' THEN 'unreadable_file'$old$,
     $new$CASE WHEN pending_hopelab_original THEN 'hopelab_original_pending'
           WHEN NOT clinical_confirmed AND processing_status IS DISTINCT FROM 'completed' THEN 'unreadable_file'$new$),
    ($old$FROM candidates
    WHERE file_status='failed'$old$,
     $new$FROM candidates
    WHERE pending_hopelab_original OR file_status='failed'$new$),
    ($old$AND r.artifact_kind IN ('attachment','download_link')$old$,
     $new$AND (r.artifact_kind IN ('attachment','download_link') OR (
        r.artifact_kind='notice' AND r.attachment_id='audit-notice:metadata-only'
        AND r.reason_code='clinical_result_link_requires_review'
      ))$new$)
  ) AS rules(old_text,new_text) LOOP
    IF (length(definition)-length(replace(definition,rule.old_text,'')))/length(rule.old_text)<>1 THEN
      RAISE EXCEPTION 'Unexpected attention query rule: %',left(rule.old_text,80);
    END IF;
    definition:=replace(definition,rule.old_text,rule.new_text);
  END LOOP;

  EXECUTE definition;
END $patch$;

DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM exam_attention_link_acl_before) OR EXISTS (
    SELECT 1 FROM exam_attention_link_acl_before b JOIN pg_proc p ON p.oid=b.oid
    WHERE p.proowner IS DISTINCT FROM b.proowner OR p.proacl IS DISTINCT FROM b.proacl
  ) THEN RAISE EXCEPTION 'Unexpected attention query owner or permission change'; END IF;
END $$;
COMMIT;
