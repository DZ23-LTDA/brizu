-- Foto de perfil do profissional (pública) e do cliente (privada).
--
-- Decisões do orquestrador (2026-12-03):
--  * D1: o navegador reencoda (canvas → WebP quadrado de 512 px, sem EXIF); a
--    server fn valida os bytes de forma estrita antes de gravar
--    (src/lib/foto-de-perfil.server.ts).
--  * D2: só a server fn grava, como service role. Nos dois buckets não há política
--    permissiva de INSERT/UPDATE/DELETE para authenticated nem anon, e políticas
--    RESTRICTIVE (item 4b) recusam a escrita direta mesmo que outra política
--    ampla apareça (provas em tests/sql/foto-de-perfil.sql).
--  * D3: duas fotos. A do profissional fica no bucket PÚBLICO
--    fotos-profissionais (a página pública mostra); a do cliente no bucket
--    PRIVADO fotos-clientes, lida só por URL assinada curta e SÓ pelo próprio
--    cliente (a equipe da loja vê as iniciais).
--  * Nome opaco (decisão c): cada envio grava um arquivo novo com nome
--    aleatório de 128 bits e apaga o anterior. Cliente (privado):
--    <auth.uid()>/<aleatório>.webp, a pasta é o dono (a política de leitura
--    confere por ela). Profissional (público): <pasta pública>/<aleatório>.webp,
--    onde a pasta pública é um uuid aleatório da conta (profiles.foto_pasta_publica),
--    para a URL não mostrar o id da conta e toda foto pública da pessoa ficar
--    numa pasta só dela (a limpeza da exclusão a esvazia inteira). O caminho
--    fica em profiles (foto_*_caminho).
--
-- Precedência da foto do profissional, sem sobrescrita: a foto que o próprio
-- profissional pôs (conta ligada em professionals.user_id) vale primeiro; a da
-- gerência (professionals.photo_url) só aparece quando ele não tem foto
-- própria. A gerência continua gravando só photo_url.

BEGIN;

-- 1. Buckets: só WebP sai da server fn; 2 MB, o mesmo teto de shop-assets
--    (20261124000210_brizu_limites_de_fotos.sql).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('fotos-profissionais', 'fotos-profissionais', true, 2097152, ARRAY['image/webp']),
  ('fotos-clientes', 'fotos-clientes', false, 2097152, ARRAY['image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Quando cada foto foi posta e onde está (NULL = sem foto). O nome muda a
--    cada envio, então a URL nova já fura o cache.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS foto_profissional_em timestamptz,
  ADD COLUMN IF NOT EXISTS foto_cliente_em timestamptz,
  ADD COLUMN IF NOT EXISTS foto_profissional_caminho text,
  ADD COLUMN IF NOT EXISTS foto_cliente_caminho text,
  -- reserva por usuário (item 9): um envio, remoção ou exclusão de cada vez
  ADD COLUMN IF NOT EXISTS foto_reserva uuid,
  ADD COLUMN IF NOT EXISTS foto_reserva_ate timestamptz,
  -- pasta da conta no bucket público (aleatória, criada na primeira reserva)
  ADD COLUMN IF NOT EXISTS foto_pasta_publica uuid;

COMMENT ON COLUMN public.profiles.foto_profissional_em IS
  'Quando o usuário pôs a própria foto de profissional. Só a server fn grava (service role).';
COMMENT ON COLUMN public.profiles.foto_profissional_caminho IS
  'Caminho da própria foto de profissional em fotos-profissionais (<pasta pública>/<aleatório>.webp). Só a server fn grava.';
COMMENT ON COLUMN public.profiles.foto_cliente_caminho IS
  'Caminho da própria foto de cliente em fotos-clientes, privado (<id da conta>/<aleatório>.webp). Só a server fn grava.';
COMMENT ON COLUMN public.profiles.foto_cliente_em IS
  'Quando o usuário pôs a própria foto de cliente (privada). Só a server fn grava (service role).';

-- O usuário edita o próprio perfil (nome, telefone) direto pela API: as colunas
-- da foto ficam fora disso, para não marcar uma foto que não passou pela
-- validação da server fn. Vale também no INSERT: a política "Profiles: self
-- insert" deixa o usuário criar a própria linha, e ela não pode nascer marcada.
CREATE OR REPLACE FUNCTION private.foto_de_perfil_so_pelo_servidor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (CASE WHEN TG_OP = 'INSERT'
               THEN NEW.foto_profissional_em IS NOT NULL OR NEW.foto_cliente_em IS NOT NULL
                 OR NEW.foto_reserva IS NOT NULL OR NEW.foto_reserva_ate IS NOT NULL
                 OR NEW.foto_pasta_publica IS NOT NULL
                 OR NEW.foto_profissional_caminho IS NOT NULL OR NEW.foto_cliente_caminho IS NOT NULL
               ELSE NEW.foto_profissional_em IS DISTINCT FROM OLD.foto_profissional_em
                 OR NEW.foto_cliente_em IS DISTINCT FROM OLD.foto_cliente_em
                 OR NEW.foto_reserva IS DISTINCT FROM OLD.foto_reserva
                 OR NEW.foto_reserva_ate IS DISTINCT FROM OLD.foto_reserva_ate
                 OR NEW.foto_pasta_publica IS DISTINCT FROM OLD.foto_pasta_publica
                 OR NEW.foto_profissional_caminho IS DISTINCT FROM OLD.foto_profissional_caminho
                 OR NEW.foto_cliente_caminho IS DISTINCT FROM OLD.foto_cliente_caminho
          END) THEN
    RAISE EXCEPTION 'a foto de perfil só é trocada pelo envio da foto'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS foto_de_perfil_so_pelo_servidor ON public.profiles;
CREATE TRIGGER foto_de_perfil_so_pelo_servidor
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.foto_de_perfil_so_pelo_servidor();

-- 3. Quem pode ver a foto do cliente: só o próprio cliente.
CREATE OR REPLACE FUNCTION private.uuid_ou_nulo(_texto text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
    WHEN _texto ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN _texto::uuid
  END;
$$;

CREATE OR REPLACE FUNCTION private.pode_ver_foto_do_cliente(_dono uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  -- SÓ o próprio cliente (decisão do orquestrador 2026-12-07). A equipe da loja
  -- não vê: o vínculo ficha-conta (clients.auth_user_id) pode ser criado por
  -- quem cadastra uma ficha ou agenda com o e-mail de outra pessoa, e nenhum
  -- agendamento prova que foi feito pela própria conta. Mostrar à equipe fica
  -- para um lote futuro, com consentimento explícito do cliente.
  SELECT _dono IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND _dono = auth.uid();
$$;

REVOKE ALL ON FUNCTION private.uuid_ou_nulo(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.pode_ver_foto_do_cliente(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.uuid_ou_nulo(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.pode_ver_foto_do_cliente(uuid) TO authenticated, service_role;

-- 4. Storage: só leitura, e só da foto do cliente (a do profissional é servida
--    pela URL pública do bucket público). Nenhuma política de escrita.
DROP POLICY IF EXISTS "Foto de cliente: dono e equipe com agendamento leem" ON storage.objects;
DROP POLICY IF EXISTS "Foto de cliente: só o dono lê" ON storage.objects;
CREATE POLICY "Foto de cliente: só o dono lê"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'fotos-clientes'
    AND private.pode_ver_foto_do_cliente(private.uuid_ou_nulo((storage.foldername(name))[1]))
  );

-- 4b. Defesa em profundidade: políticas RESTRICTIVE valem junto com QUALQUER
--     política permissiva de storage.objects, inclusive uma ampla criada por
--     outra migração ou pelo painel ("authenticated pode tudo"). Nos dois
--     buckets de foto, authenticated e anon nunca gravam, e a foto do cliente
--     só o dono lê. A do anon não chama função do schema private (o anon não
--     tem EXECUTE nelas e a checagem de permissão quebraria toda leitura
--     anônima do Storage). service_role ignora RLS: a server fn segue gravando.
DROP POLICY IF EXISTS "Fotos de perfil: ninguém grava direto (insert)" ON storage.objects;
CREATE POLICY "Fotos de perfil: ninguém grava direto (insert)"
  ON storage.objects AS RESTRICTIVE
  FOR INSERT TO authenticated, anon
  WITH CHECK (bucket_id NOT IN ('fotos-profissionais', 'fotos-clientes'));
DROP POLICY IF EXISTS "Fotos de perfil: ninguém grava direto (update)" ON storage.objects;
CREATE POLICY "Fotos de perfil: ninguém grava direto (update)"
  ON storage.objects AS RESTRICTIVE
  FOR UPDATE TO authenticated, anon
  USING (bucket_id NOT IN ('fotos-profissionais', 'fotos-clientes'))
  WITH CHECK (bucket_id NOT IN ('fotos-profissionais', 'fotos-clientes'));
DROP POLICY IF EXISTS "Fotos de perfil: ninguém apaga direto" ON storage.objects;
CREATE POLICY "Fotos de perfil: ninguém apaga direto"
  ON storage.objects AS RESTRICTIVE
  FOR DELETE TO authenticated, anon
  USING (bucket_id NOT IN ('fotos-profissionais', 'fotos-clientes'));
DROP POLICY IF EXISTS "Foto de cliente: só o dono lê (restritiva)" ON storage.objects;
CREATE POLICY "Foto de cliente: só o dono lê (restritiva)"
  ON storage.objects AS RESTRICTIVE
  FOR SELECT TO authenticated
  USING (
    bucket_id <> 'fotos-clientes'
    OR private.pode_ver_foto_do_cliente(private.uuid_ou_nulo((storage.foldername(name))[1]))
  );
DROP POLICY IF EXISTS "Foto de cliente: anônimo nunca lê" ON storage.objects;
CREATE POLICY "Foto de cliente: anônimo nunca lê"
  ON storage.objects AS RESTRICTIVE
  FOR SELECT TO anon
  USING (bucket_id <> 'fotos-clientes');

-- 4c. Todas as políticas acima só valem com RLS ligado em storage.objects. O
--     Supabase liga por padrão, mas um Storage fora do padrão (ou alguém que
--     desligou pelo painel) deixaria os buckets abertos sem aviso: aqui a
--     migração falha em vez de seguir com a proteção inerte.
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass) THEN
    RAISE EXCEPTION 'storage.objects está com RLS desligado: as políticas das fotos de perfil não teriam efeito'
      USING ERRCODE = '55000';
  END IF;
END $$;

-- 5. Página pública: a foto própria do profissional vem antes da da gerência.
--    foto_propria = caminho opaco no bucket público (<pasta pública>/<aleatório>.webp), ou NULL.
-- CREATE OR REPLACE VIEW zera as opções que não forem repetidas: as mesmas da
-- 000000 (security_barrier; a pública também security_invoker=false), que o
-- contrato supabase/tests/public_projection_contract.sql exige.
CREATE OR REPLACE VIEW dz23_public_projection.public_professionals WITH (security_barrier='true') AS
 SELECT professional.id,
    professional.shop_id,
    professional.name,
    professional.specialty,
    professional.photo_url,
    professional.active,
    NULL::timestamp with time zone AS created_at,
    NULL::timestamp with time zone AS updated_at,
    perfil.foto_profissional_caminho AS foto_propria
   FROM professionals professional
     JOIN shops shop ON shop.id = professional.shop_id
     LEFT JOIN profiles perfil ON perfil.id = professional.user_id
  WHERE professional.active = true AND shop.marketplace_visible = true AND shop.plan_status = 'active'::text AND dz23_shop_ready_for_booking(shop.id) AND (EXISTS ( SELECT 1
           FROM professional_services assignment
             JOIN services service ON service.id = assignment.service_id AND service.shop_id = assignment.shop_id
          WHERE assignment.shop_id = professional.shop_id AND assignment.professional_id = professional.id AND service.active = true AND service.public_visible = true));

CREATE OR REPLACE VIEW public.public_professionals WITH (security_barrier='true', security_invoker='false') AS
 SELECT id,
    shop_id,
    name,
    specialty,
    photo_url,
    active,
    created_at,
    updated_at,
    foto_propria
   FROM dz23_public_projection.public_professionals;

-- 6. Cadastro de profissionais da gerência: saber quais têm foto própria (a
--    tela mostra essa e trava o campo da URL da gerência).
CREATE OR REPLACE FUNCTION public.fotos_proprias_dos_profissionais(_shop_id uuid)
RETURNS TABLE (professional_id uuid, foto_propria text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT p.id, perfil.foto_profissional_caminho
    FROM public.professionals p
    JOIN public.profiles perfil ON perfil.id = p.user_id
   WHERE p.shop_id = _shop_id
     AND perfil.foto_profissional_caminho IS NOT NULL
     AND public.is_shop_member(_shop_id, auth.uid());
$$;

REVOKE ALL ON FUNCTION public.fotos_proprias_dos_profissionais(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fotos_proprias_dos_profissionais(uuid) TO authenticated, service_role;

-- 7. Página pública da loja (/<slug>): a lista de profissionais vem da projeção
--    do catálogo, não de public_professionals. Mesma visão da migração
--    20261124001340 (item 6), só com a chave foto_propria em cada profissional
--    da loja (o ramo de pré-cadastro não tem conta ligada, segue sem foto própria).
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
    COALESCE(s.description, p.description) AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.services
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.opening_hours
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
    ( SELECT (item.value ->> 'storage_path'::text)
           FROM jsonb_array_elements(p.media) item(value)
          WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
         LIMIT 1) AS image_path,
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
    COALESCE(s.latitude, p.latitude) AS latitude,
    COALESCE(s.longitude, p.longitude) AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text)), 'specialty', COALESCE((item.value ->> 'specialty'::text), (item.value ->> 'especialidade'::text)))) AS jsonb_agg
               FROM jsonb_array_elements(p.professionals) item(value)
              WHERE (NULLIF(btrim(COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text))), ''::text) IS NOT NULL)), '[]'::jsonb)
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.payment_methods
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.amenities
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.social_links
            ELSE '[]'::jsonb
        END AS social_links,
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

-- 8. Exclusão de conta x fotos (decisão C do orquestrador, 2026-12-03): as
--    fotos de perfil ficam no Storage e não saem pelo CASCADE. O servidor
--    primeiro CONFERE os impedimentos sem apagar nada (a ordem fotos x conta
--    está no item 10). Para conferir com as MESMAS
--    regras, sem duplicá-las, as duas funções da migração 20261124001460
--    ganham _so_conferir: com true, fazem tudo igual até o ponto de apagar e
--    devolvem 'livre' no lugar de apagar (nenhuma escrita). Chamadas antigas
--    (sem o parâmetro) seguem iguais.
DROP FUNCTION IF EXISTS public.excluir_conta_de_cliente(uuid, uuid);
CREATE OR REPLACE FUNCTION public.excluir_conta_de_cliente(
  _user_id uuid,
  _pedido_id uuid,
  _so_conferir boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _status text;
BEGIN
  SELECT status INTO _status
    FROM public.account_deletion_requests
   WHERE id = _pedido_id AND user_id = _user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF _status <> 'pendente' THEN
    RETURN _status;
  END IF;

  PERFORM 1 FROM auth.users WHERE id = _user_id FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shops WHERE owner_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.professionals WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.stripe_subscriptions WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.subscription_overrides WHERE granted_by = _user_id)
       OR EXISTS (
         SELECT 1 FROM public.user_roles
         WHERE user_id = _user_id AND role::text NOT IN ('customer', 'user')
       )
    THEN
      RETURN 'vinculo';
    END IF;
    IF _so_conferir THEN
      RETURN 'livre';
    END IF;
    DELETE FROM auth.users WHERE id = _user_id;
  END IF;
  IF _so_conferir THEN
    RETURN 'livre';
  END IF;

  -- conta apagada (agora ou antes): fecha o pedido sem dado pessoal
  UPDATE public.account_deletion_requests
     SET status = 'concluida', completed_at = now(), email = NULL, motivo = NULL
   WHERE id = _pedido_id;
  RETURN 'excluida';
END;
$function$;

DROP FUNCTION IF EXISTS public.concluir_pedido_de_exclusao(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.concluir_pedido_de_exclusao(
  _pedido_id uuid,
  _ator uuid,
  _ator_email text DEFAULT NULL,
  _so_conferir boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _user uuid;
  _status text;
BEGIN
  SELECT user_id, status INTO _user, _status
    FROM public.account_deletion_requests WHERE id = _pedido_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF _status <> 'pendente' THEN
    RETURN _status;
  END IF;

  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shops WHERE owner_id = _user) THEN
      RETURN 'loja';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.stripe_subscriptions
      WHERE user_id = _user
        AND status NOT IN ('canceled', 'incomplete_expired')
    ) THEN
      RETURN 'assinatura';
    END IF;
    IF EXISTS (SELECT 1 FROM public.subscription_overrides WHERE granted_by = _user) THEN
      RETURN 'concessao';
    END IF;
    IF _so_conferir THEN
      RETURN 'livre';
    END IF;
    DELETE FROM auth.users WHERE id = _user;
  END IF;
  IF _so_conferir THEN
    RETURN 'livre';
  END IF;

  UPDATE public.account_deletion_requests
     SET status = 'concluida', completed_at = now(), email = NULL, motivo = NULL
   WHERE id = _pedido_id;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, target_user_id, metadata)
  VALUES (
    'account_deletion.completed', _ator, _ator_email, _user,
    jsonb_build_object('pedido_id', _pedido_id)
  );
  RETURN 'concluida';
END;
$function$;

REVOKE ALL ON FUNCTION public.excluir_conta_de_cliente(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.excluir_conta_de_cliente(uuid, uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean) TO service_role;

-- 9. Reserva por usuário (achados de corrida da revisão): envio, remoção e a
--    limpeza da exclusão de conta mexem nas mesmas fotos e marcas. Só um de
--    cada vez: quem reserva recebe um token, que vale 60 s (um processo que
--    morre não trava a pessoa para sempre). A marca só é gravada por
--    marcar_foto_de_perfil, que confere o token e o prazo NA MESMA ESCRITA e
--    prorroga a reserva: uma operação que perdeu a reserva (passou do prazo e
--    outra tomou) não grava nada. Como cada envio tem nome único, ela só
--    apaga o próprio arquivo. Liberar só solta o PRÓPRIO token. Reservar cria a
--    linha de profiles se faltar (conta já apagada falha na FK) e a pasta
--    pública da conta, se ainda não houver.
-- Limpeza pendente das fotos (detalhes no item 10).
CREATE TABLE IF NOT EXISTS private.limpeza_de_fotos_pendente (
  user_id uuid PRIMARY KEY,
  pasta_publica uuid,
  caminhos text[] NOT NULL DEFAULT '{}',
  registrada_em timestamptz NOT NULL DEFAULT now(),
  tentativas integer NOT NULL DEFAULT 0
);
COMMENT ON TABLE private.limpeza_de_fotos_pendente IS
  'Fotos de perfil a apagar de conta excluída (LGPD). Só o servidor (service role) mexe, pelas funções *_limpeza_de_fotos.';
REVOKE ALL ON TABLE private.limpeza_de_fotos_pendente FROM PUBLIC, anon, authenticated;

-- Exclusão da conta em andamento: a limpeza das fotos foi registrada há menos
-- de 15 min (o servidor registra ANTES de apagar a conta). Enquanto isso,
-- ninguém reserva nem marca foto nova, mesmo que a reserva da exclusão vença
-- no meio (achado do Codex): nenhum arquivo novo nasce fora da limpeza. Os
-- 15 min limitam o efeito de um registro que ficou preso numa conta mantida
-- (a baixa falhou): depois disso as fotos voltam a funcionar, e uma exclusão
-- futura registra de novo o que houver.
CREATE OR REPLACE FUNCTION private.exclusao_de_conta_em_andamento(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.limpeza_de_fotos_pendente
     WHERE user_id = _user_id
       AND registrada_em > clock_timestamp() - interval '15 minutes'
  );
$$;
REVOKE ALL ON FUNCTION private.exclusao_de_conta_em_andamento(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reservar_foto_de_perfil(_user_id uuid)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  INSERT INTO public.profiles AS p (id, foto_reserva, foto_reserva_ate, foto_pasta_publica)
  SELECT _user_id, gen_random_uuid(), clock_timestamp() + interval '60 seconds', gen_random_uuid()
   WHERE NOT private.exclusao_de_conta_em_andamento(_user_id)
  ON CONFLICT (id) DO UPDATE
     SET foto_reserva = EXCLUDED.foto_reserva,
         foto_reserva_ate = EXCLUDED.foto_reserva_ate,
         foto_pasta_publica = COALESCE(p.foto_pasta_publica, EXCLUDED.foto_pasta_publica)
   WHERE (p.foto_reserva IS NULL OR p.foto_reserva_ate < clock_timestamp())
     AND NOT private.exclusao_de_conta_em_andamento(_user_id)
  RETURNING p.foto_reserva;
$$;

-- Ainda é o dono da reserva? Prorroga por mais 60 s e diz se sim.
CREATE OR REPLACE FUNCTION public.prorrogar_foto_de_perfil(_user_id uuid, _reserva uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  WITH feito AS (
    UPDATE public.profiles
       SET foto_reserva_ate = clock_timestamp() + interval '60 seconds'
     WHERE id = _user_id
       AND foto_reserva = _reserva
       AND foto_reserva_ate >= clock_timestamp()
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM feito);
$$;

-- Grava a marca (instante e caminho) de uma foto, só com a reserva válida.
-- _tipo: 'profissional', 'cliente' ou 'ambas' (só para limpar, com NULL).
CREATE OR REPLACE FUNCTION public.marcar_foto_de_perfil(
  _user_id uuid,
  _reserva uuid,
  _tipo text,
  _em timestamptz,
  _caminho text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF _tipo NOT IN ('profissional', 'cliente', 'ambas')
     OR (_tipo = 'ambas' AND (_em IS NOT NULL OR _caminho IS NOT NULL)) THEN
    RAISE EXCEPTION 'marca de foto inválida' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles
     SET foto_profissional_em = CASE WHEN _tipo IN ('profissional', 'ambas') THEN _em ELSE foto_profissional_em END,
         foto_profissional_caminho = CASE WHEN _tipo IN ('profissional', 'ambas') THEN _caminho ELSE foto_profissional_caminho END,
         foto_cliente_em = CASE WHEN _tipo IN ('cliente', 'ambas') THEN _em ELSE foto_cliente_em END,
         foto_cliente_caminho = CASE WHEN _tipo IN ('cliente', 'ambas') THEN _caminho ELSE foto_cliente_caminho END,
         foto_reserva_ate = clock_timestamp() + interval '60 seconds'
   WHERE id = _user_id
     AND foto_reserva = _reserva
     AND foto_reserva_ate >= clock_timestamp()
     AND NOT private.exclusao_de_conta_em_andamento(_user_id);
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.liberar_foto_de_perfil(_user_id uuid, _reserva uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  UPDATE public.profiles
     SET foto_reserva = NULL, foto_reserva_ate = NULL
   WHERE id = _user_id AND foto_reserva = _reserva;
$$;

REVOKE ALL ON FUNCTION public.reservar_foto_de_perfil(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reservar_foto_de_perfil(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.prorrogar_foto_de_perfil(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prorrogar_foto_de_perfil(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.marcar_foto_de_perfil(uuid, uuid, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.marcar_foto_de_perfil(uuid, uuid, text, timestamptz, text) TO service_role;
REVOKE ALL ON FUNCTION public.liberar_foto_de_perfil(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.liberar_foto_de_perfil(uuid, uuid) TO service_role;
-- 10. Exclusão de conta x fotos (revisão do orquestrador, 2026-12-07): as
--     fotos saem DEPOIS da exclusão confirmada, nunca antes. Antes de apagar a
--     conta, o servidor registra a limpeza pendente por user_id (sem chave
--     estrangeira: o registro sobrevive à conta), com a pasta pública e os
--     caminhos marcados copiados de profiles, que somem no CASCADE. Conta
--     apagada: o servidor apaga as fotos e dá baixa. Conta mantida (vínculo,
--     impedimento ou falha): dá baixa sem tocar nas fotos. Falha do Storage
--     depois da conta apagada: o registro fica e a limpeza é refeita
--     (idempotente) até dar certo.
-- (a tabela private.limpeza_de_fotos_pendente é criada no item 9, antes da reserva)

-- Registra (ou atualiza) a limpeza de um usuário, copiando de profiles o que
-- a exclusão vai apagar. Idempotente.
CREATE OR REPLACE FUNCTION public.registrar_limpeza_de_fotos(_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  INSERT INTO private.limpeza_de_fotos_pendente AS l (user_id, pasta_publica, caminhos)
  SELECT _user_id, p.foto_pasta_publica,
         array_remove(ARRAY[p.foto_profissional_caminho, p.foto_cliente_caminho], NULL)
    FROM (SELECT 1) AS um
    LEFT JOIN public.profiles p ON p.id = _user_id
  ON CONFLICT (user_id) DO UPDATE
     SET pasta_publica = COALESCE(EXCLUDED.pasta_publica, l.pasta_publica),
         caminhos = ARRAY(SELECT DISTINCT unnest(l.caminhos || EXCLUDED.caminhos)),
         -- nova exclusão: a trava de 15 min (exclusao_de_conta_em_andamento)
         -- conta a partir de agora, mesmo sobre um registro antigo
         registrada_em = now();
$$;

-- A listagem das limpezas a fazer (só contas que já não existem) está no item 11.

-- Baixa: _feita = true (fotos apagadas) só vale para conta que já não existe;
-- _feita = false (conta mantida) só vale para conta viva. Devolve true quando
-- não sobra registro (idempotente: duas limpezas ao mesmo tempo não acusam
-- falha na segunda) e false quando a regra recusou.
CREATE OR REPLACE FUNCTION public.baixar_limpeza_de_fotos(_user_id uuid, _feita boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF _feita = EXISTS (SELECT 1 FROM auth.users WHERE id = _user_id) THEN
    RETURN false;
  END IF;
  DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = _user_id;
  RETURN true;
END;
$$;

-- Tentativa que falhou (Storage): conta para o painel da equipe.
CREATE OR REPLACE FUNCTION public.falhou_limpeza_de_fotos(_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  UPDATE private.limpeza_de_fotos_pendente SET tentativas = tentativas + 1 WHERE user_id = _user_id;
$$;

REVOKE ALL ON FUNCTION public.registrar_limpeza_de_fotos(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_limpeza_de_fotos(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.baixar_limpeza_de_fotos(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.baixar_limpeza_de_fotos(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.falhou_limpeza_de_fotos(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.falhou_limpeza_de_fotos(uuid) TO service_role;

-- 11. Garantia da limpeza no banco e rotina agendada (revisão final):
--  * gatilho BEFORE DELETE em auth.users: QUALQUER exclusão de conta (as
--    server fns, um script, o painel) registra a limpeza das fotos da pessoa
--    na mesma transação, antes do CASCADE levar profiles;
--  * rotina pg_cron a cada 10 min chama /api/public/hooks/limpeza-fotos-perfil,
--    que apaga as fotos das contas já excluídas e dá baixa; pendência com mais
--    de 1 h vira alerta no log. Nada depende de alguém abrir uma tela.
CREATE OR REPLACE FUNCTION private.registrar_limpeza_ao_excluir_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  _tem_foto boolean;
BEGIN
  -- Só quando há o que apagar: todo envio passa pela reserva, que cria a pasta
  -- pública da conta; sem pasta e sem caminho marcado, a conta nunca enviou
  -- foto e nada fica pendente. (As server fns chamam registrar_limpeza_de_fotos
  -- sempre, antes de apagar a conta: lá o registro também é a trava.)
  -- Trava a linha ANTES de decidir: uma reserva aberta (que cria a pasta) é
  -- esperada e vista depois de confirmar; uma reserva que chegar depois
  -- encontra a linha travada e, com a conta apagada, falha. Sem isto a
  -- exclusão no meio da primeira reserva sairia sem limpeza
  -- (scripts/provas/prova-foto-exclusao-corrida.sh).
  -- Trava e leitura no MESMO comando: a linha lida é a versão travada, em
  -- qualquer nível de isolamento.
  SELECT p.foto_pasta_publica IS NOT NULL
         OR p.foto_profissional_caminho IS NOT NULL
         OR p.foto_cliente_caminho IS NOT NULL
    INTO _tem_foto
    FROM public.profiles p
   WHERE p.id = OLD.id
     FOR UPDATE;
  IF coalesce(_tem_foto, false) OR EXISTS (SELECT 1 FROM private.limpeza_de_fotos_pendente l WHERE l.user_id = OLD.id) THEN
    PERFORM public.registrar_limpeza_de_fotos(OLD.id);
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.registrar_limpeza_ao_excluir_conta() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_limpeza_de_fotos_ao_excluir ON auth.users;
CREATE TRIGGER brizu_limpeza_de_fotos_ao_excluir
  BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.registrar_limpeza_ao_excluir_conta();

-- A listagem passa a dizer a idade e as tentativas (para o alerta).
-- _somente: só a conta que acabou de ser excluída, filtrada ANTES do limite
-- (a limpeza logo depois da exclusão não pode ficar de fora de um lote cheio).
DROP FUNCTION IF EXISTS public.limpezas_de_fotos_pendentes(integer);
DROP FUNCTION IF EXISTS public.limpezas_de_fotos_pendentes(integer, uuid);
CREATE FUNCTION public.limpezas_de_fotos_pendentes(_limite integer DEFAULT 50, _somente uuid DEFAULT NULL)
RETURNS TABLE (
  user_id uuid,
  pasta_publica uuid,
  caminhos text[],
  registrada_em timestamptz,
  tentativas integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT l.user_id, l.pasta_publica, l.caminhos, l.registrada_em, l.tentativas
    FROM private.limpeza_de_fotos_pendente l
   WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = l.user_id)
     AND (_somente IS NULL OR l.user_id = _somente)
   -- menos tentativas primeiro: pendência que falha sempre não trava as novas
   ORDER BY l.tentativas, l.registrada_em
   LIMIT greatest(1, least(_limite, 500));
$$;
REVOKE ALL ON FUNCTION public.limpezas_de_fotos_pendentes(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.limpezas_de_fotos_pendentes(integer, uuid) TO service_role;

-- Agendamento repetível (mesmo modelo de brizu_agendar_faxina_fotos): devolve
-- true quando a rotina ficou agendada. Sem pg_cron/pg_net ou sem os segredos do
-- Vault, só avisa (passo do checklist de deploy).
CREATE OR REPLACE FUNCTION public.brizu_agendar_limpeza_fotos_perfil()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_limpeza_fotos_perfil: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-limpeza-fotos-perfil') THEN
    PERFORM cron.unschedule('brizu-limpeza-fotos-perfil');
  END IF;

  PERFORM cron.schedule(
    'brizu-limpeza-fotos-perfil',
    '*/10 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/limpeza-fotos-perfil',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb
      );
    $job$
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_limpeza_fotos_perfil() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_limpeza_fotos_perfil() TO service_role;

-- Banco com os segredos (PC e produção) já sai agendado; banco novo só avisa.
SELECT public.brizu_agendar_limpeza_fotos_perfil();

COMMIT;
