-- Improve composite exam_type evidence, multiline HopeLab table headers,
-- veterinary requester honorifics/aliases, and unique multi-token tutor matching
-- without weakening patient-pair uniqueness or clinical evidence guards.
BEGIN;

CREATE OR REPLACE FUNCTION public.exam_document_exam_type_evidence_matches(p_exam_type text,p_evidence jsonb,p_single_patient boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE literal_type text; sections text[]; required_sections text[]; parts text[];
BEGIN
  IF jsonb_typeof(p_evidence) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  literal_type:=public.normalize_exam_identity(regexp_replace(p_exam_type,'[[:punct:]]',' ','g'));
  IF literal_type='' THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_evidence) e
    WHERE e->>'field'='exam_type' AND e->>'page' ~ '^[1-9][0-9]*$'
      AND jsonb_typeof(e->'excerpt')='string'
      AND strpos(' '||public.normalize_exam_identity(regexp_replace(e->>'excerpt','[[:punct:]]',' ','g'))||' ',' '||literal_type||' ')>0) THEN RETURN true; END IF;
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
    IF cardinality(parts) BETWEEN 2 AND 6 AND NOT ''=ANY(parts) THEN
      RETURN COALESCE((SELECT bool_and(
        NULLIF(public.normalize_exam_identity(regexp_replace(part,'[[:punct:]]',' ','g')),'') IS NOT NULL
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_evidence) e
          WHERE e->>'field'='exam_type' AND e->>'page' ~ '^[1-9][0-9]*$' AND jsonb_typeof(e->'excerpt')='string'
            AND strpos(' '||public.normalize_exam_identity(regexp_replace(e->>'excerpt','[[:punct:]]',' ','g'))||' ',
              ' '||public.normalize_exam_identity(regexp_replace(part,'[[:punct:]]',' ','g'))||' ')>0)
      ) FROM unnest(parts) part),false);
    END IF;
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.exam_document_requester_header_matches(p_excerpt text,p_requester text,p_pet_name text,p_client_name text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE quote text:=public.normalize_exam_match_name(normalize(p_excerpt,NFKC));
  name text:=public.normalize_exam_match_name(normalize(p_requester,NFKC)); rows text[]; headers text[]; vals text[];
  pet_name text:=public.normalize_exam_match_name(normalize(p_pet_name,NFKC)); client_name text:=public.normalize_exam_match_name(normalize(p_client_name,NFKC));
  i integer; patient boolean:=false; guardian boolean:=false; collection boolean:=false; vet_name text; vet_values text;
  table_patient text; table_guardian text; guardian_columnar boolean:=false; identity record;
  header text; next_row text; combined_row text; extra_row text; combined_span integer; registration text[]; patient_values text[]; date_count integer; collection_value text;
  inline_date text[]; at integer; offset_at integer:=0; prefix text; next_char text;
BEGIN
  IF quote IS NULL OR name IS NULL OR name='' OR pet_name='' OR client_name='' OR length(quote)>1500 OR quote ~ '(laudante|radiologista|assinad[oa]|assinatura|signatario|liberad[oa][[:space:]]+por|\mrt\M|responsavel[[:space:]]+((pelo|do)[[:space:]]+laudo|tecnico))' THEN RETURN false; END IF;
  SELECT array_agg(line ORDER BY position) INTO rows FROM (
    SELECT regexp_replace(value,'^[[:space:]]+|[[:space:]]+$','','g') AS line,position
    FROM regexp_split_to_table(replace(normalize(p_excerpt,NFKC),E'\r',''),E'\n') WITH ORDINALITY r(value,position)
  ) r WHERE line<>'';
  IF cardinality(rows)>1 THEN
    FOR i IN 1..cardinality(rows)-1 LOOP
      SELECT array_agg(public.normalize_exam_match_name(value) ORDER BY position) INTO headers
        FROM unnest(regexp_split_to_array(rows[i],E'[ \\t]{2,}|\\t+')) WITH ORDINALITY c(value,position);
      SELECT array_agg(public.normalize_exam_match_name(value) ORDER BY position) INTO vals
        FROM unnest(regexp_split_to_array(rows[i+1],E'[ \\t]{2,}|\\t+')) WITH ORDINALITY c(value,position);
      header:=public.normalize_exam_match_name(rows[i]); next_row:=public.normalize_exam_match_name(rows[i+1]);
      IF header ~ '^clinica[[:space:]]+veterinaria[[:space:]]+medic[oa][[:space:]]+veterinari[oa][[:space:]]+crmv$' THEN
        IF cardinality(headers)=3 AND cardinality(vals)=3 AND NOT ''=ANY(vals) THEN vet_name:=vals[2];
        ELSE
          registration:=regexp_match(next_row,'^(.*?)[[:space:]]+((?:[a-z]{2}[[:space:]]*[-/]?[[:space:]]*[0-9]{3,8}|[0-9]{3,8}[[:space:]]*[-/]?[[:space:]]*[a-z]{2})|[0-9]{3,8})$');
          IF registration IS NOT NULL THEN vet_values:=registration[1]; END IF;
        END IF;
      END IF;
      IF header ~ '^(paciente|pet|animal|nome do paciente)[[:space:]]+idade[[:space:]]+sexo$' THEN
        IF cardinality(headers)=3 AND cardinality(vals)=3 AND NOT ''=ANY(vals) AND vals[1] ~ '[[:alpha:]]' THEN table_patient:=vals[1];
        ELSE
          patient_values:=regexp_match(next_row,'^(.+?)[[:space:]]+[0-9]+(?:[.,][0-9]+)?[[:space:]]*(?:a|m|d|anos?|meses?|dias?)[[:space:]]+(?:femea|macho|f|m)$');
          IF patient_values IS NOT NULL AND patient_values[1] ~ '[[:alpha:]]' THEN table_patient:=patient_values[1]; END IF;
        END IF;
      END IF;
      IF header ~ '^(responsavel|tutora?)[[:space:]]+raca[[:space:]]+data[[:space:]]+((da|de)[[:space:]]+)?coleta$' THEN
        combined_row:=next_row; combined_span:=1;
        SELECT count(*),min(m[1]) INTO date_count,collection_value FROM regexp_matches(combined_row,'([0-9]{1,2}[./-][0-9]{1,2}[./-][0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})','g') m;
        WHILE date_count=0 AND i+combined_span+1<=cardinality(rows) AND combined_span<4 LOOP
          extra_row:=public.normalize_exam_match_name(rows[i+1+combined_span]);
          EXIT WHEN extra_row ~ '^(clinica[[:space:]]+veterinaria|paciente|pet|animal|nome[[:space:]]+do[[:space:]]+paciente|responsavel|tutora?|liberado[[:space:]]+por|assinatura)';
          combined_row:=combined_row||' '||extra_row;
          combined_span:=combined_span+1;
          SELECT count(*),min(m[1]) INTO date_count,collection_value FROM regexp_matches(combined_row,'([0-9]{1,2}[./-][0-9]{1,2}[./-][0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})','g') m;
        END LOOP;
        IF date_count=1 AND right(combined_row,length(collection_value))=collection_value AND left(combined_row,length(combined_row)-length(collection_value)) ~ '[[:alpha:]]' THEN
          guardian_columnar:=combined_span=1 AND cardinality(headers)=3 AND cardinality(vals)=3 AND NOT ''=ANY(vals);
          table_guardian:=CASE WHEN guardian_columnar THEN vals[1] ELSE trim(left(combined_row,length(combined_row)-length(collection_value))) END;
          collection:=public.exam_document_header_date_valid(collection_value);
        END IF;
      END IF;
    END LOOP;
  END IF;
  FOR identity IN SELECT * FROM (VALUES
    ('patient',pet_name,'\m(paciente|pet|animal|nome[[:space:]]+do[[:space:]]+paciente)[[:space:]]*[:=-][[:space:]]*$'),
    ('guardian',client_name,'\m(responsavel|tutora?)[[:space:]]*[:=-][[:space:]]*$')) AS identity(kind,value,label) LOOP
    offset_at:=0;
    LOOP
      at:=strpos(substr(quote,offset_at+1),identity.value); EXIT WHEN at=0;
      at:=at+offset_at; prefix:=substr(quote,1,at-1); next_char:=substr(quote,at+length(identity.value),1);
      IF prefix ~ identity.label AND (next_char='' OR next_char !~ '[[:alnum:]]') THEN
        IF identity.kind='patient' THEN patient:=true; ELSE guardian:=true; END IF; EXIT;
      END IF;
      offset_at:=at;
    END LOOP;
  END LOOP;
  IF table_patient IS NOT NULL THEN patient:=table_patient=pet_name; END IF;
  IF table_guardian IS NOT NULL THEN guardian:=CASE WHEN guardian_columnar THEN table_guardian=client_name
    ELSE left(table_guardian,length(client_name)+1)=client_name||' ' AND substr(table_guardian,length(client_name)+1) ~ '[[:alpha:]]' END; END IF;
  inline_date:=regexp_match(quote,'\m(?:data[[:space:]]+(?:(?:da|de)[[:space:]]+)?)?coleta[[:space:]]*[:=-][[:space:]]*([0-9]{1,2}[./-][0-9]{1,2}[./-][0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})\M');
  collection:=collection OR (inline_date IS NOT NULL AND public.exam_document_header_date_valid(inline_date[1]));
  IF NOT (patient AND guardian AND collection) THEN RETURN false; END IF;
  IF vet_name IS NOT NULL THEN RETURN vet_name=name; END IF;
  IF vet_values IS NOT NULL THEN RETURN right(vet_values,length(name)+1)=' '||name AND left(vet_values,length(vet_values)-length(name)) ~ '[[:alpha:]]'; END IF;
  offset_at:=0;
  LOOP
    at:=strpos(substr(quote,offset_at+1),name); IF at=0 THEN RETURN false; END IF;
    at:=at+offset_at; prefix:=substr(quote,1,at-1); next_char:=substr(quote,at+length(name),1);
    IF prefix ~ '(^|[^[:alnum:]])medic[oa][[:space:]]+veterinari[oa][[:space:]]*[:=-]?[[:space:]]*((dr[[:space:]]*\([[:space:]]*a[[:space:]]*\)[.]?[[:space:]]*|m[.][[:space:]]*v(?:[.][[:space:]]*|[[:space:]]+)|(dr|dra|doutor|doutora|m[[:space:]]+v|mv)[.]?[[:space:]]+))?$'
      AND (next_char='' OR next_char !~ '[[:alnum:]]') THEN RETURN true; END IF;
    offset_at:=at;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_exam_vet_name(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT trim(regexp_replace(
    public.normalize_exam_match_name(COALESCE(p_value,'')),
    '^(?:dr[[:space:]]*\([[:space:]]*a[[:space:]]*\)[.]?[[:space:]]*|m[.][[:space:]]*v(?:[.][[:space:]]*|[[:space:]]+)|(?:dr|dra|doutor|doutora|m[[:space:]]+v|mv)[.]?[[:space:]]+)',
    '',
    'i'
  ));
$$;

CREATE OR REPLACE FUNCTION public.exam_document_requester_evidence_matches(p_excerpt text,p_requester text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE quote text:=public.normalize_exam_match_name(p_excerpt); name text:=public.normalize_exam_match_name(p_requester);
  at integer; offset_at integer:=0; prefix text; next_char text;
BEGIN
  IF name='' THEN RETURN false; END IF;
  LOOP
    at:=strpos(substr(quote,offset_at+1),name); IF at=0 THEN RETURN false; END IF;
    at:=at+offset_at; prefix:=substr(quote,1,at-1); next_char:=substr(quote,at+length(name),1);
    IF prefix ~ '(^|[^[:alnum:]])(solicitante|requisitante|solicitad[oa][[:space:]]+por)[[:space:]]*[:=-]?[[:space:]]*((dr[[:space:]]*\([[:space:]]*a[[:space:]]*\)[.]?[[:space:]]*|m[.][[:space:]]*v(?:[.][[:space:]]*|[[:space:]]+)|(dr|dra|doutor|doutora|m[[:space:]]+v|mv)[.]?[[:space:]]+))?$'
      AND (next_char='' OR next_char !~ '[[:alnum:]]') THEN RETURN true; END IF;
    offset_at:=at;
  END LOOP;
END;
$$;

DO $patch$
DECLARE definition text; marker text; replacement text;
BEGIN
  definition:=pg_get_functiondef('public.auto_link_exam_document(uuid,jsonb)'::regprocedure);
  marker:=$old$AND (public.normalize_exam_match_name(c."Nome")=tutor_key
        OR (strpos(tutor_key,' ')=0 AND split_part(public.normalize_exam_match_name(c."Nome"),' ',1)=tutor_key))$old$;
  IF (length(definition)-length(replace(definition,marker,'')))/length(marker)<>1 THEN
    RAISE EXCEPTION 'Contrato de matching no vínculo automático mudou; revisão obrigatória';
  END IF;
  replacement:=$new$AND (public.normalize_exam_match_name(c."Nome")=tutor_key
        OR (strpos(tutor_key,' ')=0 AND split_part(public.normalize_exam_match_name(c."Nome"),' ',1)=tutor_key)
        OR (strpos(tutor_key,' ')>0 AND left(public.normalize_exam_match_name(c."Nome"),length(tutor_key)+1)=tutor_key||' ')
        OR (tutor_key ~ '^[^ ]+ [^ ]+.* [a-z]$' AND left(public.normalize_exam_match_name(c."Nome"),length(tutor_key))=tutor_key))$new$;
  EXECUTE replace(definition,marker,replacement);

  definition:=pg_get_functiondef('public.apply_exam_document_link(uuid,uuid,uuid[],bigint,jsonb,uuid,text)'::regprocedure);
  marker:=$old$WHEN public.normalize_exam_match_name(COALESCE(p_confirmed->>'client_name',p_confirmed->>'tutor_name'))=public.normalize_exam_match_name(v_client->>'Nome')
          THEN 'exact_full_name' ELSE 'unique_first_name' END$old$;
  IF (length(definition)-length(replace(definition,marker,'')))/length(marker)<>1 THEN
    RAISE EXCEPTION 'Contrato de auditoria do vínculo mudou; revisão obrigatória';
  END IF;
  replacement:=$new$WHEN public.normalize_exam_match_name(COALESCE(p_confirmed->>'client_name',p_confirmed->>'tutor_name'))=public.normalize_exam_match_name(v_client->>'Nome')
          THEN 'exact_full_name'
        WHEN strpos(public.normalize_exam_match_name(COALESCE(p_confirmed->>'client_name',p_confirmed->>'tutor_name')),' ')=0
          THEN 'unique_first_name'
        ELSE 'unique_tutor_prefix' END$new$;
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
    ('cdd2e119-4f4d-4741-a244-2ff619b40d93'::uuid, ARRAY['Pamela Brenda Décio', 'Pamela Brenda Decio Barros de Souza', 'Pamela Brenda Décio Barros de Souza']),
    ('61dd6736-0a73-4def-90f9-9b50a457682b'::uuid, ARRAY['Thatiane'])
) AS extra(id, aliases)
WHERE v.id = extra.id AND v.ativo;

COMMIT;
