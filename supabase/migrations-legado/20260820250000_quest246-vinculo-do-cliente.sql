-- quest246 — o cliente não enxergava o próprio agendamento
--
-- Continuação direta da quest245, e a parte grave. Lá era a REMARCAÇÃO que
-- recusava o dono do agendamento; aqui é a RLS de `appointments` — o cliente
-- não conseguia nem LER o horário que acabou de marcar.
--
-- Provado com PostgREST, com o JWT de um cliente comum vinculado do jeito que a
-- produção vincula (`auth_user_id` preenchido, `user_id` NULL):
--
--   GET /rest/v1/clients?auth_user_id=eq.<uid>   -> [ { id, shop_id } ]   ok
--   GET /rest/v1/appointments?select=...         -> []                    VAZIO
--
-- A tela "Próximos agendamentos" ficaria permanentemente vazia para todo
-- cliente que se vinculasse sozinho — que é o único jeito de um cliente real se
-- vincular. Os clientes que funcionavam nos testes tinham `user_id` preenchido
-- à mão.
--
-- Quatro objetos carregam a mesma comparação incompleta:
--
--   appointments        policy "Appt: members read"
--   subscriptions       policy "Sub: members read"
--   client_booked_services         (view)
--   client_booked_professionals    (view)
--
-- As duas views são da quest235, ou seja, o defeito foi reproduzido por mim ao
-- corrigir outra coisa. Por isso a correção aqui não é reescrever a comparação
-- em quatro lugares: é passar a existir UM predicado, para que o próximo lugar
-- que precise da pergunta "este cliente é do usuário logado?" não tenha como
-- responder pela metade.

CREATE OR REPLACE FUNCTION public.eh_cliente_do_usuario(_client_id uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp
AS $$
  SELECT _client_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.clients c
        WHERE c.id = _client_id
          AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
     );
$$;

COMMENT ON FUNCTION public.eh_cliente_do_usuario(uuid) IS
  'O registro de cliente pertence ao usuário logado? Confere os DOIS vínculos: '
  'auth_user_id (o que link_clients_to_auth_user preenche) e user_id (o legado). '
  'Predicado único — comparar à mão em policy nova reintroduz a quest246.';

REVOKE ALL ON FUNCTION public.eh_cliente_do_usuario(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eh_cliente_do_usuario(uuid) TO authenticated, service_role;

-- ── appointments ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Appt: members read" ON public.appointments;
CREATE POLICY "Appt: members read" ON public.appointments
  FOR SELECT TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.eh_cliente_do_usuario(client_id)
  );

-- ── subscriptions ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Sub: members read" ON public.subscriptions;
CREATE POLICY "Sub: members read" ON public.subscriptions
  FOR SELECT TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.eh_cliente_do_usuario(client_id)
  );

-- ── as duas projeções de rótulo (quest235) ──────────────────────────────────
-- Continuam rodando como dono (security_invoker=false) de propósito: a RLS de
-- `services`/`professionals` é da loja, e o cliente precisa ver o NOME do que
-- ele mesmo contratou sem ganhar acesso ao catálogo inteiro. O filtro é a
-- própria definição da view — daí `security_barrier`.
CREATE OR REPLACE VIEW public.client_booked_services
WITH (security_invoker = false, security_barrier = true) AS
  SELECT s.id, s.shop_id, s.name
    FROM public.services s
   WHERE EXISTS (
     SELECT 1 FROM public.appointments a
      WHERE a.service_id = s.id
        AND public.eh_cliente_do_usuario(a.client_id)
   );

CREATE OR REPLACE VIEW public.client_booked_professionals
WITH (security_invoker = false, security_barrier = true) AS
  SELECT p.id, p.shop_id, p.name
    FROM public.professionals p
   WHERE EXISTS (
     SELECT 1 FROM public.appointments a
      WHERE a.professional_id = p.id
        AND public.eh_cliente_do_usuario(a.client_id)
   );

REVOKE ALL ON public.client_booked_services FROM anon;
REVOKE ALL ON public.client_booked_professionals FROM anon;
GRANT SELECT ON public.client_booked_services TO authenticated;
GRANT SELECT ON public.client_booked_professionals TO authenticated;
