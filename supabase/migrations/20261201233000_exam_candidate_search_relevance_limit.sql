-- Rank exact/prefix pet matches before partial/tutor/vet matches and raise limit up to 1000
-- so short queries like "mel" never get truncated by pets of Dra. Pamela or tutors named Mello.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

CREATE OR REPLACE FUNCTION public.search_exam_document_candidates(p_query text, p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_q text := trim(COALESCE(p_query, ''));
  v_norm text := public.normalize_exam_identity(v_q);
  v_like_q text := regexp_replace(v_q, '([%_\\])', '\\\1', 'g');
  v_like_norm text := regexp_replace(v_norm, '([%_\\])', '\\\1', 'g');
  v_tokens text[] := array_remove(regexp_split_to_array(v_norm, '\s+'), '');
  v_has_tokens boolean := COALESCE(array_length(v_tokens, 1), 0) >= 2;
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
  v_alt1 text := CASE
    WHEN lower(v_q) LIKE '%qui%' THEN replace(lower(v_q), 'qui', 'ki')
    WHEN lower(v_q) LIKE '%ki%' THEN replace(lower(v_q), 'ki', 'qui')
    ELSE NULL
  END;
  v_alt2 text := CASE
    WHEN lower(v_q) LIKE '%chi%' THEN replace(lower(v_q), 'chi', 'ki')
    WHEN lower(v_q) LIKE '%ki%' THEN replace(lower(v_q), 'ki', 'chi')
    WHEN lower(v_q) LIKE '%qui%' THEN replace(lower(v_q), 'qui', 'chi')
    ELSE NULL
  END;
  v_like_alt1 text := CASE WHEN v_alt1 IS NOT NULL THEN regexp_replace(v_alt1, '([%_\\])', '\\\1', 'g') ELSE NULL END;
  v_like_alt2 text := CASE WHEN v_alt2 IS NOT NULL THEN regexp_replace(v_alt2, '([%_\\])', '\\\1', 'g') ELSE NULL END;
BEGIN
  PERFORM public.require_exam_document_member();
  IF length(v_q) < 2 OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RETURN '[]'::jsonb;
  END IF;

  WITH matched AS (
    SELECT
      p.id AS pet_id,
      p.name AS pet_name,
      p.species,
      p.client_code,
      c."Nome" AS tutor_name,
      c."Nome" AS client_name,
      c."Celular" AS client_phone,
      c."Celular" AS tutor_phone,
      (
        SELECT ec.vet_name
        FROM public.exam_card ec
        WHERE ec.archived_at IS NULL
          AND (ec.pet_id = p.id OR (ec.pet_id IS NULL AND ec.client_code = p.client_code AND lower(ec.pet_name) = lower(p.name)))
          AND ec.vet_name IS NOT NULL
        ORDER BY ec.created_at DESC
        LIMIT 1
      ) AS last_vet_name,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', i.id, 'exam_card_id', i.exam_card_id, 'exam_type', i.exam_type, 'result_received', i.result_received))
        FROM public.exam_item i
        JOIN public.exam_card ec ON ec.id = i.exam_card_id
        WHERE ec.archived_at IS NULL
          AND (ec.pet_id = p.id OR (ec.pet_id IS NULL AND ec.client_code = p.client_code AND lower(ec.pet_name) = lower(p.name)))
      ), '[]') AS items,
      CASE
        WHEN p.code = v_q OR p.chip = v_q THEN 0
        WHEN lower(trim(COALESCE(p.name, ''))) = lower(v_q)
          OR public.normalize_exam_identity(p.name) = v_norm THEN 1
        WHEN v_has_tokens
          AND public.normalize_exam_identity(p.name) = v_tokens[1]
          AND NOT EXISTS (
            SELECT 1 FROM unnest(v_tokens) AS tk
            WHERE strpos(public.normalize_exam_identity(COALESCE(p.name, '') || ' ' || COALESCE(c."Nome", '')), tk) = 0
          ) THEN 2
        WHEN p.name ILIKE v_like_q || '%' ESCAPE '\'
          OR public.normalize_exam_identity(p.name) LIKE v_like_norm || '%' ESCAPE '\' THEN 3
        WHEN p.name ILIKE '%' || v_like_q || '%' ESCAPE '\'
          OR (v_like_alt1 IS NOT NULL AND p.name ILIKE '%' || v_like_alt1 || '%' ESCAPE '\')
          OR (v_like_alt2 IS NOT NULL AND p.name ILIKE '%' || v_like_alt2 || '%' ESCAPE '\') THEN 4
        WHEN v_has_tokens
          AND NOT EXISTS (
            SELECT 1 FROM unnest(v_tokens) AS tk
            WHERE strpos(public.normalize_exam_identity(COALESCE(p.name, '') || ' ' || COALESCE(c."Nome", '')), tk) = 0
          ) THEN 5
        WHEN c."Nome" ILIKE v_like_q || '%' ESCAPE '\'
          OR public.normalize_exam_identity(COALESCE(c."Nome", '')) LIKE v_like_norm || '%' ESCAPE '\' THEN 6
        WHEN c."Nome" ILIKE '%' || v_like_q || '%' ESCAPE '\'
          OR (v_like_alt1 IS NOT NULL AND c."Nome" ILIKE '%' || v_like_alt1 || '%' ESCAPE '\')
          OR c."Celular" ILIKE '%' || v_like_q || '%' ESCAPE '\'
          OR (length(v_digits) >= 4 AND regexp_replace(COALESCE(c."Celular", ''), '\D', '', 'g') LIKE '%' || v_digits || '%') THEN 7
        ELSE 8
      END AS relevance_rank
    FROM public.pets p
    LEFT JOIN public.clients c ON c."Código" = p.client_code
    WHERE
      p.name ILIKE '%' || v_like_q || '%' ESCAPE '\'
      OR (v_like_alt1 IS NOT NULL AND p.name ILIKE '%' || v_like_alt1 || '%' ESCAPE '\')
      OR (v_like_alt2 IS NOT NULL AND p.name ILIKE '%' || v_like_alt2 || '%' ESCAPE '\')
      OR c."Nome" ILIKE '%' || v_like_q || '%' ESCAPE '\'
      OR (v_like_alt1 IS NOT NULL AND c."Nome" ILIKE '%' || v_like_alt1 || '%' ESCAPE '\')
      OR c."Celular" ILIKE '%' || v_like_q || '%' ESCAPE '\'
      OR (length(v_digits) >= 4 AND regexp_replace(COALESCE(c."Celular", ''), '\D', '', 'g') LIKE '%' || v_digits || '%')
      OR p.code = v_q
      OR p.chip = v_q
      OR (
        v_has_tokens
        AND NOT EXISTS (
          SELECT 1 FROM unnest(v_tokens) AS tk
          WHERE strpos(public.normalize_exam_identity(COALESCE(p.name, '') || ' ' || COALESCE(c."Nome", '')), tk) = 0
        )
      )
      OR EXISTS (
        SELECT 1 FROM public.exam_card ec
        WHERE ec.archived_at IS NULL
          AND (ec.pet_id = p.id OR (ec.pet_id IS NULL AND ec.client_code = p.client_code AND lower(ec.pet_name) = lower(p.name)))
          AND ec.vet_name ILIKE '%' || v_like_q || '%' ESCAPE '\'
      )
  )
  SELECT COALESCE(jsonb_agg(row_json), '[]')
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'pet_id', pet_id,
      'pet_name', pet_name,
      'species', species,
      'client_code', client_code,
      'tutor_name', tutor_name,
      'client_name', client_name,
      'client_phone', client_phone,
      'tutor_phone', tutor_phone,
      'last_vet_name', last_vet_name,
      'items', items
    ) AS row_json
    FROM matched
    ORDER BY
      relevance_rank ASC,
      lower(COALESCE(pet_name, '')) ASC,
      lower(COALESCE(client_name, '')) ASC,
      pet_id ASC
    LIMIT p_limit
  ) ranked;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.search_exam_document_candidates(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_exam_document_candidates(text, integer) TO authenticated;

COMMIT;
