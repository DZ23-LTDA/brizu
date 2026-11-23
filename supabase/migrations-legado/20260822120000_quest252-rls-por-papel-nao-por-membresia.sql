-- quest252 — caixa, comissões, pagamentos e PII de cliente com CRUD para QUALQUER membro
--
-- A RLS de todo o núcleo financeiro e do cadastro de clientes checava apenas
-- `is_shop_member(shop_id, uid())`: basta pertencer à loja. Só que "pertencer"
-- inclui o papel `professional` — que a própria matriz de acesso do app
-- (`src/lib/rbac-matrix.ts`) nem deixa entrar em `/admin`. O banco, que é a
-- última linha de defesa quando alguém troca o painel por uma chamada HTTP
-- direta ao PostgREST, não sabia nada dessa hierarquia.
--
-- PROVADO por ataque HTTP real em ensaio (dz23-drtest-db, PostgREST com a chave
-- publicável), autenticado como um `professional` de uma loja real:
--   GET    /financial_ledger_entries      -> 200, leu o faturamento do dia
--   GET    /clients?select=phone,email,notes,stripe_customer_id -> 200, PII completa
--   DELETE /clients?id=eq...              -> 200, apagou o cliente
--   POST   /financial_ledger_entries      -> 201, forjou lançamento de R$ 999.999,99
--
-- Nada disso é intenção do produto. Corrige-se ancorando a RLS na MESMA
-- hierarquia que o app já declara:
--   • financeiro (ledger, refunds, settlements, pagamentos)  -> dono/admin
--   • caixa e cadastro de clientes (rotas liberadas p/ recepção) -> equipe
--   • o profissional continua com o que precisa, e SÓ isso:
--       - a PRÓPRIA comissão (professional.comissoes.tsx)
--       - o NOME do cliente dos próprios agendamentos, via RPC de projeção
--         (professional.agenda.tsx) — sem telefone, e-mail, notas ou stripe_id.
--
-- RLS filtra LINHA, não COLUNA (ver a nota da quest234): por isso o profissional
-- NÃO pode ganhar SELECT na tabela `clients` inteira "só para pegar o nome" —
-- viria a PII junto. O nome sai por uma função de projeção que devolve id+name.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) O papel de EQUIPE (o que a recepção pode: /admin/caixa, /admin/clientes…)
--    SECURITY DEFINER porque roda dentro de policy: uma subconsulta em policy é
--    avaliada com o privilégio de QUEM CHAMA (ver [[rls-policy-subquery-runs-as-caller]]).
--    Sem isso, revogar SELECT nas tabelas-base viraria erro 500, não negação.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_shop_staff(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.shops WHERE id = _shop_id AND owner_id = _user_id
  ) OR EXISTS (
    SELECT 1 FROM public.shop_members
    WHERE shop_id = _shop_id AND user_id = _user_id
      AND role IN ('owner', 'admin', 'manager', 'reception')
  );
$function$;

-- O profissional é dono do próprio registro em `professionals`? (para a comissão)
CREATE OR REPLACE FUNCTION public.owns_professional_record(_professional_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND user_id = auth.uid()
  );
$function$;

-- Projeção: nome do cliente APENAS para clientes que aparecem em algum
-- agendamento do próprio profissional que chama. Devolve só id+name.
CREATE OR REPLACE FUNCTION public.client_names_for_my_appointments(_client_ids uuid[])
RETURNS TABLE(id uuid, name text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT DISTINCT c.id, c.name
  FROM public.clients c
  WHERE c.id = ANY(_client_ids)
    AND EXISTS (
      SELECT 1
      FROM public.appointments a
      JOIN public.professionals p ON p.id = a.professional_id
      WHERE a.client_id = c.id AND p.user_id = auth.uid()
    );
$function$;

REVOKE ALL ON FUNCTION public.client_names_for_my_appointments(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_names_for_my_appointments(uuid[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.owns_professional_record(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owns_professional_record(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) FINANCEIRO -> dono/admin (is_shop_owner). /admin/financeiro é owner-only.
--    Fecha leitura E escrita para recepção, gerente e profissional.
-- ─────────────────────────────────────────────────────────────────────────────

-- financial_ledger_entries (a fonte contábil; era gravável por qualquer membro)
DROP POLICY IF EXISTS "financial_ledger_entries: members insert" ON public.financial_ledger_entries;
DROP POLICY IF EXISTS "financial_ledger_entries: members read"   ON public.financial_ledger_entries;
DROP POLICY IF EXISTS "ledger: owners read" ON public.financial_ledger_entries;
CREATE POLICY "ledger: owners read" ON public.financial_ledger_entries
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));
DROP POLICY IF EXISTS "ledger: owners insert" ON public.financial_ledger_entries;
CREATE POLICY "ledger: owners insert" ON public.financial_ledger_entries
  FOR INSERT TO authenticated WITH CHECK (is_shop_owner(shop_id, auth.uid()));

-- payment_refunds
DROP POLICY IF EXISTS "payment_refunds: members insert" ON public.payment_refunds;
DROP POLICY IF EXISTS "payment_refunds: members read"   ON public.payment_refunds;
DROP POLICY IF EXISTS "refunds: owners read" ON public.payment_refunds;
CREATE POLICY "refunds: owners read" ON public.payment_refunds
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));
DROP POLICY IF EXISTS "refunds: owners insert" ON public.payment_refunds;
CREATE POLICY "refunds: owners insert" ON public.payment_refunds
  FOR INSERT TO authenticated WITH CHECK (is_shop_owner(shop_id, auth.uid()));

-- payment_settlements (só leitura no modelo atual)
DROP POLICY IF EXISTS "payment_settlements: members read" ON public.payment_settlements;
DROP POLICY IF EXISTS "settlements: owners read" ON public.payment_settlements;
CREATE POLICY "settlements: owners read" ON public.payment_settlements
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));

-- payment_provider_events (eventos raw de provider)
DROP POLICY IF EXISTS "payment_provider_events: members read" ON public.payment_provider_events;
DROP POLICY IF EXISTS "provider_events: owners read" ON public.payment_provider_events;
CREATE POLICY "provider_events: owners read" ON public.payment_provider_events
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));

-- customer_payments
DROP POLICY IF EXISTS "customer_payments_member_read" ON public.customer_payments;
DROP POLICY IF EXISTS "customer_payments: owners read" ON public.customer_payments;
CREATE POLICY "customer_payments: owners read" ON public.customer_payments
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));

-- tenant_payment_accounts (credenciais/rotas de pagamento do tenant)
DROP POLICY IF EXISTS "tenant_payment_accounts_member_read" ON public.tenant_payment_accounts;
DROP POLICY IF EXISTS "tenant_payment_accounts: owners read" ON public.tenant_payment_accounts;
CREATE POLICY "tenant_payment_accounts: owners read" ON public.tenant_payment_accounts
  FOR SELECT TO authenticated USING (is_shop_owner(shop_id, auth.uid()));

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) COMISSÕES -> escrita já era dono/admin. A LEITURA era de qualquer membro,
--    então um profissional via a comissão dos COLEGAS. Passa a: equipe lê tudo;
--    profissional lê só as próprias linhas.
-- ─────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Comm: members read" ON public.commissions;
DROP POLICY IF EXISTS "Comm: staff read" ON public.commissions;
CREATE POLICY "Comm: staff read" ON public.commissions
  FOR SELECT TO authenticated USING (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "Comm: professional reads own" ON public.commissions;
CREATE POLICY "Comm: professional reads own" ON public.commissions
  FOR SELECT TO authenticated USING (owns_professional_record(professional_id));
-- (a policy "Comm: owner write" ALL com is_shop_owner permanece intacta)

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) CAIXA -> equipe (recepção pode: /admin/caixa). Exclui só o profissional.
-- ─────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "shop members manage cash movements" ON public.cash_movements;
DROP POLICY IF EXISTS "cash_movements: staff manage" ON public.cash_movements;
CREATE POLICY "cash_movements: staff manage" ON public.cash_movements
  FOR ALL TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));

DROP POLICY IF EXISTS "cash_sessions_insert" ON public.cash_register_sessions;
DROP POLICY IF EXISTS "cash_sessions_select" ON public.cash_register_sessions;
DROP POLICY IF EXISTS "cash_sessions_update" ON public.cash_register_sessions;
DROP POLICY IF EXISTS "cash_sessions: staff select" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff select" ON public.cash_register_sessions
  FOR SELECT TO authenticated USING (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "cash_sessions: staff insert" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff insert" ON public.cash_register_sessions
  FOR INSERT TO authenticated WITH CHECK (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "cash_sessions: staff update" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff update" ON public.cash_register_sessions
  FOR UPDATE TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) CADASTRO E PII DE CLIENTE -> equipe (recepção pode: /admin/clientes).
--    Preserva as vias de autoatendimento do próprio cliente (self).
--    O profissional perde o acesso à tabela `clients`; o nome que ele precisa na
--    própria agenda vem da RPC de projeção do bloco 1.
-- ─────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Cli: members write" ON public.clients;
DROP POLICY IF EXISTS "Cli: members read"  ON public.clients;
DROP POLICY IF EXISTS "Cli: staff write" ON public.clients;
CREATE POLICY "Cli: staff write" ON public.clients
  FOR ALL TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "Cli: staff read" ON public.clients;
CREATE POLICY "Cli: staff read" ON public.clients
  FOR SELECT TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()) OR user_id = auth.uid());
-- (as três policies self "Cli: public booking self *" permanecem intactas)

-- client_consents (consentimentos LGPD)
DROP POLICY IF EXISTS "client_consents: members write" ON public.client_consents;
DROP POLICY IF EXISTS "client_consents: members read"  ON public.client_consents;
DROP POLICY IF EXISTS "client_consents: staff write" ON public.client_consents;
CREATE POLICY "client_consents: staff write" ON public.client_consents
  FOR ALL TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "client_consents: staff read" ON public.client_consents;
CREATE POLICY "client_consents: staff read" ON public.client_consents
  FOR SELECT TO authenticated USING (is_shop_staff(shop_id, auth.uid()));

-- client_packages
DROP POLICY IF EXISTS "ClientPkg: members write" ON public.client_packages;
DROP POLICY IF EXISTS "ClientPkg: members read"  ON public.client_packages;
DROP POLICY IF EXISTS "ClientPkg: staff write" ON public.client_packages;
CREATE POLICY "ClientPkg: staff write" ON public.client_packages
  FOR ALL TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "ClientPkg: staff read" ON public.client_packages;
CREATE POLICY "ClientPkg: staff read" ON public.client_packages
  FOR SELECT TO authenticated USING (is_shop_staff(shop_id, auth.uid()));

-- client_photos (fotos de cliente — PII sensível)
DROP POLICY IF EXISTS "client_photos_member_all" ON public.client_photos;
DROP POLICY IF EXISTS "client_photos: staff manage" ON public.client_photos;
CREATE POLICY "client_photos: staff manage" ON public.client_photos
  FOR ALL TO authenticated
  USING (is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (is_shop_staff(shop_id, auth.uid()));

REVOKE ALL ON FUNCTION public.is_shop_staff(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_shop_staff(uuid, uuid) TO authenticated, service_role;
