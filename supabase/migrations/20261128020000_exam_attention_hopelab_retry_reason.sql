BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

-- Keep the canonical row when a receipt and a document describe the same failure.
DO $patch$
DECLARE
  definition text;
  rule record;
BEGIN
  SELECT pg_get_functiondef('public.get_exam_intake_exam_failures(integer,integer,timestamptz,uuid)'::regprocedure)
    INTO STRICT definition;
  IF to_regclass('public.exam_intake_source_retry') IS NULL
    OR strpos(definition,'clinical_result_link_requires_review')=0 THEN
    RAISE EXCEPTION 'HopeLab retry tracking and the result link queue are required';
  END IF;
  FOR rule IN SELECT * FROM (VALUES
    ($old$src.channel,original.pending_hopelab_original$old$,
     $new$src.channel,original.pending_hopelab_original,original.hopelab_failure_reason$new$),
    ($old$AS pending_hopelab_original) original$old$,
     $new$AS pending_hopelab_original,
      CASE WHEN src.hopelab_result_link AND d.file_status='failed' AND d.deletion_state IS NULL
        AND src.received_at<=now()-interval '10 minutes' THEN (
          SELECT retry.reason_code FROM public.exam_intake_source_retry retry
          WHERE retry.document_id=d.id
            AND retry.reason_code IN ('hopelab_portal_returned_html','hopelab_pdf_invalid_response')
        ) END AS hopelab_failure_reason) original$new$),
    ($old$OR original.pending_hopelab_original OR ($old$,
     $new$OR original.pending_hopelab_original OR original.hopelab_failure_reason IS NOT NULL OR ($new$),
    ($old$CASE WHEN pending_hopelab_original THEN 'hopelab_original_pending'$old$,
     $new$CASE WHEN hopelab_failure_reason IS NOT NULL THEN hopelab_failure_reason
           WHEN pending_hopelab_original THEN 'hopelab_original_pending'$new$)
  ) AS rules(old_text,new_text) LOOP
    IF (length(definition)-length(replace(definition,rule.old_text,'')))/length(rule.old_text)<>1 THEN
      RAISE EXCEPTION 'Unexpected attention query rule: %',left(rule.old_text,80);
    END IF;
    definition:=replace(definition,rule.old_text,rule.new_text);
  END LOOP;
  EXECUTE definition;
END $patch$;
COMMIT;
