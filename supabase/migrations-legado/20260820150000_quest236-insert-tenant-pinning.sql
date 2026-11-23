-- Migration 236: INSERT sem fixacao de tenant.
--
-- Quatro policies de INSERT checavam a IDENTIDADE do autor (`user_id = uid()`)
-- e nunca a LOJA de destino. Como o `shop_id`/`tenant_id` vem do cliente HTTP,
-- qualquer pessoa logada gravava dentro de outro tenant. Provado em ensaio, com
-- o usuario A (dono da loja A, sem nenhum vinculo com a loja B):
--
--   clients            -> INSERIU 'INVASOR' na base de clientes da loja B
--   shop_reviews       -> PUBLICOU uma avaliacao de 1 estrela na loja B sem
--                         nunca ter sido atendido
--   device_tokens      -> gravou um token com tenant_id da loja B
--   push_subscriptions -> gravou uma inscricao com shop_id da loja B
--
-- A avaliacao forjada e a mais grave das quatro: `shop_reviews` alimenta
-- `marketplace_shop_stats.avg_rating`, que e a nota publica no marketplace.
-- Bombardear a nota de um concorrente custava uma conta gratuita.
--
-- Observacao sobre push: hoje o envio seleciona por `user_id`
-- (push.server.ts / push-orchestration.server.ts), entao o tenant forjado NAO
-- entrega notificacao de outro tenant no aparelho do atacante. E contaminacao
-- de atribuicao, nao vazamento -- mas vira vazamento no dia em que alguem
-- escrever um envio por tenant. Fica fechado agora.

-- ============================================================
-- Helper: o chamador tem vinculo real com esta loja?
-- ============================================================
-- Sempre sobre auth.uid(): nao aceita user_id de terceiro, para nao virar um
-- oraculo de "fulano e cliente da loja X?".
CREATE OR REPLACE FUNCTION public.caller_belongs_to_shop(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT _shop_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND (
       public.is_shop_member(_shop_id, auth.uid())
       OR EXISTS (
         SELECT 1 FROM public.clients c
          WHERE c.shop_id = _shop_id
            AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())
       )
     );
$function$;

REVOKE ALL ON FUNCTION public.caller_belongs_to_shop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_belongs_to_shop(uuid) TO authenticated, service_role;

-- ============================================================
-- Helper: o chamador foi de fato atendido nesta loja?
-- ============================================================
-- Espelha o gatilho do produto: o convite de avaliacao so sai para agendamento
-- com status 'completed' (src/routes/api/public/hooks/review-requests.ts).
CREATE OR REPLACE FUNCTION public.caller_was_served_by_shop(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.appointments a
      JOIN public.clients c ON c.id = a.client_id
     WHERE a.shop_id = _shop_id
       AND a.status = 'completed'::appointment_status
       AND auth.uid() IS NOT NULL
       AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())
  );
$function$;

REVOKE ALL ON FUNCTION public.caller_was_served_by_shop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_was_served_by_shop(uuid) TO authenticated, service_role;

-- ============================================================
-- Helper: esta loja aceita agendamento publico?
-- ============================================================
-- SECURITY DEFINER de proposito: depois da quest234 o visitante nao enxerga
-- mais a tabela `shops`, entao um EXISTS inline dentro da policy levantaria
-- "permission denied for table shops" em vez de simplesmente negar a linha.
CREATE OR REPLACE FUNCTION public.shop_is_bookable(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.shops s
     WHERE s.id = _shop_id
       AND s.plan_status = 'active'
       AND s.bookings_enabled = true
  );
$function$;

REVOKE ALL ON FUNCTION public.shop_is_bookable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.shop_is_bookable(uuid) TO anon, authenticated, service_role;

-- ============================================================
-- [1] clients: so em loja que aceita agendamento publico
-- ============================================================
-- A policy existe para o fluxo legitimo: quem agenda pelo site vira cliente
-- daquela loja. O que faltava era exigir que a loja esteja de fato aberta ao
-- publico, em vez de aceitar qualquer UUID de tenant.
DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;
CREATE POLICY "Cli: public booking self insert" ON public.clients
  FOR INSERT TO authenticated
  WITH CHECK (
    (auth_user_id = auth.uid() OR user_id = auth.uid())
    AND public.shop_is_bookable(shop_id)
  );

-- ============================================================
-- [2] shop_reviews: so quem foi atendido
-- ============================================================
DROP POLICY IF EXISTS "Users insert own review" ON public.shop_reviews;
CREATE POLICY "Users insert own review" ON public.shop_reviews
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND public.caller_was_served_by_shop(shop_id)
  );

-- O UPDATE tambem precisa do mesmo predicado: sem ele, o autor pegava a propria
-- avaliacao e trocava o shop_id, movendo a nota para a loja que quisesse.
DROP POLICY IF EXISTS "Users update own review" ON public.shop_reviews;
CREATE POLICY "Users update own review" ON public.shop_reviews
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND public.caller_was_served_by_shop(shop_id)
  );

DROP POLICY IF EXISTS "Reviewer can reply" ON public.shop_reviews;
CREATE POLICY "Reviewer can reply" ON public.shop_reviews
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND public.caller_was_served_by_shop(shop_id)
  );

-- ============================================================
-- [3] device_tokens / push_subscriptions: tenant tem de ser um vinculo real
-- ============================================================
DROP POLICY IF EXISTS device_tokens_insert_own ON public.device_tokens;
CREATE POLICY device_tokens_insert_own ON public.device_tokens
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.caller_belongs_to_shop(tenant_id));

DROP POLICY IF EXISTS device_tokens_update_own ON public.device_tokens;
CREATE POLICY device_tokens_update_own ON public.device_tokens
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid() AND public.caller_belongs_to_shop(tenant_id));

-- shop_id aqui e opcional: o cliente final assina sem loja nenhuma.
-- Quando vem preenchido, o proprio app ja exige membership
-- (src/lib/push.functions.ts) -- a policy passa a exigir tambem.
DROP POLICY IF EXISTS push_subs_owner_insert ON public.push_subscriptions;
CREATE POLICY push_subs_owner_insert ON public.push_subscriptions
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()))
  );

DROP POLICY IF EXISTS push_subs_owner_update ON public.push_subscriptions;
CREATE POLICY push_subs_owner_update ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()))
  );
