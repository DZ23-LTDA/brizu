-- G4 (parte 3): estabelecimento NÃO reivindicado (perfil de pré-cadastro que
-- ninguém assumiu) mostra só dados comerciais públicos, e qualquer pessoa pode
-- pedir a remoção dele (LGPD art. 18; o titular é atendido na hora).
--
-- 1. A projeção pública dz23_public_projection.barber_catalog_profiles (lida
--    por public.barber_catalog_profiles_scoped, pela busca search_barber_catalog,
--    pela página /<slug>, pelo sitemap e pelo JSON-LD) passa a entregar, no ramo
--    não reivindicado, SÓ: nome fantasia, endereço comercial (endereço, bairro,
--    cidade, UF) e ramo. Foto, descrição, serviços, horários, profissionais
--    (nomes: dado pessoal), formas de pagamento, comodidades, redes e
--    coordenadas saem nulos ou vazios. No banco, não só na tela: o anon lê a
--    visão direto pelo PostgREST. Mesmas colunas, mesma ordem, mesmos tipos.
--    O ramo reivindicado e o ramo de loja não mudam (cópia da 20261124002010).
--
-- 2. Pedido de remoção (public.catalog_removal_requests): gravado só pela
--    função brizu_pedir_remocao_do_catalogo (o service_role só lê a tabela; o
--    app põe o limite por IP; o banco, tetos por dia e por cidade). A função
--    tira o perfil da vitrine NA HORA (catalog_visible = false, a favor do
--    titular), grava removal_requested_at e o pedido; uma CHECK impede que o
--    perfil volte à vitrine com o pedido em vigor. Pedido repetido não duplica.
--    A equipe (super admin) resolve pela brizu_resolver_pedido_de_remocao:
--    manter fora ou restaurar, com quem, quando e motivo. Contato (só com
--    consentimento) e motivo apagados em 6 meses pela rotina
--    brizu-retencao-remocoes e a cada pedido; o pedido em si fica (prova).

BEGIN;

-- 1) projeção pública: ramo não reivindicado só com os dados comerciais
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE COALESCE(s.description, p.description)
        END AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '{}'::jsonb
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE ( SELECT (item.value ->> 'storage_path'::text)
                   FROM jsonb_array_elements(p.media) item(value)
                  WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
                 LIMIT 1)
        END AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.latitude, p.latitude)
        END AS latitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.longitude, p.longitude)
        END AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
    '[]'::jsonb AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos
   FROM (public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
UNION ALL
 SELECT s.id AS profile_id,
    NULL::uuid AS pre_registration_id,
    s.id AS shop_id,
    s.slug,
    s.name,
    s.description,
    s.address,
    NULL::text AS neighborhood,
    s.city,
    s.state,
    s.phone,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos
   FROM public.shops s
  WHERE ((s.marketplace_visible = true) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

-- 2) pedidos de remoção
-- O pedido é a prova de que o titular foi atendido: guarda o slug, a cidade e a
-- UF do perfil e sobrevive à exclusão do pré-cadastro (ON DELETE SET NULL).
-- Estados:
--   removido_da_vitrine     aberto; perfil não reivindicado fora da vitrine
--   registrado_para_equipe  aberto; perfil JÁ reivindicado: só registro, sem efeito
--   mantido_fora            resolvido pela equipe; perfil segue fora (em vigor)
--   restaurado              resolvido pela equipe; perfil voltou (motivo obrigatório)
--   arquivado               resolvido pela equipe; registro sem efeito encerrado
--   superado_por_reivindicacao  o estabelecimento reivindicou o perfil
CREATE TABLE public.catalog_removal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_registration_id uuid REFERENCES public.pre_registered_businesses (id) ON DELETE SET NULL,
  slug text NOT NULL,
  cidade text,
  uf text,
  motivo text,
  contato text,
  contato_consentido_em timestamptz,
  status text NOT NULL DEFAULT 'removido_da_vitrine'
    CHECK (status IN ('removido_da_vitrine', 'registrado_para_equipe', 'mantido_fora',
                      'restaurado', 'arquivado', 'superado_por_reivindicacao')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolvido_em timestamptz,
  resolvido_por uuid,
  resolucao_motivo text,
  CONSTRAINT catalog_removal_requests_motivo_curto
    CHECK (motivo IS NULL OR length(motivo) <= 500),
  CONSTRAINT catalog_removal_requests_contato_curto
    CHECK (contato IS NULL OR length(btrim(contato)) BETWEEN 5 AND 120),
  CONSTRAINT catalog_removal_requests_contato_com_consentimento
    CHECK ((contato IS NULL) = (contato_consentido_em IS NULL)),
  -- aberto não tem resolução; resolvido tem quando; a equipe deixa quem decidiu
  CONSTRAINT catalog_removal_requests_resolucao
    CHECK ((status IN ('removido_da_vitrine', 'registrado_para_equipe')) = (resolvido_em IS NULL)
           AND (status NOT IN ('mantido_fora', 'restaurado', 'arquivado') OR resolvido_por IS NOT NULL)),
  -- restaurar (voltar à vitrine) exige o motivo por escrito
  CONSTRAINT catalog_removal_requests_restaurar_com_motivo
    CHECK (status <> 'restaurado' OR length(btrim(coalesce(resolucao_motivo, ''))) BETWEEN 3 AND 500)
);

-- um pedido em vigor por perfil (repetir não duplica; encerrado, um pedido novo
-- pode ser feito)
CREATE UNIQUE INDEX catalog_removal_requests_um_por_perfil
  ON public.catalog_removal_requests (pre_registration_id)
  WHERE status IN ('removido_da_vitrine', 'registrado_para_equipe', 'mantido_fora');
CREATE INDEX catalog_removal_requests_por_data
  ON public.catalog_removal_requests (created_at);
-- a retenção acha o que vence sem varrer a tabela
CREATE INDEX catalog_removal_requests_contato_por_aceite
  ON public.catalog_removal_requests (contato_consentido_em) WHERE contato IS NOT NULL;
CREATE INDEX catalog_removal_requests_motivo_por_data
  ON public.catalog_removal_requests (created_at) WHERE motivo IS NOT NULL;

-- Só leitura para o servidor (lista da plataforma). Gravar, mudar e apagar: só
-- pelas funções SECURITY DEFINER abaixo (limites, consentimento, retenção e
-- trilha da resolução ficam no banco).
ALTER TABLE public.catalog_removal_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_removal_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.catalog_removal_requests TO service_role;

COMMENT ON TABLE public.catalog_removal_requests IS
  'Pedidos de remoção de estabelecimento do catálogo (G4, LGPD art. 18). Não reivindicado: sai da vitrine na hora. Reivindicado: só registro para a equipe. Contato opcional com consentimento e motivo: 6 meses. service_role só lê; grava pelas funções brizu_pedir_remocao_do_catalogo e brizu_resolver_pedido_de_remocao.';

-- O banco garante: com pedido de remoção em vigor, o perfil não volta à vitrine
-- (nem pela revisão do catálogo). Voltar só pela resolução "restaurar" ou pela
-- reivindicação (gatilho abaixo), que limpam removal_requested_at e deixam a
-- trilha no pedido. Perfis que já tinham pedido de remoção marcado saem da
-- vitrine antes (a favor do titular).
UPDATE public.pre_registered_businesses
   SET catalog_visible = false, seo_indexable = false
 WHERE removal_requested_at IS NOT NULL AND catalog_visible;
-- NOT VALID e depois VALIDATE: a varredura da validação não pega a trava
-- exclusiva da tabela (a vitrine segue lendo durante o deploy)
ALTER TABLE public.pre_registered_businesses
  ADD CONSTRAINT pre_registered_businesses_remocao_fora_da_vitrine
  CHECK (removal_requested_at IS NULL OR NOT catalog_visible) NOT VALID;
ALTER TABLE public.pre_registered_businesses
  VALIDATE CONSTRAINT pre_registered_businesses_remocao_fora_da_vitrine;

-- Reivindicação vence a remoção anônima: quando o perfil ganha loja
-- (claimed_shop_id), o pedido em vigor é encerrado como superado, a marca de
-- remoção sai e o perfil volta à vitrine se a revisão do catálogo o aprova.
-- Loja reivindicada nunca fica fora da vitrine por um pedido anônimo (a corrida
-- pedido x reivindicação termina sempre com o perfil do dono à mostra).
CREATE OR REPLACE FUNCTION public.brizu_reivindicacao_supera_remocao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NEW.claimed_shop_id IS NOT NULL AND OLD.claimed_shop_id IS NULL
     AND NEW.removal_requested_at IS NOT NULL THEN
    NEW.removal_requested_at := NULL;
    IF NEW.catalog_classification = 'READY_FOR_CATALOG'
       AND NEW.provenance_status = 'APPROVED'
       AND NEW.status NOT IN ('INVALID', 'DUPLICATE', 'OPTED_OUT', 'SUSPENDED') THEN
      NEW.catalog_visible := true;
    END IF;
    UPDATE public.catalog_removal_requests
       -- uma decisão anterior da equipe (mantido_fora) fica na trilha
       SET status = 'superado_por_reivindicacao', resolvido_em = coalesce(resolvido_em, now()),
           resolvido_por = coalesce(resolvido_por, NEW.claimed_by),
           resolucao_motivo = left(coalesce(resolucao_motivo || '; ', '')
                                   || 'perfil reivindicado pelo estabelecimento', 500)
     WHERE pre_registration_id = NEW.id
       AND status IN ('removido_da_vitrine', 'mantido_fora');
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_reivindicacao_supera_remocao() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER brizu_reivindicacao_supera_remocao
  BEFORE UPDATE OF claimed_shop_id ON public.pre_registered_businesses
  FOR EACH ROW EXECUTE FUNCTION public.brizu_reivindicacao_supera_remocao();

-- Retenção: contato e motivo do pedido saem em 6 meses; o pedido fica (prova).
-- Também apaga os baldes do limite desta rota (chave 'remocao-catalogo:<hash do
-- IP e do dia>') com mais de 2 dias: o limite usa janela de 1 h e a chave muda
-- por dia. Baldes de outras rotas não são tocados.
DROP FUNCTION IF EXISTS public.brizu_aplicar_retencao_remocoes();
CREATE FUNCTION public.brizu_aplicar_retencao_remocoes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _contatos integer;
  _motivos integer;
  _baldes integer;
BEGIN
  UPDATE public.catalog_removal_requests
     SET contato = NULL, contato_consentido_em = NULL
   WHERE contato IS NOT NULL
     AND contato_consentido_em < now() - interval '6 months';
  GET DIAGNOSTICS _contatos = ROW_COUNT;
  UPDATE public.catalog_removal_requests
     SET motivo = NULL
   WHERE motivo IS NOT NULL
     AND created_at < now() - interval '6 months';
  GET DIAGNOSTICS _motivos = ROW_COUNT;
  DELETE FROM public.rate_limit_buckets
   WHERE key LIKE 'remocao-catalogo:%'
     AND updated_at < now() - interval '2 days';
  GET DIAGNOSTICS _baldes = ROW_COUNT;
  RETURN jsonb_build_object(
    'contatos_apagados', _contatos,
    'motivos_apagados', _motivos,
    'baldes_apagados', _baldes
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_aplicar_retencao_remocoes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aplicar_retencao_remocoes() TO service_role;

-- Pede a remoção. Perfil NÃO reivindicado: sai da vitrine na hora. Perfil já
-- reivindicado: o pedido só fica registrado para a equipe, sem efeito
-- automático. Devolve {id, efeito: 'removido' | 'registrado'} (o mesmo pedido,
-- se já havia um em vigor). Códigos: 22023 contato sem consentimento; P0001
-- 'perfil_nao_encontrado', 'limite_global' (contra remoção em massa: mais de
-- 300 pedidos novos no dia ou mais de 20 na mesma cidade; a tela oferece o
-- e-mail) ou 'retencao_falhou'.
DROP FUNCTION IF EXISTS public.brizu_pedir_remocao_do_catalogo(text, text, text, boolean);
CREATE FUNCTION public.brizu_pedir_remocao_do_catalogo(
  _slug text,
  _motivo text,
  _contato text,
  _consentimento boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _contato_limpo text := nullif(btrim(coalesce(_contato, '')), '');
  _motivo_limpo text := nullif(btrim(coalesce(_motivo, '')), '');
  _perfil record;
  _vigente record;
  _id uuid;
BEGIN
  IF _contato_limpo IS NOT NULL AND coalesce(_consentimento, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'contato sem consentimento' USING ERRCODE = '22023';
  END IF;

  -- um pedido por vez: os tetos contam de forma consistente
  PERFORM pg_advisory_xact_lock(hashtext('brizu_pedir_remocao_do_catalogo'));

  -- UMA regra só: aceita exatamente o pré-cadastro que a projeção pública
  -- mostra (a mesma que a busca anônima lê, publicado ou não), ou o que já
  -- saiu dela por pedido; o resto responde como slug inexistente. A igualdade
  -- "aparece na busca" = "a remoção aceita" é provada estado a estado em
  -- tests/sql/remocao-do-catalogo.sql (seção 12). O slug é único por vertical.
  -- A trava da linha serializa com a reivindicação.
  SELECT p.id, p.claimed_shop_id, p.city, p.state INTO _perfil
    FROM public.pre_registered_businesses p
   WHERE p.vertical = 'BARBER'
     AND p.slug = _slug
     AND (EXISTS (SELECT 1 FROM dz23_public_projection.barber_catalog_profiles v
                   WHERE v.pre_registration_id = p.id)
          OR p.removal_requested_at IS NOT NULL)
   FOR UPDATE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'perfil_nao_encontrado';
  END IF;

  -- antes de coletar contato novo, a retenção tem de funcionar (não depende só
  -- do pg_cron); sem contato não há dado pessoal novo e a rotina diária basta.
  -- Roda depois da trava do perfil: a ordem perfil -> pedido é a mesma da
  -- resolução e da reivindicação (sem deadlock).
  IF _contato_limpo IS NOT NULL THEN
    BEGIN
      PERFORM public.brizu_aplicar_retencao_remocoes();
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'retencao_falhou';
    END;
  END IF;

  -- pedido em vigor: devolve o mesmo (mesmo no teto); se o perfil é não
  -- reivindicado e o pedido o tirou, garante a ocultação
  SELECT id, status INTO _vigente FROM public.catalog_removal_requests
   WHERE pre_registration_id = _perfil.id
     AND status IN ('removido_da_vitrine', 'registrado_para_equipe', 'mantido_fora');
  IF FOUND THEN
    IF _perfil.claimed_shop_id IS NULL AND _vigente.status <> 'registrado_para_equipe' THEN
      UPDATE public.pre_registered_businesses
         SET catalog_visible = false,
             seo_indexable = false,
             removal_requested_at = coalesce(removal_requested_at, now())
       WHERE id = _perfil.id;
      RETURN jsonb_build_object('id', _vigente.id, 'efeito', 'removido');
    END IF;
    RETURN jsonb_build_object('id', _vigente.id, 'efeito',
      CASE WHEN _vigente.status = 'registrado_para_equipe' THEN 'registrado' ELSE 'removido' END);
  END IF;

  -- contra remoção em massa (o limite por IP fica no servidor). Registro sem
  -- efeito (perfil reivindicado) não conta: não tira ninguém da vitrine e não
  -- pode esgotar o teto de quem precisa remover.
  IF (SELECT count(*) FROM public.catalog_removal_requests
       WHERE created_at >= date_trunc('day', now())
         AND status <> 'registrado_para_equipe') >= 300
     OR (SELECT count(*) FROM public.catalog_removal_requests
          WHERE created_at >= date_trunc('day', now())
            AND status <> 'registrado_para_equipe'
            AND lower(cidade) IS NOT DISTINCT FROM lower(_perfil.city)
            AND upper(uf) IS NOT DISTINCT FROM upper(_perfil.state)) >= 20 THEN
    RAISE EXCEPTION 'limite_global';
  END IF;

  -- perfil já reivindicado: nunca sai da vitrine por este caminho; só registra
  IF _perfil.claimed_shop_id IS NOT NULL THEN
    INSERT INTO public.catalog_removal_requests (
      pre_registration_id, slug, cidade, uf, motivo, contato, contato_consentido_em, status
    ) VALUES (
      _perfil.id, _slug, _perfil.city, _perfil.state, left(_motivo_limpo, 500), _contato_limpo,
      CASE WHEN _contato_limpo IS NULL THEN NULL ELSE now() END, 'registrado_para_equipe'
    )
    RETURNING id INTO _id;
    RETURN jsonb_build_object('id', _id, 'efeito', 'registrado');
  END IF;

  -- não reivindicado, a favor do titular: sai da vitrine (e do sitemap e da busca) já
  UPDATE public.pre_registered_businesses
     SET catalog_visible = false,
         seo_indexable = false,
         removal_requested_at = coalesce(removal_requested_at, now())
   WHERE id = _perfil.id;

  INSERT INTO public.catalog_removal_requests (
    pre_registration_id, slug, cidade, uf, motivo, contato, contato_consentido_em
  ) VALUES (
    _perfil.id, _slug, _perfil.city, _perfil.state, left(_motivo_limpo, 500), _contato_limpo,
    CASE WHEN _contato_limpo IS NULL THEN NULL ELSE now() END
  )
  RETURNING id INTO _id;
  RETURN jsonb_build_object('id', _id, 'efeito', 'removido');
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_pedir_remocao_do_catalogo(text, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_remocao_do_catalogo(text, text, text, boolean)
  TO service_role;

-- Resolve um pedido (o servidor só chama depois de conferir o super admin e
-- passa quem decidiu). 'manter': pedido aberto de perfil removido vira
-- mantido_fora (segue fora); registro sem efeito vira arquivado. 'restaurar'
-- (pedido removido_da_vitrine ou mantido_fora; motivo obrigatório): devolve o
-- perfil à vitrine (fica fora do Google até nova revisão). A decisão vai para o
-- pedido e para platform_audit_log na MESMA transação. Devolve o novo status.
-- Códigos P0001: 'pedido_nao_encontrado', 'pedido_ja_resolvido',
-- 'decisao_invalida', 'motivo_obrigatorio', 'perfil_apagado'.
CREATE OR REPLACE FUNCTION public.brizu_resolver_pedido_de_remocao(
  _pedido uuid,
  _decisao text,
  _motivo text,
  _ator uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _p record;
  _motivo_limpo text := nullif(btrim(coalesce(_motivo, '')), '');
  _novo text;
BEGIN
  IF _ator IS NULL OR _decisao IS NULL OR _decisao NOT IN ('manter', 'restaurar') THEN
    RAISE EXCEPTION 'decisao_invalida';
  END IF;
  -- mesma ordem de travas da reivindicação e do pedido: primeiro o perfil,
  -- depois o pedido (evita deadlock restaurar x reivindicar)
  PERFORM 1 FROM public.pre_registered_businesses
   WHERE id = (SELECT pre_registration_id FROM public.catalog_removal_requests WHERE id = _pedido)
   FOR UPDATE;
  SELECT * INTO _p FROM public.catalog_removal_requests WHERE id = _pedido FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pedido_nao_encontrado';
  END IF;

  IF _decisao = 'manter' THEN
    IF _p.status NOT IN ('removido_da_vitrine', 'registrado_para_equipe') THEN
      RAISE EXCEPTION 'pedido_ja_resolvido';
    END IF;
    _novo := CASE WHEN _p.status = 'registrado_para_equipe' THEN 'arquivado' ELSE 'mantido_fora' END;
    UPDATE public.catalog_removal_requests
       SET status = _novo, resolvido_em = now(), resolvido_por = _ator,
           resolucao_motivo = left(_motivo_limpo, 500)
     WHERE id = _pedido;
  ELSE
    IF _p.status NOT IN ('removido_da_vitrine', 'mantido_fora') THEN
      RAISE EXCEPTION 'pedido_ja_resolvido';
    END IF;
    IF _motivo_limpo IS NULL OR length(_motivo_limpo) < 3 THEN
      RAISE EXCEPTION 'motivo_obrigatorio';
    END IF;
    IF _p.pre_registration_id IS NULL THEN
      RAISE EXCEPTION 'perfil_apagado';
    END IF;
    -- volta à vitrine (a regra de visibilidade da tabela ainda vale)
    UPDATE public.pre_registered_businesses
       SET removal_requested_at = NULL, catalog_visible = true
     WHERE id = _p.pre_registration_id;
    _novo := 'restaurado';
    UPDATE public.catalog_removal_requests
       SET status = _novo, resolvido_em = now(), resolvido_por = _ator,
           resolucao_motivo = left(_motivo_limpo, 500)
     WHERE id = _pedido;
  END IF;

  INSERT INTO public.platform_audit_log (actor_id, action, reason, metadata)
  VALUES (_ator, 'catalogo_remocao_' || _decisao, _motivo_limpo,
          jsonb_build_object('pedido_id', _pedido, 'slug', _p.slug, 'status', _novo));
  RETURN _novo;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_resolver_pedido_de_remocao(uuid, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_resolver_pedido_de_remocao(uuid, text, text, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_agendar_retencao_remocoes()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_retencao_remocoes: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-retencao-remocoes') THEN
    PERFORM cron.unschedule('brizu-retencao-remocoes');
  END IF;
  PERFORM cron.schedule(
    'brizu-retencao-remocoes',
    '27 4 * * *',
    'SELECT public.brizu_aplicar_retencao_remocoes();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_retencao_remocoes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_retencao_remocoes() TO service_role;

DO $agenda$
BEGIN
  IF public.brizu_agendar_retencao_remocoes() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-retencao-remocoes não ficou agendada';
  END IF;
END $agenda$;

-- ── 7. a rota nova /remover é de primeiro nível: o link "remover" fica
-- reservado (mesma lista de src/lib/slugs-reservados.ts; o teste
-- tests/unit/link-curto.test.ts confere que as duas são iguais). Padrão da
-- 20261124001590: confere antes, NOT VALID + VALIDATE nas lojas, e a mesma
-- regra copiada para o pré-cadastro (NOT VALID).
-- Espera curta pela trava: com a tabela ocupada, o deploy falha rápido (e se
-- repete) em vez de ficar pendurado bloqueando escrita. A trava das lojas e dos
-- pré-cadastros vem ANTES da conferência, para nenhum link "remover" entrar
-- entre a conferência e a constraint. O VALIDATE só lê as lojas.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.shops, public.pre_registered_businesses IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shops WHERE lower(btrim(slug)) = 'remover') THEN
    RAISE EXCEPTION 'brizu_catalogo_nao_reivindicado: há empresa com o link "remover"; renomeie antes desta migração';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pre_registered_businesses WHERE lower(btrim(slug)) = 'remover') THEN
    RAISE EXCEPTION 'brizu_catalogo_nao_reivindicado: há pré-cadastro com o link "remover"; renomeie antes desta migração';
  END IF;
END $$;

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_slug_nao_reservado;
ALTER TABLE public.shops ADD CONSTRAINT shops_slug_nao_reservado CHECK (
  slug IS NULL OR NOT (lower(btrim(slug)) = ANY (ARRAY[
    'admin',
    'agendar',
    'agendamento',
    'ajuda',
    'api',
    'app',
    'ativar',
    'auth',
    'b',
    'barbearia',
    'blog',
    'buscar',
    'checkin',
    'checkout',
    'comecar',
    'configurar',
    'conta',
    'contato',
    'escolher-contexto',
    'esteticas',
    'excluir-conta',
    'faq',
    'funcionalidades',
    'index',
    'lgpd',
    'login',
    'planos',
    'platform',
    'politica',
    'privacidade',
    'professional',
    'reivindicar',
    'remover',
    'reset-password',
    'saloes',
    'sem-acesso',
    'sitemap',
    'sobre',
    'sou-cliente',
    'termos',
    'webhook',
    'assets',
    'brand',
    'defaults',
    'favicon',
    'fonts',
    'google015c84f9acd7245e',
    'images',
    'llms',
    'llms-full',
    'manifest',
    'manifest-admin',
    'manifest-app',
    'manifest-site',
    'marketing',
    'navigation-handler',
    'push-handler',
    'robots',
    'screenshots',
    'sw',
    'template-marketplace-import',
    'textures',
    'well-known',
    'brizu',
    'cadastro',
    'cliente',
    'dz23',
    'empresa',
    'entrar',
    'painel',
    'sofia',
    'status',
    'suporte',
    'www'
  ]::text[]))
) NOT VALID;
ALTER TABLE public.shops VALIDATE CONSTRAINT shops_slug_nao_reservado;

DO $$
DECLARE
  v_regra text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_regra
  FROM pg_constraint
  WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_slug_nao_reservado';
  IF v_regra IS NULL THEN
    RAISE EXCEPTION 'brizu_catalogo_nao_reivindicado: shops_slug_nao_reservado não foi criada';
  END IF;
  ALTER TABLE public.pre_registered_businesses
    DROP CONSTRAINT IF EXISTS pre_registered_slug_nao_reservado;
  EXECUTE format(
    'ALTER TABLE public.pre_registered_businesses ADD CONSTRAINT pre_registered_slug_nao_reservado %s NOT VALID',
    v_regra
  );
END $$;

COMMIT;
