-- Migration 244: separar papel de LOJA de papel de PLATAFORMA.
--
-- A quest243 fez os gatilhos concederem `user_roles.owner` a quem cria uma loja
-- e `user_roles.admin` a quem entra como admin em `shop_members`. Isso resolveu
-- o problema real de o dono nao conseguir abrir o proprio painel — e abriu
-- outro, porque `user_roles` e GLOBAL e esses mesmos papeis aparecem em policies
-- que nao tem escopo de loja nenhum.
--
-- Cadeia provada em ensaio, partindo de conta comum (papeis customer, user):
--   1. INSERT em `shops` com owner_id = proprio uid   (policy "Shops: owner
--      insert" permite — e o onboarding normal)        -> ganha user_roles.owner
--   2. INSERT em `shop_members` da PROPRIA loja com role='admin'
--      (policy "Members: owner write" permite)         -> ganha user_roles.admin
--   3. INSERT em `blog_posts` FUNCIONOU.
--
-- Ou seja: qualquer cliente que criasse uma barbearia passava a escrever no blog
-- INSTITUCIONAL do produto e a ler `newsletter_subscribers` e `demo_requests` —
-- PII de marketing da plataforma inteira.
--
-- O furo nao nasceu com a quest243: as duas contas que tinham `owner`/`admin`
-- concedidos a mao ja podiam fazer isso. A quest243 transformou o que era
-- excecao manual em regra automatica, e por isso ficou visivel.
--
-- A correcao NAO e tirar o papel do dono — ele precisa dele para abrir o painel
-- da propria loja, e todo dado de loja e escopado por RLS. A correcao e as
-- policies de recurso de PLATAFORMA pararem de aceitar papel de loja.
--
-- Criterio objetivo usado: tabela sem `shop_id` e recurso da plataforma.
--   blog_posts, blog_categories, blog_tags, blog_post_tags  -> sem shop_id
--   newsletter_subscribers, demo_requests                   -> sem shop_id
--   error_logs                                              -> TEM shop_id: escopa por loja
-- Todo o resto que e de plataforma ja exigia super_admin (feature_flags,
-- platform_settings, platform_audit_log, marketplace_imports...).

-- ============================================================
-- [A] Blog institucional: so a plataforma edita
-- ============================================================
DO $$
DECLARE
  t text;
  p record;
BEGIN
  FOREACH t IN ARRAY ARRAY['blog_posts','blog_categories','blog_tags','blog_post_tags',
                           'newsletter_subscribers','demo_requests']
  LOOP
    FOR p IN
      SELECT policyname, cmd
        FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = t
         AND (coalesce(qual,'') || coalesce(with_check,'')) LIKE '%''owner''::app_role%'
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
      RAISE NOTICE 'quest244: removida policy de plataforma aberta a papel de loja: %.%', t, p.policyname;
    END LOOP;
  END LOOP;
END $$;

-- Recria com super_admin. Os nomes seguem o padrao antigo para nao quebrar
-- referencia em runbook. Cada CREATE vem precedido de DROP IF EXISTS porque a
-- migration precisa ser idempotente: o bloco acima so remove policy que ainda
-- cita papel de loja, entao numa segunda passagem ele nao encontra nada e o
-- CREATE bateria em "already exists" — foi exatamente o que aconteceu no
-- primeiro ensaio, e as secoes seguintes nem chegaram a rodar.
DROP POLICY IF EXISTS "Admins manage posts" ON public.blog_posts;
CREATE POLICY "Admins manage posts" ON public.blog_posts
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins read all posts" ON public.blog_posts;
CREATE POLICY "Admins read all posts" ON public.blog_posts
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins manage categories" ON public.blog_categories;
CREATE POLICY "Admins manage categories" ON public.blog_categories
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins manage tags" ON public.blog_tags;
CREATE POLICY "Admins manage tags" ON public.blog_tags
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins manage post-tags" ON public.blog_post_tags;
CREATE POLICY "Admins manage post-tags" ON public.blog_post_tags
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins read subscribers" ON public.newsletter_subscribers;
CREATE POLICY "Admins read subscribers" ON public.newsletter_subscribers
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins manage subscribers" ON public.newsletter_subscribers;
CREATE POLICY "Admins manage subscribers" ON public.newsletter_subscribers
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins read demos" ON public.demo_requests;
CREATE POLICY "Admins read demos" ON public.demo_requests
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));

DROP POLICY IF EXISTS "Admins manage demos" ON public.demo_requests;
CREATE POLICY "Admins manage demos" ON public.demo_requests
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::app_role));

-- ============================================================
-- [B] error_logs tem shop_id: escopa em vez de exigir plataforma
-- ============================================================
DROP POLICY IF EXISTS "error_logs admin read" ON public.error_logs;
CREATE POLICY "error_logs admin read" ON public.error_logs
  FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'super_admin'::app_role)
    OR (shop_id IS NOT NULL AND public.is_shop_member(shop_id, auth.uid()))
  );

-- ============================================================
-- [C] emit_domain_event: anon injetava evento em qualquer tenant
-- ============================================================
-- SECURITY DEFINER, sem checagem nenhuma, com EXECUTE para anon. Provado em
-- ensaio: anon criou 1 domain_event e 3 linhas de outbox (realtime, google_sync,
-- push) num tenant alheio, com payload arbitrario — broadcast, sincronizacao de
-- calendario e push forjados.
-- A assinatura varia entre ambientes; resolve pelo catalogo em vez de fixar.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'emit_domain_event'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated', r.proname, r.args);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role', r.proname, r.args);
    RAISE NOTICE 'quest244: emit_domain_event restrita a service_role';
  END LOOP;
END $$;

-- ============================================================
-- [D] Idempotencia: leitura e escrita cross-tenant por anon
-- ============================================================
-- check_idempotency devolvia o CORPO DA RESPOSTA cacheada de outro tenant;
-- save_idempotency permitia pre-semear uma chave para envenenar a resposta de
-- uma requisicao real. Ambas sao plumbing de servidor — o navegador nunca chama.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('check_idempotency','save_idempotency','increment_blog_view')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC, anon', r.proname, r.args);
    IF r.proname <> 'increment_blog_view' THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM authenticated', r.proname, r.args);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role', r.proname, r.args);
  END LOOP;
END $$;

-- ============================================================
-- [E] Projecao publica respeitando a visibilidade da loja
-- ============================================================
-- `public_professionals` e `public_services` rodam como dono (contornam RLS de
-- proposito) mas filtravam so `active`/`public_visible`. Resultado: loja que
-- saiu do marketplace ou esta com assinatura CANCELADA continuava expondo nome
-- de profissional e nome/preco de servico para qualquer visitante. A
-- `marketplace_shops` ja filtrava certo; estas duas nao.
CREATE OR REPLACE VIEW public.public_professionals
WITH (security_invoker = false, security_barrier = true) AS
  SELECT p.id, p.shop_id, p.name, p.specialty, p.photo_url, p.active, p.created_at, p.updated_at
    FROM public.professionals p
    JOIN public.shops s ON s.id = p.shop_id
   WHERE p.active = true
     AND s.marketplace_visible = true
     AND s.plan_status = 'active';

CREATE OR REPLACE VIEW public.public_services
WITH (security_invoker = false, security_barrier = true) AS
  SELECT sv.id, sv.shop_id, sv.name, sv.category, sv.price, sv.duration_minutes,
         sv.active, sv.created_at, sv.updated_at
    FROM public.services sv
    JOIN public.shops s ON s.id = sv.shop_id
   WHERE sv.active = true
     AND sv.public_visible = true
     AND s.marketplace_visible = true
     AND s.plan_status = 'active';

REVOKE ALL ON public.public_professionals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.public_services      FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_professionals TO anon, authenticated;
GRANT SELECT ON public.public_services      TO anon, authenticated;
