-- Support Seamaty dot-formatted dates (YYYY.MM.DD), accent-insensitive
-- composite exam types (up to 12 components), omitted-middle-name unique tutor
-- matching, and explicit vet documentary aliases observed in production.
BEGIN;

CREATE OR REPLACE FUNCTION public.exam_document_date_evidence_matches(p_excerpt text,p_date text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM regexp_matches(p_excerpt,'(?:^|[^[:alnum:]])([0-9]{4})([./-])([0-9]{1,2})\2([0-9]{1,2})(?:$|[^[:alnum:]])','g') m
      WHERE m[1]||'-'||lpad(m[3],2,'0')||'-'||lpad(m[4],2,'0')=p_date)
    OR EXISTS(SELECT 1 FROM regexp_matches(p_excerpt,'(?:^|[^[:alnum:]])([0-9]{1,2})([./-])([0-9]{1,2})\2([0-9]{4})(?:$|[^[:alnum:]])','g') m
      WHERE m[4]||'-'||lpad(m[3],2,'0')||'-'||lpad(m[1],2,'0')=p_date);
$$;

CREATE OR REPLACE FUNCTION public.exam_document_exam_type_evidence_matches(p_exam_type text,p_evidence jsonb,p_single_patient boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE literal_type text; sections text[]; required_sections text[]; parts text[];
BEGIN
  IF jsonb_typeof(p_evidence) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  literal_type:=public.normalize_exam_match_name(regexp_replace(p_exam_type,'[[:punct:]]',' ','g'));
  IF literal_type='' THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_evidence) e
    WHERE e->>'field'='exam_type' AND e->>'page' ~ '^[1-9][0-9]*$'
      AND jsonb_typeof(e->'excerpt')='string'
      AND strpos(' '||public.normalize_exam_match_name(regexp_replace(e->>'excerpt','[[:punct:]]',' ','g'))||' ',' '||literal_type||' ')>0) THEN RETURN true; END IF;
  IF p_single_patient IS DISTINCT FROM true THEN RETURN false; END IF;
  required_sections:=CASE public.normalize_exam_match_name(p_exam_type)
    WHEN 'hemograma' THEN ARRAY['eritrograma','leucograma','plaquetograma']
    WHEN 'hemograma + creatinina' THEN ARRAY['creatinina','eritrograma','leucograma','plaquetograma']
    WHEN 'hemograma + ureia' THEN ARRAY['eritrograma','leucograma','plaquetograma','ureia']
    WHEN 'hemograma + creatinina + ureia' THEN ARRAY['creatinina','eritrograma','leucograma','plaquetograma','ureia'] END;
  IF required_sections IS NOT NULL THEN
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_evidence) e
      WHERE e->>'field'='exam_type' AND (e->>'page' IS NULL OR e->>'page' !~ '^[1-9][0-9]*$'
        OR jsonb_typeof(e->'excerpt') IS DISTINCT FROM 'string' OR public.exam_document_exam_component_heading(e->>'excerpt') IS NULL)) THEN RETURN false; END IF;
    SELECT array_agg(DISTINCT public.exam_document_exam_component_heading(e->>'excerpt') ORDER BY public.exam_document_exam_component_heading(e->>'excerpt')) INTO sections
      FROM jsonb_array_elements(p_evidence) e
      WHERE e->>'field'='exam_type' AND e->>'page' ~ '^[1-9][0-9]*$' AND jsonb_typeof(e->'excerpt')='string';
    RETURN COALESCE(sections=required_sections,false);
  END IF;
  IF p_exam_type ~ '[[:space:]]\+[[:space:]]' THEN
    parts:=regexp_split_to_array(btrim(p_exam_type),'[[:space:]]\+[[:space:]]');
    IF cardinality(parts) BETWEEN 2 AND 12 AND NOT ''=ANY(parts) THEN
      RETURN COALESCE((SELECT bool_and(
        NULLIF(public.normalize_exam_match_name(regexp_replace(part,'[[:punct:]]',' ','g')),'') IS NOT NULL
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_evidence) e
          WHERE e->>'field'='exam_type' AND e->>'page' ~ '^[1-9][0-9]*$' AND jsonb_typeof(e->'excerpt')='string'
            AND strpos(' '||public.normalize_exam_match_name(regexp_replace(e->>'excerpt','[[:punct:]]',' ','g'))||' ',
              ' '||public.normalize_exam_match_name(regexp_replace(part,'[[:punct:]]',' ','g'))||' ')>0)
      ) FROM unnest(parts) part),false);
    END IF;
  END IF;
  RETURN false;
END;
$$;

DO $patch$
DECLARE definition text; marker text; replacement text;
BEGIN
  definition:=pg_get_functiondef('public.auto_link_exam_document(uuid,jsonb)'::regprocedure);
  marker:=$old$AND (public.normalize_exam_match_name(c."Nome")=tutor_key
        OR (strpos(tutor_key,' ')=0 AND split_part(public.normalize_exam_match_name(c."Nome"),' ',1)=tutor_key)
        OR (strpos(tutor_key,' ')>0 AND left(public.normalize_exam_match_name(c."Nome"),length(tutor_key)+1)=tutor_key||' ')
        OR (tutor_key ~ '^[^ ]+ [^ ]+.* [a-z]$' AND left(public.normalize_exam_match_name(c."Nome"),length(tutor_key))=tutor_key))$old$;
  IF (length(definition)-length(replace(definition,marker,'')))/length(marker)<>1 THEN
    RAISE EXCEPTION 'Contrato de matching no vínculo automático mudou; revisão obrigatória';
  END IF;
  replacement:=$new$AND (public.normalize_exam_match_name(c."Nome")=tutor_key
        OR (strpos(tutor_key,' ')=0 AND split_part(public.normalize_exam_match_name(c."Nome"),' ',1)=tutor_key)
        OR (strpos(tutor_key,' ')>0 AND (
          left(public.normalize_exam_match_name(c."Nome"),length(tutor_key)+1)=tutor_key||' '
          OR (split_part(public.normalize_exam_match_name(c."Nome"),' ',1)=split_part(tutor_key,' ',1)
            AND string_to_array(tutor_key,' ') <@ string_to_array(public.normalize_exam_match_name(c."Nome"),' '))
        ))
        OR (tutor_key ~ '^[^ ]+ [^ ]+.* [a-z]$' AND left(public.normalize_exam_match_name(c."Nome"),length(tutor_key))=tutor_key))$new$;
  EXECUTE replace(definition,marker,replacement);
END;
$patch$;

UPDATE public.veterinarios v
SET nome_laudo_aliases = (
  SELECT array_agg(DISTINCT alias ORDER BY alias)
  FROM unnest(COALESCE(v.nome_laudo_aliases, '{}'::text[]) || extra.aliases) alias
  WHERE NULLIF(trim(alias), '') IS NOT NULL
)
FROM (
  VALUES
    ('cdd2e119-4f4d-4741-a244-2ff619b40d93'::uuid, ARRAY['Pamela']),
    ('61dd6736-0a73-4def-90f9-9b50a457682b'::uuid, ARRAY['Thatiane Nascimento Martins'])
) AS extra(id, aliases)
WHERE v.id = extra.id AND v.ativo;

COMMIT;
