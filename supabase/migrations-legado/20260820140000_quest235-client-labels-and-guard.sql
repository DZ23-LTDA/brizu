-- Migration 235: complementa a 234.
--
-- [1] A projecao publica (`public_services` / `public_professionals`) filtra
--     `active = true` de proposito: ela e o CATALOGO AGENDAVEL, e o codigo
--     depende disso (o Beleza busca o servico por id nessa view, sem filtrar
--     `active`, justamente para nao deixar agendar servico desativado).
--
--     Mas a area do cliente final (`_authenticated/app/historico.tsx` e
--     `app/index.tsx`) embute `services(name)` / `professionals(name)` no
--     historico de agendamentos. O cliente NAO e membro da loja, entao depois
--     da 234 esses embeds voltam `null`. Provado por HTTP no ensaio:
--
--       GET /appointments?select=id,service:services(name)
--         -> {"service": null}
--
--     E usar o catalogo publico tambem nao serve: um servico desativado depois
--     do atendimento sumiria do historico.
--
--     Solucao: duas views de ROTULO, restritas ao que o proprio leitor de fato
--     agendou. Nao filtram `active` (historico e historico) e expoem apenas
--     id, shop_id e name.
--
-- [2] `clients_self_update_guard` reverte 12 colunas sempre que
--     `is_shop_member(shop_id, auth.uid())` e falso. Com `service_role`,
--     `auth.uid()` e NULL, entao a checagem falha e o backend NUNCA consegue
--     gravar nessas colunas -- sem erro nenhum: o UPDATE retorna sucesso e o
--     valor volta ao anterior. Provado no ensaio:
--
--       SET LOCAL ROLE service_role;
--       UPDATE clients SET loyalty_points=500, cashback_balance=9900,
--                          stripe_customer_id='cus_TESTE' WHERE id=...;
--       -> pontos=0 cashback=0 stripe=NULL
--
--     Impacto real no codigo: `src/lib/quest/billing.server.ts` e
--     `src/lib/revenue-charges.functions.ts` gravam `stripe_customer_id` com o
--     cliente admin (service_role). Essa gravacao sempre foi descartada em
--     silencio -- ou seja, o id de cliente do Stripe nunca era persistido e um
--     novo customer era criado a cada cobranca.

-- ============================================================
-- [1] Rotulos do proprio historico do cliente
-- ============================================================
CREATE OR REPLACE VIEW public.client_booked_services
WITH (security_invoker = false, security_barrier = true) AS
  SELECT s.id, s.shop_id, s.name
    FROM public.services s
   WHERE EXISTS (
     SELECT 1 FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id
      WHERE a.service_id = s.id
        AND c.user_id = auth.uid()
   );

CREATE OR REPLACE VIEW public.client_booked_professionals
WITH (security_invoker = false, security_barrier = true) AS
  SELECT p.id, p.shop_id, p.name
    FROM public.professionals p
   WHERE EXISTS (
     SELECT 1 FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id
      WHERE a.professional_id = p.id
        AND c.user_id = auth.uid()
   );

-- Somente leitura, e somente para quem esta logado: anon nao tem historico.
REVOKE ALL ON public.client_booked_services      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.client_booked_professionals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_booked_services      TO authenticated;
GRANT SELECT ON public.client_booked_professionals TO authenticated;

-- ============================================================
-- [2] O guard nao pode calar o backend
-- ============================================================
CREATE OR REPLACE FUNCTION public.clients_self_update_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  is_member boolean := false;
BEGIN
  -- O backend confiavel (service_role, e as conexoes administrativas usadas
  -- por migracao e manutencao) precisa poder gravar: fidelidade, cashback,
  -- stripe_customer_id e os contadores sao escritos pelo servidor.
  IF current_user IN ('service_role', 'supabase_admin', 'postgres')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN new;
  END IF;

  BEGIN
    is_member := public.is_shop_member(new.shop_id, auth.uid());
  EXCEPTION WHEN OTHERS THEN
    is_member := false;
  END;

  IF is_member THEN RETURN new; END IF;

  -- Cliente editando o proprio cadastro: nome/telefone/e-mail/aniversario sim,
  -- o resto volta ao valor anterior.
  new.shop_id                     := old.shop_id;
  new.user_id                     := old.user_id;
  new.auth_user_id                := old.auth_user_id;
  new.loyalty_points              := old.loyalty_points;
  new.cashback_balance            := old.cashback_balance;
  new.reliability_score           := old.reliability_score;
  new.total_no_shows              := old.total_no_shows;
  new.total_completed             := old.total_completed;
  new.total_canceled              := old.total_canceled;
  new.stripe_customer_id          := old.stripe_customer_id;
  new.default_payment_method_id   := old.default_payment_method_id;
  new.preferred_professional_id   := old.preferred_professional_id;
  RETURN new;
END;
$function$;
