-- Destaque patrocinado no marketplace: posição paga no topo por 7, 15 ou 30 dias, sem exigir assinatura. Nasce com a
-- VENDA DESLIGADA (não há cobrança online integrada): hoje só a plataforma concede, para testar e, no lançamento, para
-- ligar a venda quando houver público. Nenhum preço é gravado aqui: o número é da dona.
--
-- Regras:
--   * só perfil assumido (claim_status = 'claimed'), na vitrine e com ramo e cidade;
--   * um destaque por estabelecimento de cada vez;
--   * quem fica fora do ar (agenda pausada, mudou de cidade) segue dono do lugar até vencer ou a plataforma encerrar:
--     o que foi concedido ou pago não é tomado por outro;
--   * por cidade + ramo: no máximo `vagas` (3) aparecem ao mesmo tempo; até `max_participantes` (9) podem ter destaque
--     correndo; acima disso, "sem vaga";
--   * vencimento é lido na consulta (fim > agora): passou o prazo, sai do topo sozinho, sem rotina nem job;
--   * rodízio determinístico por hora: com N participantes e K vagas, na hora h (0..23, UTC) do dia d, o participante
--     de índice i (ordem de início) aparece se ((i - (d + h*K)) mod N) < K, e essa conta também é a posição dele.
--     Fixada a hora, em N dias seguidos o resto percorre 0..N-1 uma vez: cada um aparece em exatamente K dos N dias, em
--     cada posição uma vez, em TODAS as horas do dia (ninguém fica preso à madrugada).
--
-- A vitrine pública marca `marketplace_premium` para quem está no ar no rodízio (com `destaque_posicao`) OU tem
-- premium posto por fora ainda válido (sem posição, sem limite de vagas): ninguém perde o selo que já tinha. O que o
-- destaque grava nas colunas não conta como "por fora" (tem marca; vale o anterior), senão furaria o rodízio. As colunas
-- shops.marketplace_premium[_until] seguem sendo o registro da concessão, só graváveis pelo servidor. O que o destaque
-- grava ali fica MARCADO (brizu_destaque_marcas, com o valor anterior); qualquer escrita de fora apaga a marca. Só o
-- marcado é devolvido ao encerrar ou desfazer: valor posto por fora não é tocado.
-- DE PROPÓSITO: depois de uma escrita de fora (mesmo que mude só a data), quem escreveu passa a ser o dono das duas
-- colunas; o destaque não as reverte, nem que isso deixe marketplace_premium ligado. Esse valor é premium posto por
-- fora: se ainda válido, a vitrine o honra, mesmo depois de encerrado o destaque.
--
-- Ordem: banco antes do app. Rollback: docs/deploy/rollback/20261124003640-desfaz-destaque-patrocinado.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

-- 1) configuração, pacotes e concessões ----------------------------------------------------------------------------
CREATE TABLE private.brizu_destaque_config (
  unico boolean PRIMARY KEY DEFAULT true CHECK (unico),
  venda_ligada boolean NOT NULL DEFAULT false,
  vagas smallint NOT NULL DEFAULT 3 CHECK (vagas BETWEEN 1 AND 10),
  max_participantes smallint NOT NULL DEFAULT 9 CHECK (max_participantes BETWEEN 1 AND 100),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  CONSTRAINT destaque_config_vagas_cabem CHECK (max_participantes >= vagas)
);
INSERT INTO private.brizu_destaque_config DEFAULT VALUES;

CREATE TABLE private.brizu_destaque_pacotes (
  dias smallint PRIMARY KEY CHECK (dias IN (7, 15, 30)),
  preco_cents integer CHECK (preco_cents BETWEEN 1 AND 10000000)
);
INSERT INTO private.brizu_destaque_pacotes (dias) VALUES (7), (15), (30);

CREATE TABLE private.brizu_destaques (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- o grupo do rodízio é fotografado na concessão: quem muda de cidade depois não leva a vaga para outra
  uf text NOT NULL,
  city_slug text NOT NULL,
  ramo text NOT NULL,
  dias smallint NOT NULL REFERENCES private.brizu_destaque_pacotes (dias),
  inicio timestamptz NOT NULL,
  fim timestamptz NOT NULL,
  origem text NOT NULL CHECK (origem IN ('plataforma', 'compra')),
  referencia_pagamento text UNIQUE,
  preco_cents integer,
  criado_em timestamptz NOT NULL DEFAULT now(),
  criado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  encerrado_em timestamptz,
  encerrado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  motivo_encerramento text,
  CONSTRAINT destaque_prazo CHECK (fim > inicio),
  CONSTRAINT destaque_compra_tem_referencia CHECK ((origem = 'compra') = (referencia_pagamento IS NOT NULL))
);
CREATE INDEX brizu_destaques_grupo_idx ON private.brizu_destaques (uf, city_slug, ramo, fim) WHERE encerrado_em IS NULL;
CREATE INDEX brizu_destaques_loja_idx ON private.brizu_destaques (shop_id);

-- a marca de origem: existe enquanto as colunas da loja são as que o destaque gravou
CREATE TABLE private.brizu_destaque_marcas (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  destaque_id uuid NOT NULL REFERENCES private.brizu_destaques (id) ON DELETE CASCADE,
  anterior_premium boolean,
  anterior_ate timestamptz,
  marcado_em timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE private.brizu_destaque_marcas ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_destaque_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_destaque_pacotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_destaques ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_destaque_config, private.brizu_destaque_pacotes, private.brizu_destaques,
  private.brizu_destaque_marcas
  FROM PUBLIC, anon, authenticated, service_role;

-- escrita nas colunas por qualquer caminho tira a marca; a concessão marca de novo logo depois de gravar. Gravar e
-- marcar são a mesma transação (com a loja travada): se a marca falhar, a gravação também volta
CREATE FUNCTION private.brizu_destaque_premium_mudou() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM private.brizu_destaque_marcas m WHERE m.shop_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER brizu_destaque_premium_mudou
  AFTER UPDATE OF marketplace_premium, marketplace_premium_until ON public.shops
  FOR EACH ROW
  WHEN (OLD.marketplace_premium IS DISTINCT FROM NEW.marketplace_premium
        OR OLD.marketplace_premium_until IS DISTINCT FROM NEW.marketplace_premium_until)
  EXECUTE FUNCTION private.brizu_destaque_premium_mudou();
REVOKE ALL ON FUNCTION private.brizu_destaque_premium_mudou() FROM PUBLIC, anon, authenticated, service_role;

-- 2) quem pode estar no topo e o rodízio ----------------------------------------------------------------------------
-- as mesmas condições da vitrine (20261124003466) mais perfil assumido
CREATE FUNCTION private.brizu_destaque_elegivel(_shop_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.shops s
      LEFT JOIN private.brizu_prontidao_loja pr ON pr.shop_id = s.id
     WHERE s.id = _shop_id
       AND s.claim_status = 'claimed'
       AND s.marketplace_visible = true
       AND CASE WHEN pr.reavaliar_em > now() THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END
       AND NOT EXISTS (SELECT 1 FROM private.perfis_escondidos e WHERE e.shop_id = s.id))
$$;

-- o relógio entra por parâmetro para o rodízio e o vencimento serem provados em qualquer instante
CREATE FUNCTION private.brizu_destaques_em(_instante timestamptz)
RETURNS TABLE (destaque_id uuid, shop_id uuid, posicao integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH relogio AS (
    SELECT floor(extract(epoch FROM _instante) / 86400)::bigint AS dia,
           floor(extract(epoch FROM _instante) / 3600)::bigint % 24 AS hora
  ),
  correndo AS (
    SELECT d.id, d.shop_id,
           row_number() OVER (PARTITION BY d.uf, d.city_slug, d.ramo ORDER BY d.inicio, d.id) - 1 AS i,
           count(*) OVER (PARTITION BY d.uf, d.city_slug, d.ramo) AS n
      FROM private.brizu_destaques d
      JOIN public.shops s ON s.id = d.shop_id
     WHERE d.encerrado_em IS NULL AND d.inicio <= _instante AND d.fim > _instante
       AND upper(btrim(s.state)) = d.uf
       AND public.brizu_slug_cidade(s.city) = d.city_slug
       AND d.ramo = ANY (s.ramos)
       AND private.brizu_destaque_elegivel(s.id)
  ),
  posicionado AS (
    SELECT c.id, c.shop_id, (((c.i - (r.dia + r.hora * k.vagas)) % c.n) + c.n) % c.n AS posicao, k.vagas
      FROM correndo c CROSS JOIN relogio r CROSS JOIN private.brizu_destaque_config k
  )
  SELECT p.id, p.shop_id, p.posicao::integer FROM posicionado p WHERE p.posicao < p.vagas
$$;

-- o que a vitrine pública mostra agora (anon lê pela visão): só loja e posição
CREATE FUNCTION public.brizu_destaques_no_ar() RETURNS TABLE (shop_id uuid, posicao integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.shop_id, d.posicao FROM private.brizu_destaques_em(now()) d
$$;

CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops WITH (security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    NULL::jsonb AS branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    NULL::text AS phone,
    NULL::text AS whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    ((dq.posicao IS NOT NULL) OR COALESCE(
        CASE WHEN marca.shop_id IS NULL
             THEN shop.marketplace_premium
                  AND (shop.marketplace_premium_until IS NULL OR shop.marketplace_premium_until > now())
             ELSE marca.anterior_premium AND (marca.anterior_ate IS NULL OR marca.anterior_ate > now())
        END, false)) AS marketplace_premium,
    NULL::timestamp with time zone AS created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    public.brizu_slug_cidade(city) AS city_slug,
    booking_start_with_professional,
    dq.posicao AS destaque_posicao
   FROM (((public.shops shop
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = shop.id)))
     LEFT JOIN private.brizu_destaque_marcas marca ON ((marca.shop_id = shop.id)))
     LEFT JOIN public.brizu_destaques_no_ar() dq ON ((dq.shop_id = shop.id)))
  WHERE ((shop.marketplace_visible = true) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(shop.id) END AND (NOT (EXISTS ( SELECT 1
           FROM private.perfis_escondidos escondido
          WHERE (escondido.shop_id = shop.id)))));

CREATE OR REPLACE VIEW public.marketplace_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    phone,
    whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    city_slug,
    booking_start_with_professional,
    destaque_posicao
   FROM dz23_public_projection.marketplace_shops;

-- 3) conceder, comprar (venda ligada) e encerrar ---------------------------------------------------------------------
CREATE FUNCTION private.brizu_destaque_criar(_shop_id uuid, _ramo text, _dias integer, _origem text,
                                             _referencia text, _preco_cents integer, _ator uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_loja public.shops%ROWTYPE;
  v_uf text;
  v_cidade text;
  v_max integer;
  v_id uuid;
  v_fim timestamptz;
  v_antes boolean;
  v_antes_ate timestamptz;
BEGIN
  IF _dias IS NULL OR NOT EXISTS (SELECT 1 FROM private.brizu_destaque_pacotes p WHERE p.dias = _dias) THEN
    RAISE EXCEPTION USING MESSAGE = 'pacote_invalido';
  END IF;
  -- trava a loja: duas concessões ao mesmo tempo para ela fazem fila
  SELECT * INTO v_loja FROM public.shops s WHERE s.id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING MESSAGE = 'loja_indisponivel';
  END IF;
  IF v_loja.claim_status IS DISTINCT FROM 'claimed' THEN
    RAISE EXCEPTION USING MESSAGE = 'perfil_nao_assumido';
  END IF;
  IF NOT private.brizu_destaque_elegivel(_shop_id) THEN
    RAISE EXCEPTION USING MESSAGE = 'fora_da_vitrine';
  END IF;
  IF _ramo IS NULL OR NOT (_ramo = ANY (v_loja.ramos)) THEN
    RAISE EXCEPTION USING MESSAGE = 'ramo_invalido';
  END IF;
  v_uf := upper(btrim(coalesce(v_loja.state, '')));
  v_cidade := public.brizu_slug_cidade(v_loja.city);
  IF v_uf !~ '^[A-Z]{2}$' OR v_cidade = '' THEN
    RAISE EXCEPTION USING MESSAGE = 'sem_cidade';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques d
              WHERE d.shop_id = _shop_id AND d.encerrado_em IS NULL AND d.fim > now()) THEN
    RAISE EXCEPTION USING MESSAGE = 'ja_tem_destaque';
  END IF;
  -- disputa da vaga: quem chega junto no mesmo grupo faz fila e conta de novo
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_destaque|' || v_uf || '|' || v_cidade || '|' || _ramo, 0));
  SELECT k.max_participantes INTO v_max FROM private.brizu_destaque_config k;
  IF (SELECT count(*) FROM private.brizu_destaques d
       WHERE d.uf = v_uf AND d.city_slug = v_cidade AND d.ramo = _ramo
         AND d.encerrado_em IS NULL AND d.fim > now()) >= v_max THEN
    RAISE EXCEPTION USING MESSAGE = 'sem_vaga';
  END IF;

  v_fim := now() + make_interval(days => _dias);
  INSERT INTO private.brizu_destaques (shop_id, uf, city_slug, ramo, dias, inicio, fim, origem, referencia_pagamento,
                                       preco_cents, criado_por)
  VALUES (_shop_id, v_uf, v_cidade, _ramo, _dias, now(), v_fim, _origem, _referencia, _preco_cents, _ator)
  RETURNING id INTO v_id;
  -- o que havia antes do primeiro destaque volta quando o destaque acaba
  SELECT m.anterior_premium, m.anterior_ate INTO v_antes, v_antes_ate
    FROM private.brizu_destaque_marcas m WHERE m.shop_id = _shop_id;
  IF NOT FOUND THEN
    v_antes := v_loja.marketplace_premium;
    v_antes_ate := v_loja.marketplace_premium_until;
  END IF;
  UPDATE public.shops SET marketplace_premium = true, marketplace_premium_until = v_fim WHERE id = _shop_id;
  INSERT INTO private.brizu_destaque_marcas (shop_id, destaque_id, anterior_premium, anterior_ate)
  VALUES (_shop_id, v_id, v_antes, v_antes_ate)
  ON CONFLICT (shop_id) DO UPDATE
    SET destaque_id = excluded.destaque_id, anterior_premium = excluded.anterior_premium,
        anterior_ate = excluded.anterior_ate, marcado_em = now();
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.brizu_destaque_conceder(_shop_id uuid, _ramo text, _dias integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := private.brizu_exige_super_admin();
  v_id uuid;
BEGIN
  v_id := private.brizu_destaque_criar(_shop_id, _ramo, _dias, 'plataforma', NULL, NULL, v_ator);
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('destaque.conceder', v_ator,
          jsonb_build_object('destaque_id', v_id, 'shop_id', _shop_id, 'ramo', _ramo, 'dias', _dias));
  RETURN v_id;
END;
$$;

-- Único caminho de uma compra: só o servidor, depois de o pagamento ser confirmado. Com a venda desligada, recusa.
-- A mesma referência de pagamento repetida (aviso reentregue) devolve o destaque já criado, sem criar outro.
-- COBRANÇA ONLINE TRAVADA. Pagamento confirmado que não ativa (sem vaga, venda desligada, fora da vitrine, já com
-- destaque) não deixaria registro, porque a recusa desfaz a transação. Enquanto não existir a fila de conciliação, a
-- trava abaixo responde "não" e nenhuma compra é aceita. Cobrança online e conciliação entram JUNTAS, na frente
-- "ligar a venda": a migração que criar a fila troca esta função. A concessão manual e o rodízio não passam por aqui.
-- A repetição de um pagamento devolve o mesmo id mesmo que o destaque já tenha acabado: não é "está no ar".
CREATE FUNCTION private.brizu_destaque_conciliacao_pronta() RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$ SELECT false $$;
REVOKE ALL ON FUNCTION private.brizu_destaque_conciliacao_pronta() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_destaque_ativar_compra(_shop_id uuid, _ramo text, _dias integer, _referencia text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ref text := btrim(coalesce(_referencia, ''));
  v_preco integer;
  v_ligada boolean;
  v_antigo private.brizu_destaques%ROWTYPE;
BEGIN
  IF NOT private.brizu_destaque_conciliacao_pronta() THEN
    RAISE EXCEPTION USING MESSAGE = 'cobranca_online_sem_conciliacao',
      HINT = 'A cobrança online do destaque só entra junto com a fila de conciliação de pagamentos.';
  END IF;
  IF length(v_ref) NOT BETWEEN 8 AND 200 THEN
    RAISE EXCEPTION USING MESSAGE = 'referencia_invalida';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_destaque_ref|' || v_ref, 0));
  SELECT * INTO v_antigo FROM private.brizu_destaques d WHERE d.referencia_pagamento = v_ref;
  IF FOUND THEN
    IF v_antigo.shop_id IS DISTINCT FROM _shop_id OR v_antigo.ramo IS DISTINCT FROM _ramo
       OR v_antigo.dias IS DISTINCT FROM _dias THEN
      RAISE EXCEPTION USING MESSAGE = 'referencia_reutilizada';
    END IF;
    RETURN v_antigo.id;
  END IF;
  SELECT k.venda_ligada INTO v_ligada FROM private.brizu_destaque_config k FOR SHARE;
  IF NOT v_ligada THEN
    RAISE EXCEPTION USING MESSAGE = 'venda_desligada';
  END IF;
  SELECT p.preco_cents INTO v_preco FROM private.brizu_destaque_pacotes p WHERE p.dias = _dias;
  IF v_preco IS NULL THEN
    RAISE EXCEPTION USING MESSAGE = 'sem_preco';
  END IF;
  RETURN private.brizu_destaque_criar(_shop_id, _ramo, _dias, 'compra', v_ref, v_preco, NULL);
END;
$$;

CREATE FUNCTION public.brizu_destaque_encerrar(_destaque_id uuid, _motivo text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := private.brizu_exige_super_admin();
  v_motivo text := btrim(coalesce(_motivo, ''));
  v_loja uuid;
  v_marca private.brizu_destaque_marcas%ROWTYPE;
BEGIN
  IF length(v_motivo) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION USING MESSAGE = 'motivo_invalido';
  END IF;
  -- mesma ordem de travas da concessão: primeiro a loja, depois o destaque
  SELECT s.id INTO v_loja FROM public.shops s
   WHERE s.id = (SELECT d.shop_id FROM private.brizu_destaques d WHERE d.id = _destaque_id)
     FOR UPDATE;
  UPDATE private.brizu_destaques d
     SET encerrado_em = now(), encerrado_por = v_ator, motivo_encerramento = v_motivo
   WHERE d.id = _destaque_id AND d.encerrado_em IS NULL AND d.fim > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION USING MESSAGE = 'destaque_indisponivel';
  END IF;
  -- sem marca, as colunas foram gravadas por fora: não se toca nelas
  SELECT * INTO v_marca FROM private.brizu_destaque_marcas m WHERE m.shop_id = v_loja;
  IF FOUND THEN
    -- o anterior que já venceu volta desligado, para não religar destaque antigo
    UPDATE public.shops SET marketplace_premium = v_marca.anterior_premium
                                                  AND coalesce(v_marca.anterior_ate > now(), true),
                            marketplace_premium_until = v_marca.anterior_ate
     WHERE id = v_loja;
    DELETE FROM private.brizu_destaque_marcas m WHERE m.shop_id = v_loja;
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('destaque.encerrar', v_ator, jsonb_build_object('destaque_id', _destaque_id, 'shop_id', v_loja));
END;
$$;

CREATE FUNCTION public.brizu_destaque_configurar(_venda_ligada boolean, _vagas integer, _max_participantes integer,
                                                 _preco_7 integer, _preco_15 integer, _preco_30 integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := private.brizu_exige_super_admin();
BEGIN
  IF _venda_ligada IS NULL OR _vagas IS NULL OR _max_participantes IS NULL
     OR _vagas NOT BETWEEN 1 AND 10 OR _max_participantes NOT BETWEEN _vagas AND 100 THEN
    RAISE EXCEPTION USING MESSAGE = 'vagas_invalidas';
  END IF;
  IF coalesce(_preco_7 NOT BETWEEN 1 AND 10000000, false) OR coalesce(_preco_15 NOT BETWEEN 1 AND 10000000, false)
     OR coalesce(_preco_30 NOT BETWEEN 1 AND 10000000, false) THEN
    RAISE EXCEPTION USING MESSAGE = 'preco_invalido';
  END IF;
  IF _venda_ligada AND (_preco_7 IS NULL OR _preco_15 IS NULL OR _preco_30 IS NULL) THEN
    RAISE EXCEPTION USING MESSAGE = 'sem_preco';
  END IF;
  UPDATE private.brizu_destaque_config
     SET venda_ligada = _venda_ligada, vagas = _vagas, max_participantes = _max_participantes,
         atualizado_em = now(), atualizado_por = v_ator;
  UPDATE private.brizu_destaque_pacotes p
     SET preco_cents = CASE p.dias WHEN 7 THEN _preco_7 WHEN 15 THEN _preco_15 ELSE _preco_30 END;
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('destaque.configurar', v_ator, jsonb_build_object(
    'venda_ligada', _venda_ligada, 'vagas', _vagas, 'max_participantes', _max_participantes,
    'preco_cents', jsonb_build_object('7', _preco_7, '15', _preco_15, '30', _preco_30)));
END;
$$;

-- 4) leituras ------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.brizu_destaque_painel() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := private.brizu_exige_super_admin();
BEGIN
  RETURN (
    WITH no_ar AS (SELECT * FROM private.brizu_destaques_em(now())),
    correndo AS (
      SELECT d.*, s.name AS nome, s.slug, n.posicao
        FROM private.brizu_destaques d
        JOIN public.shops s ON s.id = d.shop_id
        LEFT JOIN no_ar n ON n.destaque_id = d.id
       WHERE d.encerrado_em IS NULL AND d.fim > now()
    ),
    grupos AS (
      SELECT c.uf, c.city_slug, c.ramo, count(*) AS participantes,
             jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome, 'slug', c.slug, 'dias', c.dias, 'fim', c.fim,
                                          'origem', c.origem, 'posicao', c.posicao)
                       ORDER BY c.inicio, c.id) AS itens
        FROM correndo c
       GROUP BY c.uf, c.city_slug, c.ramo
    )
    SELECT jsonb_build_object(
      'venda_ligada', k.venda_ligada, 'vagas', k.vagas, 'max_participantes', k.max_participantes,
      'pacotes', (SELECT jsonb_agg(jsonb_build_object('dias', p.dias, 'preco_cents', p.preco_cents) ORDER BY p.dias)
                    FROM private.brizu_destaque_pacotes p),
      'grupos', coalesce((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.uf, g.city_slug, g.ramo) FROM grupos g), '[]'::jsonb))
      FROM private.brizu_destaque_config k);
END;
$$;

-- para a concessão manual: achar o estabelecimento pelo link e ver se pode ser destacado
CREATE FUNCTION public.brizu_destaque_buscar(_slug text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := private.brizu_exige_super_admin();
BEGIN
  RETURN (
    SELECT jsonb_build_object('shop_id', s.id, 'nome', s.name, 'ramos', to_jsonb(s.ramos), 'cidade', s.city,
                              'uf', s.state, 'assumido', s.claim_status = 'claimed',
                              'na_vitrine', private.brizu_destaque_elegivel(s.id))
      FROM public.shops s
     WHERE s.slug = lower(btrim(coalesce(_slug, '')))
     ORDER BY s.id
     LIMIT 1);
END;
$$;

-- o que a responsável vê: a situação do próprio destaque; preço só com a venda ligada
CREATE FUNCTION public.brizu_destaque_da_loja(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_shop_owner(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_responsavel';
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'venda_ligada', k.venda_ligada,
      'vagas', k.vagas,
      'assumido', s.claim_status = 'claimed',
      'na_vitrine', private.brizu_destaque_elegivel(s.id),
      'pacotes', CASE WHEN k.venda_ligada THEN
         (SELECT jsonb_agg(jsonb_build_object('dias', p.dias, 'preco_cents', p.preco_cents) ORDER BY p.dias)
            FROM private.brizu_destaque_pacotes p)
         ELSE NULL END,
      'ultimo_fim', (
        SELECT max(least(d.fim, coalesce(d.encerrado_em, d.fim))) FROM private.brizu_destaques d
         WHERE d.shop_id = s.id AND (d.fim <= now() OR d.encerrado_em IS NOT NULL)),
      'atual', (
        SELECT jsonb_build_object(
                 'fim', d.fim, 'ramo', d.ramo, 'cidade', s.city, 'uf', d.uf,
                 -- quem de fato reveza (as mesmas condições do rodízio), contando o próprio. O painel da plataforma
                 -- conta outra coisa de propósito: os LUGARES ocupados, inclusive de quem está fora do ar
                 'participantes', (SELECT count(*) FROM private.brizu_destaques o
                                     JOIN public.shops l ON l.id = o.shop_id
                                    WHERE o.uf = d.uf AND o.city_slug = d.city_slug AND o.ramo = d.ramo
                                      AND o.encerrado_em IS NULL AND o.fim > now()
                                      AND (o.id = d.id OR (upper(btrim(l.state)) = o.uf
                                           AND public.brizu_slug_cidade(l.city) = o.city_slug
                                           AND o.ramo = ANY (l.ramos)
                                           AND private.brizu_destaque_elegivel(l.id)))),
                 'no_ar', EXISTS (SELECT 1 FROM private.brizu_destaques_em(now()) n WHERE n.destaque_id = d.id),
                 'mudou_de_lugar', upper(btrim(coalesce(s.state, ''))) <> d.uf
                                   OR public.brizu_slug_cidade(s.city) <> d.city_slug
                                   OR NOT (d.ramo = ANY (s.ramos)))
          FROM private.brizu_destaques d
         WHERE d.shop_id = s.id AND d.encerrado_em IS NULL AND d.fim > now()
         ORDER BY d.inicio DESC
         LIMIT 1))
      FROM public.shops s CROSS JOIN private.brizu_destaque_config k
     WHERE s.id = _shop_id);
END;
$$;

-- 5) quem executa ----------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION private.brizu_destaque_elegivel(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_destaques_em(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_destaque_criar(uuid, text, integer, text, text, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_destaques_no_ar() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaques_no_ar() TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_destaque_conceder(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_conceder(uuid, text, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_destaque_ativar_compra(uuid, text, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_ativar_compra(uuid, text, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_destaque_encerrar(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_encerrar(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_destaque_configurar(boolean, integer, integer, integer, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_configurar(boolean, integer, integer, integer, integer, integer)
  TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_destaque_painel() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_painel() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_destaque_buscar(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_buscar(text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_destaque_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_destaque_da_loja(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
