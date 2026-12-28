-- Item 1.250: a busca por texto da vitrine levava 3,6 s com 10 mil estabelecimentos, e 28 s com a prontidão invalidada.
--
-- 1) private.brizu_busca_texto guarda o texto de cada perfil do catálogo, sem acento, com índice. É o mesmo texto que a
--    busca montava na hora (nome, endereço, bairro, cidade, UF, serviços e ramos), lido da própria visão do catálogo. Os
--    gatilhos o refazem na transação que muda estabelecimento, serviço, preço por profissional, equipe ou pré-cadastro, uma vez
--    por estabelecimento e por comando. Perfil fora do catálogo não tem linha.
-- 2) As duas buscas acham primeiro quem entra, a ordem e o total; só depois montam a linha inteira dos que vão na página.
-- 3) Invalidação geral da prontidão (migração, direitos dos planos): a linha fica marcada para refazer e o valor gravado
--    continua valendo até a rotina passar. Mudança num estabelecimento grava o dele na hora, como antes, e prazo que vence
--    sozinho continua com a conta exata. A reserva não lê o valor gravado.
-- Migração futura que mude o texto da visão do catálogo refaz a tabela (tests/unit/busca-por-texto.test.ts confere).
-- App desta versão antes ou depois. Rollback: docs/deploy/rollback/20261124003512-desfaz-busca-por-texto-gravado.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION '3512: o trecho esperado não está uma vez em %', _funcao USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- 3) a invalidação geral marca, sem jogar fora o que está gravado
ALTER TABLE private.brizu_prontidao_loja ADD COLUMN refazer boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN private.brizu_prontidao_loja.refazer IS
  'Invalidação geral: o valor gravado continua valendo até a rotina refazer (20261124003512).';
CREATE INDEX idx_brizu_prontidao_loja_refazer ON private.brizu_prontidao_loja (shop_id) WHERE refazer;
UPDATE private.brizu_prontidao_loja SET refazer = true, reavaliar_em = now() + interval '1 day' WHERE reavaliar_em = '-infinity';

SELECT pg_temp.trocar('private.brizu_invalidar_prontidao()',
$de$SET reavaliar_em = '-infinity' WHERE reavaliar_em > '-infinity'$de$,
$para$SET refazer = true WHERE NOT refazer$para$);
SELECT pg_temp.trocar('private.brizu_prontidao_gravar(uuid)',
$de$reavaliar_em = c.prazo, calculado_em$de$,
$para$reavaliar_em = c.prazo, refazer = false, calculado_em$para$);
SELECT pg_temp.trocar('private.brizu_prontidao_gravar(uuid)',
$de$(pr.pronta, pr.reavaliar_em) IS DISTINCT FROM (c.pronta, c.prazo)$de$,
$para$(pr.pronta, pr.reavaliar_em, pr.refazer) IS DISTINCT FROM (c.pronta, c.prazo, false)$para$);
SELECT pg_temp.trocar('public.brizu_reavaliar_prontidao(integer)',
$de$WHERE pr.reavaliar_em <= pg_catalog.now()$de$,
$para$WHERE pr.reavaliar_em <= pg_catalog.now() OR pr.refazer$para$);

-- 1) o texto gravado
CREATE TABLE private.brizu_busca_texto (
  perfil uuid PRIMARY KEY,
  shop_id uuid REFERENCES public.shops (id) ON DELETE CASCADE,
  pre_cadastro uuid REFERENCES public.pre_registered_businesses (id) ON DELETE CASCADE,
  texto tsvector NOT NULL,
  servicos text
);
COMMENT ON TABLE private.brizu_busca_texto IS
  'Texto da busca da vitrine por perfil do catálogo, sem acento (20261124003512). Só o que o catálogo já mostra; sem nome de profissional nem dado de cliente.';
ALTER TABLE private.brizu_busca_texto ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_busca_texto FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX brizu_busca_texto_texto ON private.brizu_busca_texto USING gin (texto);
CREATE INDEX brizu_busca_texto_shop ON private.brizu_busca_texto (shop_id);
CREATE INDEX brizu_busca_texto_pre ON private.brizu_busca_texto (pre_cadastro);

CREATE FUNCTION private.brizu_refazer_texto_da_busca(_lojas uuid[], _pre uuid[] DEFAULT '{}') RETURNS void
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
DECLARE
  v_perfil uuid;
BEGIN
  -- uma transação por vez em cada perfil, na mesma ordem: quem espera relê depois do COMMIT da outra
  FOR v_perfil IN SELECT DISTINCT u.id FROM unnest(_lojas || _pre) AS u(id) WHERE u.id IS NOT NULL ORDER BY u.id LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu_busca_texto:' || v_perfil, 0));
  END LOOP;
  DELETE FROM private.brizu_busca_texto AS b WHERE b.shop_id = ANY (_lojas) OR b.pre_cadastro = ANY (_pre);
  INSERT INTO private.brizu_busca_texto (perfil, shop_id, pre_cadastro, texto, servicos)
  SELECT p.profile_id, p.shop_id, p.pre_registration_id,
         pg_catalog.to_tsvector('simple', coalesce(private.brizu_normalizar_busca(
           coalesce(p.name, '') || ' ' || coalesce(p.address, '') || ' ' || coalesce(p.neighborhood, '') || ' ' ||
           coalesce(p.city, '') || ' ' || coalesce(p.state, '') || ' ' || coalesce(p.services::text, '') || ' ' ||
           public.brizu_ramos_texto(p.ramos)), '')),
         private.brizu_normalizar_busca(p.services::text)
    FROM public.barber_catalog_profiles_scoped AS p
   WHERE p.shop_id = ANY (_lojas) OR p.pre_registration_id = ANY (_pre)
  ON CONFLICT (perfil) DO UPDATE SET shop_id = EXCLUDED.shop_id, pre_cadastro = EXCLUDED.pre_cadastro,
                                     texto = EXCLUDED.texto, servicos = EXCLUDED.servicos;
END;
$$;
COMMENT ON FUNCTION private.brizu_refazer_texto_da_busca(uuid[], uuid[]) IS
  'Refaz o texto da busca dos estabelecimentos e pré-cadastros pedidos, a partir da visão do catálogo (20261124003512).';
REVOKE ALL ON FUNCTION private.brizu_refazer_texto_da_busca(uuid[], uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- só os perfis que casam; o anônimo a executa pela busca, que roda como quem chama
CREATE FUNCTION private.brizu_buscar_no_texto(_consulta tsquery, _servico text) RETURNS TABLE (perfil uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT b.perfil FROM private.brizu_busca_texto AS b
   WHERE (_consulta IS NULL OR b.texto OPERATOR(pg_catalog.@@) _consulta)
     AND (_servico IS NULL OR b.servicos LIKE '%' || _servico || '%')
$$;
COMMENT ON FUNCTION private.brizu_buscar_no_texto(tsquery, text) IS
  'Perfis do catálogo que casam com o texto e o serviço pedidos (20261124003512).';
REVOKE ALL ON FUNCTION private.brizu_buscar_no_texto(tsquery, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.brizu_buscar_no_texto(tsquery, text) TO anon, authenticated, service_role;

CREATE FUNCTION private.brizu_busca_texto_apos_inserir() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT n.id FROM nova AS n));
  ELSIF TG_TABLE_NAME = 'pre_registered_businesses' THEN
    PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT n.claimed_shop_id FROM nova AS n WHERE n.claimed_shop_id IS NOT NULL),
                                                 ARRAY(SELECT n.id FROM nova AS n));
  ELSE
    PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT DISTINCT n.shop_id FROM nova AS n));
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_busca_texto_apos_mudar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_lojas uuid[];
  v_pre uuid[] := '{}';
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    v_lojas := ARRAY(SELECT n.id FROM nova AS n JOIN velha AS v ON v.id = n.id
                      WHERE (n.name, n.address, n.city, n.state, n.ramos, n.marketplace_visible, n.claim_status, n.business_type)
                            IS DISTINCT FROM
                            (v.name, v.address, v.city, v.state, v.ramos, v.marketplace_visible, v.claim_status, v.business_type));
  ELSIF TG_TABLE_NAME = 'services' THEN
    v_lojas := ARRAY(SELECT x.shop_id FROM (
                       (SELECT n.id, n.shop_id, n.name, n.category, n.price, n.preco_tipo, n.duration_minutes, n.active, n.public_visible FROM nova AS n
                        EXCEPT
                        SELECT v.id, v.shop_id, v.name, v.category, v.price, v.preco_tipo, v.duration_minutes, v.active, v.public_visible FROM velha AS v)
                       UNION
                       (SELECT v.id, v.shop_id, v.name, v.category, v.price, v.preco_tipo, v.duration_minutes, v.active, v.public_visible FROM velha AS v
                        EXCEPT
                        SELECT n.id, n.shop_id, n.name, n.category, n.price, n.preco_tipo, n.duration_minutes, n.active, n.public_visible FROM nova AS n)) AS x);
  ELSIF TG_TABLE_NAME = 'pre_registered_businesses' THEN
    v_pre := ARRAY(SELECT n.id FROM nova AS n);
    v_lojas := ARRAY(SELECT n.claimed_shop_id FROM nova AS n WHERE n.claimed_shop_id IS NOT NULL
                     UNION SELECT v.claimed_shop_id FROM velha AS v WHERE v.claimed_shop_id IS NOT NULL);
  ELSE
    v_lojas := ARRAY(SELECT n.shop_id FROM nova AS n UNION SELECT v.shop_id FROM velha AS v);
  END IF;
  IF cardinality(v_lojas) > 0 OR cardinality(v_pre) > 0 THEN
    PERFORM private.brizu_refazer_texto_da_busca(v_lojas, v_pre);
  END IF;
  RETURN NULL;
END;
$$;

-- estabelecimento e pré-cadastro apagados levam a linha pela chave estrangeira
CREATE FUNCTION private.brizu_busca_texto_apos_apagar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF TG_TABLE_NAME = 'pre_registered_businesses' THEN
    PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT v.claimed_shop_id FROM velha AS v WHERE v.claimed_shop_id IS NOT NULL));
  ELSE
    PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT DISTINCT v.shop_id FROM velha AS v));
  END IF;
  RETURN NULL;
END;
$$;
-- TRUNCATE não diz que linhas saíram: refaz tudo
CREATE FUNCTION private.brizu_busca_texto_apos_esvaziar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_refazer_texto_da_busca(ARRAY(SELECT s.id FROM public.shops AS s),
                                               ARRAY(SELECT p.id FROM public.pre_registered_businesses AS p));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_busca_texto_apos_inserir() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_busca_texto_apos_mudar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_busca_texto_apos_apagar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_busca_texto_apos_esvaziar() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_texto_da_busca_inserir AFTER INSERT ON public.shops
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_inserir();
CREATE TRIGGER zz_texto_da_busca_mudar AFTER UPDATE ON public.shops
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_mudar();
CREATE TRIGGER zz_texto_da_busca_inserir AFTER INSERT ON public.services
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_inserir();
CREATE TRIGGER zz_texto_da_busca_mudar AFTER UPDATE ON public.services
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_mudar();
CREATE TRIGGER zz_texto_da_busca_apagar AFTER DELETE ON public.services
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_apagar();
CREATE TRIGGER zz_texto_da_busca_esvaziar AFTER TRUNCATE ON public.services
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_esvaziar();
CREATE TRIGGER zz_texto_da_busca_inserir AFTER INSERT ON public.professionals
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_inserir();
CREATE TRIGGER zz_texto_da_busca_mudar AFTER UPDATE ON public.professionals
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_mudar();
CREATE TRIGGER zz_texto_da_busca_apagar AFTER DELETE ON public.professionals
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_apagar();
CREATE TRIGGER zz_texto_da_busca_esvaziar AFTER TRUNCATE ON public.professionals
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_esvaziar();
CREATE TRIGGER zz_texto_da_busca_inserir AFTER INSERT ON public.professional_services
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_inserir();
CREATE TRIGGER zz_texto_da_busca_mudar AFTER UPDATE ON public.professional_services
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_mudar();
CREATE TRIGGER zz_texto_da_busca_apagar AFTER DELETE ON public.professional_services
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_apagar();
CREATE TRIGGER zz_texto_da_busca_esvaziar AFTER TRUNCATE ON public.professional_services
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_esvaziar();
CREATE TRIGGER zz_texto_da_busca_inserir AFTER INSERT ON public.pre_registered_businesses
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_inserir();
CREATE TRIGGER zz_texto_da_busca_mudar AFTER UPDATE ON public.pre_registered_businesses
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_mudar();
CREATE TRIGGER zz_texto_da_busca_apagar AFTER DELETE ON public.pre_registered_businesses
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_apagar();
CREATE TRIGGER zz_texto_da_busca_esvaziar AFTER TRUNCATE ON public.pre_registered_businesses
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_busca_texto_apos_esvaziar();

SELECT private.brizu_refazer_texto_da_busca(ARRAY(SELECT s.id FROM public.shops AS s),
                                            ARRAY(SELECT p.id FROM public.pre_registered_businesses AS p));

-- 2) as duas buscas em duas etapas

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
  -- 1ª etapa (20261124003512): texto e serviço saem do texto gravado; a visão só entrega o que ordena e filtra
  v_consulta tsquery := websearch_to_tsquery('simple', private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)));
  v_servico text := private.brizu_normalizar_busca(left(coalesce(_service, ''), 100));
  v_total integer;
  v_ids uuid[];
  v_chaves jsonb[];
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
  WITH args AS (
    SELECT
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service
  ), filtered AS (
    SELECT profile.profile_id, profile.shop_id, profile.name, profile.state, profile.cidade_busca, profile.bairro_busca,
      profile.claim_state, profile.booking_enabled
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (v_consulta IS NULL AND v_servico IS NULL
           OR profile.profile_id IN (SELECT b.perfil FROM private.brizu_buscar_no_texto(v_consulta, v_servico) AS b))
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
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
  SELECT (SELECT total FROM counted), array_agg(paged.profile_id ORDER BY paged.k_pos),
         array_agg(jsonb_build_array('t1', paged.k_b, paged.k_u, paged.k_n, paged.profile_id, v_filtros) ORDER BY paged.k_pos)
    INTO v_total, v_ids, v_chaves
    FROM paged;

  -- 2ª etapa: a linha inteira, com serviços e equipe, só para os da página
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(profile) - ARRAY['cidade_busca', 'bairro_busca']
                                        ORDER BY array_position(v_ids, profile.profile_id))
                         FROM public.barber_catalog_profiles_scoped AS profile
                        WHERE profile.profile_id = ANY (v_ids[:v_tamanho])), '[]'::jsonb),
    'total', v_total,
    'page', greatest(0, coalesce(_page, 0)),
    'page_size', v_tamanho,
    'tem_mais', coalesce(cardinality(v_ids), 0) > v_tamanho,
    'proximo_cursor', CASE WHEN cardinality(v_ids) > v_tamanho THEN
      rtrim(translate(encode(convert_to(v_chaves[v_tamanho]::text, 'UTF8'), 'base64'), E'+/\n', '-_'), '=') END);
END;
$$;

CREATE OR REPLACE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer, _data date DEFAULT NULL::date, _cursor text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
  v_lat double precision;
  v_lon double precision;
  v_raio integer;
  v_lat_min double precision;
  v_lat_max double precision;
  v_lon_min double precision;
  v_lon_max double precision;
  v_tamanho integer;
  v_salto integer;
  v_c jsonb;
  -- os filtros desta busca (o cursor só serve para a busca que o gerou)
  v_filtros text := md5(jsonb_build_array(_query, _state, _city, _neighborhood, _service, _availability,
                                           _latitude, _longitude, _radius_km, _data)::text);
  v_c_d double precision;
  v_c_b boolean;
  v_c_u boolean;
  v_c_n text;
  v_c_id uuid;
  -- 1ª etapa (20261124003512): texto e serviço saem do texto gravado; a visão só entrega o que ordena e filtra
  v_consulta tsquery := websearch_to_tsquery('simple', private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)));
  v_servico text := private.brizu_normalizar_busca(left(coalesce(_service, ''), 100));
  v_total integer;
  v_ids uuid[];
  v_chaves jsonb[];
  v_distancias double precision[];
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
  -- Caixa (lat/lon) que CONTÉM o círculo do raio, calculada AQUI em variáveis: a comparação de coluna
  -- com valor pronto usa operador leakproof e desce pela barreira da view até as tabelas (com os
  -- limites calculados dentro da consulta, a divisão e o cos não são leakproof e o filtro só rodava
  -- depois de montar o catálogo inteiro). 111.195 km por grau no raio 6371 km; a largura em longitude
  -- usa a latitude mais longe do equador da caixa, para nunca cortar um ponto que o haversine aceita.
  -- O haversine continua decidindo quem fica.
  v_lat := CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END;
  v_lon := CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END;
  v_raio := least(100, greatest(1, coalesce(_radius_km, 100)));
  IF v_lat IS NOT NULL AND v_lon IS NOT NULL THEN
    v_lat_min := v_lat - v_raio / 111.195;
    v_lat_max := v_lat + v_raio / 111.195;
    v_lon_min := v_lon - v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    v_lon_max := v_lon + v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    -- o círculo cruza ±180° ou chega perto do polo (ali o cos de 89° já não cobre o círculo): sem
    -- limite de longitude, só o de latitude
    IF v_lon_min < -180 OR v_lon_max > 180 OR abs(v_lat) + v_raio / 111.195 >= 89 THEN
      v_lon_min := -180;
      v_lon_max := 180;
    END IF;
  END IF;
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  v_tamanho := least(48, greatest(1, coalesce(_page_size, 24)));
  v_salto := greatest(0, coalesce(_page, 0)) * v_tamanho;
  -- Cursor (20261124003150): base64url de ["p1", distância (texto; Infinity sem coordenadas),
  -- agendamento desligado, não reivindicada, nome, id]
  IF _cursor IS NOT NULL THEN
    BEGIN
      IF length(_cursor) > 1000 THEN
        RAISE EXCEPTION 'cursor longo';
      END IF;
      v_c := convert_from(decode(translate(_cursor, '-_', '+/') || repeat('=', (4 - length(_cursor) % 4) % 4),
                                 'base64'), 'UTF8')::jsonb;
      IF jsonb_typeof(v_c) IS DISTINCT FROM 'array' OR jsonb_array_length(v_c) <> 7
         OR v_c->>0 IS DISTINCT FROM 'p1' OR v_c->>6 IS DISTINCT FROM v_filtros THEN
        RAISE EXCEPTION 'cursor de outra forma';
      END IF;
      v_c_d := (v_c->>1)::double precision;
      v_c_b := (v_c->>2)::boolean;
      v_c_u := (v_c->>3)::boolean;
      v_c_n := v_c->>4;
      v_c_id := (v_c->>5)::uuid;
      IF v_c_d IS NULL OR v_c_d = 'NaN'::double precision OR v_c_b IS NULL OR v_c_u IS NULL
         OR v_c_n IS NULL OR v_c_id IS NULL THEN
        RAISE EXCEPTION 'cursor incompleto';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'cursor_invalido' USING ERRCODE = '22023';
    END;
    v_salto := 0;
  END IF;
  WITH args AS (
    SELECT
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
      CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END AS latitude,
      CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END AS longitude,
      least(100, greatest(1, coalesce(_radius_km, 100))) AS radius_km
  ), with_distance AS (
    SELECT profile.profile_id, profile.shop_id, profile.name, profile.state, profile.cidade_busca, profile.bairro_busca,
      profile.claim_state, profile.booking_enabled,
      CASE
        WHEN args.latitude IS NULL OR args.longitude IS NULL
          OR profile.latitude IS NULL OR profile.longitude IS NULL THEN NULL::double precision
        ELSE 6371 * acos(least(1, greatest(-1,
          cos(radians(args.latitude)) * cos(radians(profile.latitude)) *
          cos(radians(profile.longitude) - radians(args.longitude)) +
          sin(radians(args.latitude)) * sin(radians(profile.latitude))
        )))
      END AS distance_km
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (v_consulta IS NULL AND v_servico IS NULL
           OR profile.profile_id IN (SELECT b.perfil FROM private.brizu_buscar_no_texto(v_consulta, v_servico) AS b))
      AND (v_lat_min IS NULL OR (
      profile.latitude BETWEEN v_lat_min AND v_lat_max
      AND profile.longitude BETWEEN v_lon_min AND v_lon_max
    ))
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
  ), filtered AS (
    SELECT profile.*
    FROM with_distance profile
    CROSS JOIN args
    WHERE (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (args.latitude IS NULL OR args.longitude IS NULL OR profile.distance_km <= args.radius_km)
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), keyed AS (
    -- a chave da ordem, a mesma da paginação por número e do cursor: com coordenadas, a distância
    -- primeiro (o filtro do raio já tirou quem não tem); sem, Infinity para todos (não ordena)
    SELECT filtered.*,
      coalesce(CASE WHEN args.latitude IS NOT NULL AND args.longitude IS NOT NULL
                    THEN filtered.distance_km END, 'Infinity'::double precision) AS k_d,
      NOT coalesce(filtered.booking_enabled, false) AS k_b,
      coalesce(filtered.claim_state = 'UNCLAIMED', false) AS k_u,
      coalesce(filtered.name, '') AS k_n
    FROM filtered
    CROSS JOIN args
  ), paged AS (
    SELECT fatia.*,
      row_number() OVER (ORDER BY fatia.k_d, fatia.k_b, fatia.k_u, fatia.k_n, fatia.profile_id) AS k_pos
    FROM (
      SELECT keyed.*
      FROM keyed
      WHERE v_c_id IS NULL
         OR (keyed.k_d, keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id) > (v_c_d, v_c_b, v_c_u, v_c_n, v_c_id)
      ORDER BY keyed.k_d, keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id
      OFFSET v_salto
      -- uma linha a mais diz se há página seguinte
      LIMIT v_tamanho + 1
    ) fatia
  )
  SELECT (SELECT total FROM counted), array_agg(paged.profile_id ORDER BY paged.k_pos),
         array_agg(jsonb_build_array('p1', paged.k_d::text, paged.k_b, paged.k_u, paged.k_n, paged.profile_id, v_filtros) ORDER BY paged.k_pos), array_agg(paged.distance_km ORDER BY paged.k_pos)
    INTO v_total, v_ids, v_chaves, v_distancias
    FROM paged;

  -- 2ª etapa: a linha inteira, com serviços e equipe, só para os da página
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(profile) - ARRAY['cidade_busca', 'bairro_busca'] || jsonb_build_object('distance_km', v_distancias[array_position(v_ids, profile.profile_id)])
                                        ORDER BY array_position(v_ids, profile.profile_id))
                         FROM public.barber_catalog_profiles_scoped AS profile
                        WHERE profile.profile_id = ANY (v_ids[:v_tamanho])), '[]'::jsonb),
    'total', v_total,
    'page', greatest(0, coalesce(_page, 0)),
    'page_size', v_tamanho,
    'tem_mais', coalesce(cardinality(v_ids), 0) > v_tamanho,
    'proximo_cursor', CASE WHEN cardinality(v_ids) > v_tamanho THEN
      rtrim(translate(encode(convert_to(v_chaves[v_tamanho]::text, 'UTF8'), 'base64'), E'+/\n', '-_'), '=') END);
END;
$$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
