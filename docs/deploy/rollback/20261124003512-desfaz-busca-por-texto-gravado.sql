-- Desfaz a 20261124003512. A busca por texto volta a montar o catálogo inteiro (3,6 s com 10 mil estabelecimentos) e, com a
-- prontidão invalidada, a fazer a conta de cada um. Nada se perde: o texto gravado sai da visão do catálogo.
-- Depois: `select public.brizu_reavaliar_prontidao(2000);` até devolver 0.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'desfaz 3512: o trecho esperado não está uma vez em %', _funcao USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

CREATE OR REPLACE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _data date DEFAULT NULL::date, _cursor text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
  v_tamanho integer;
  v_salto integer;
  v_c jsonb;
  -- os filtros desta busca (o cursor só serve para a busca que o gerou)
  v_filtros text := md5(jsonb_build_array(_query, _state, _city, _neighborhood, _service, _availability, _data)::text);
  v_c_b boolean;
  v_c_u boolean;
  v_c_n text;
  v_c_id uuid;
BEGIN
  -- Pré-filtro de UF que DESCE pela barreira da view (security_barrier): igualdade de texto
  -- (operador leakproof) contra um valor pronto. Lista as grafias cuja maiúscula é a UF pedida (só
  -- letras A-Z: "DF" -> DF, Df, dF, df); o filtro original upper(state) = UF continua valendo depois.
  -- UF fora de A-Z: sem pré-filtro (fica só o filtro original, mais lento, mesmo resultado).
  v_uf := nullif(upper(btrim(left(coalesce(_state, ''), 2))), '');
  IF v_uf ~ '^[A-Z]{1,2}$' THEN
    SELECT array_agg(DISTINCT g) INTO v_ufs
      FROM (SELECT a || b AS g
              FROM unnest(ARRAY[substr(v_uf, 1, 1), lower(substr(v_uf, 1, 1))]) a
             CROSS JOIN unnest(CASE WHEN length(v_uf) = 2
                                    THEN ARRAY[substr(v_uf, 2, 1), lower(substr(v_uf, 2, 1))]
                                    ELSE ARRAY[''] END) b) x;
  END IF;
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  v_tamanho := least(48, greatest(1, coalesce(_page_size, 24)));
  v_salto := greatest(0, coalesce(_page, 0)) * v_tamanho;
  -- Cursor (20261124003150): base64url de ["t1", agendamento desligado, não reivindicada, nome, id, filtros]
  IF _cursor IS NOT NULL THEN
    BEGIN
      IF length(_cursor) > 1000 THEN
        RAISE EXCEPTION 'cursor longo';
      END IF;
      v_c := convert_from(decode(translate(_cursor, '-_', '+/') || repeat('=', (4 - length(_cursor) % 4) % 4),
                                 'base64'), 'UTF8')::jsonb;
      IF jsonb_typeof(v_c) IS DISTINCT FROM 'array' OR jsonb_array_length(v_c) <> 6
         OR v_c->>0 IS DISTINCT FROM 't1' OR v_c->>5 IS DISTINCT FROM v_filtros THEN
        RAISE EXCEPTION 'cursor de outra forma';
      END IF;
      v_c_b := (v_c->>1)::boolean;
      v_c_u := (v_c->>2)::boolean;
      v_c_n := v_c->>3;
      v_c_id := (v_c->>4)::uuid;
      IF v_c_b IS NULL OR v_c_u IS NULL OR v_c_n IS NULL OR v_c_id IS NULL THEN
        RAISE EXCEPTION 'cursor incompleto';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'cursor_invalido' USING ERRCODE = '22023';
    END;
    v_salto := 0;
  END IF;
  RETURN (
  WITH args AS (
    SELECT
      private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
      greatest(0, coalesce(_page, 0)) AS page
  ), filtered AS (
    SELECT profile.*
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      -- texto livre sem acento nem caixa dos dois lados (nome, endereço, bairro, cidade, UF,
      -- serviços e ramos); não desce pela barreira: o custo é o de antes (R58)
      to_tsvector(
        'simple',
        coalesce(private.brizu_normalizar_busca(
          coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
          coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
          coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
          public.brizu_ramos_texto(profile.ramos)
        ), '')
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (args.service IS NULL
           OR private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), keyed AS (
    -- a chave da ordem, a mesma da paginação por número e do cursor
    SELECT filtered.*,
      NOT coalesce(filtered.booking_enabled, false) AS k_b,
      coalesce(filtered.claim_state = 'UNCLAIMED', false) AS k_u,
      coalesce(filtered.name, '') AS k_n
    FROM filtered
  ), paged AS (
    SELECT fatia.*,
      row_number() OVER (ORDER BY fatia.k_b, fatia.k_u, fatia.k_n, fatia.profile_id) AS k_pos
    FROM (
      SELECT keyed.*
      FROM keyed
      WHERE v_c_id IS NULL
         OR (keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id) > (v_c_b, v_c_u, v_c_n, v_c_id)
      ORDER BY keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id
      OFFSET v_salto
      -- uma linha a mais diz se há página seguinte
      LIMIT v_tamanho + 1
    ) fatia
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)
                                          - ARRAY['cidade_busca', 'bairro_busca', 'k_b', 'k_u', 'k_n', 'k_pos']
                                        ORDER BY paged.k_pos)
                         FROM paged WHERE paged.k_pos <= v_tamanho), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', v_tamanho,
    'tem_mais', EXISTS (SELECT 1 FROM paged WHERE paged.k_pos > v_tamanho),
    'proximo_cursor', (
      SELECT rtrim(translate(encode(convert_to(
               jsonb_build_array('t1', paged.k_b, paged.k_u, paged.k_n, paged.profile_id, v_filtros)::text, 'UTF8'),
               'base64'), E'+/\n', '-_'), '=')
        FROM paged
       WHERE paged.k_pos = v_tamanho
         AND EXISTS (SELECT 1 FROM paged AS seguinte WHERE seguinte.k_pos > v_tamanho))
  ));
END;
$$;

DROP TRIGGER zz_texto_da_busca_inserir ON public.shops;
DROP TRIGGER zz_texto_da_busca_mudar ON public.shops;
DROP TRIGGER zz_texto_da_busca_inserir ON public.services;
DROP TRIGGER zz_texto_da_busca_mudar ON public.services;
DROP TRIGGER zz_texto_da_busca_apagar ON public.services;
DROP TRIGGER zz_texto_da_busca_esvaziar ON public.services;
DROP TRIGGER zz_texto_da_busca_inserir ON public.professionals;
DROP TRIGGER zz_texto_da_busca_mudar ON public.professionals;
DROP TRIGGER zz_texto_da_busca_apagar ON public.professionals;
DROP TRIGGER zz_texto_da_busca_esvaziar ON public.professionals;
DROP TRIGGER zz_texto_da_busca_inserir ON public.professional_services;
DROP TRIGGER zz_texto_da_busca_mudar ON public.professional_services;
DROP TRIGGER zz_texto_da_busca_apagar ON public.professional_services;
DROP TRIGGER zz_texto_da_busca_esvaziar ON public.professional_services;
DROP TRIGGER zz_texto_da_busca_inserir ON public.pre_registered_businesses;
DROP TRIGGER zz_texto_da_busca_mudar ON public.pre_registered_businesses;
DROP TRIGGER zz_texto_da_busca_apagar ON public.pre_registered_businesses;
DROP TRIGGER zz_texto_da_busca_esvaziar ON public.pre_registered_businesses;
DROP FUNCTION private.brizu_busca_texto_apos_inserir();
DROP FUNCTION private.brizu_busca_texto_apos_mudar();
DROP FUNCTION private.brizu_busca_texto_apos_apagar();
DROP FUNCTION private.brizu_busca_texto_apos_esvaziar();
DROP FUNCTION private.brizu_buscar_no_texto(tsquery, text);
DROP FUNCTION private.brizu_refazer_texto_da_busca(uuid[], uuid[]);
DROP TABLE private.brizu_busca_texto;

SELECT pg_temp.trocar('private.brizu_invalidar_prontidao()',
$de$SET refazer = true WHERE NOT refazer$de$,
$para$SET reavaliar_em = '-infinity' WHERE reavaliar_em > '-infinity'$para$);
SELECT pg_temp.trocar('private.brizu_prontidao_gravar(uuid)',
$de$reavaliar_em = c.prazo, refazer = false, calculado_em$de$,
$para$reavaliar_em = c.prazo, calculado_em$para$);
SELECT pg_temp.trocar('private.brizu_prontidao_gravar(uuid)',
$de$(pr.pronta, pr.reavaliar_em, pr.refazer) IS DISTINCT FROM (c.pronta, c.prazo, false)$de$,
$para$(pr.pronta, pr.reavaliar_em) IS DISTINCT FROM (c.pronta, c.prazo)$para$);
SELECT pg_temp.trocar('public.brizu_reavaliar_prontidao(integer)',
$de$WHERE pr.reavaliar_em <= pg_catalog.now() OR pr.refazer$de$,
$para$WHERE pr.reavaliar_em <= pg_catalog.now()$para$);
UPDATE private.brizu_prontidao_loja SET reavaliar_em = '-infinity' WHERE refazer;
ALTER TABLE private.brizu_prontidao_loja DROP COLUMN refazer;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
