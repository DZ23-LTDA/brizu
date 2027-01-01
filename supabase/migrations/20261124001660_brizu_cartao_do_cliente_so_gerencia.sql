-- =============================================================================
-- Cartão salvo do cliente: só a DONA ou a GERÊNCIA da loja mexe (correção 2c).
--
-- Decisão do orquestrador (2026-11-30): cobrar o cartão de um cliente sem ele
-- presente é decisão de dinheiro, não de recepção. As server functions
-- (src/lib/revenue-charges.functions.ts) passam a exigir
-- `brizu_gerencia_da_loja` (dona, membro owner/admin/manager DAQUELA loja; sem o
-- super_admin da plataforma) para cadastrar cartão e cobrar falta.
--
-- Mas o banco deixava a equipe inteira gravar essas colunas direto pela API:
-- a política "Cli: staff write" usa `is_shop_staff` (inclui recepção) e o
-- gatilho `clients_guard_sensitive_columns` só protege de quem NÃO é membro.
-- Uma recepção podia trocar `stripe_customer_id` / `default_payment_method_id`
-- de um cliente sem passar pelo servidor.
--
-- Este gatilho fecha isso no banco: as duas colunas só são gravadas pela
-- sessão do servidor (o fluxo de cadastro de cartão, que exige
-- `brizu_gerencia_da_loja` e confere os ids na Stripe), e cliente com cartão
-- salvo não muda de loja. Sessão do servidor (service_role,
-- postgres, supabase_admin) segue livre: é por onde o fluxo de verdade grava,
-- já conferido pela server function. O resto da ficha do cliente continua
-- editável pela equipe como antes. Recusa com 42501, sem trocar o valor em
-- silêncio.
-- =============================================================================

-- Regra ÚNICA "dona ou gerência" para dinheiro do cliente (cartão salvo e
-- cobrança de falta): a dona (shops.owner_id) ou membro owner/admin/manager
-- DAQUELA loja. Diferente de is_shop_manager, NÃO inclui o super_admin da
-- plataforma (achado do Codex): operar o cartão de um cliente é da loja.
-- O servidor (src/lib/revenue-charges.functions.ts) usa esta mesma função.
CREATE OR REPLACE FUNCTION public.brizu_gerencia_da_loja(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT _shop_id IS NOT NULL AND _user_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = _user_id)
    OR EXISTS (
      SELECT 1 FROM public.shop_members m
       WHERE m.shop_id = _shop_id AND m.user_id = _user_id
         AND m.role IN ('owner', 'admin', 'manager')
    )
  );
$$;

REVOKE ALL ON FUNCTION public.brizu_gerencia_da_loja(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gerencia_da_loja(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_cartao_do_cliente_so_gerencia()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- cliente com cartão salvo NÃO muda de loja pela API (nem por gerência das
  -- duas lojas): a gerência da loja de destino passaria a cobrar o cartão.
  -- Independe do gatilho clients_self_update_guard, que hoje já devolve o
  -- shop_id antigo; aqui a recusa é explícita e própria do cartão.
  IF TG_OP = 'UPDATE' AND NEW.shop_id IS DISTINCT FROM OLD.shop_id
     AND (OLD.stripe_customer_id IS NOT NULL OR OLD.default_payment_method_id IS NOT NULL) THEN
    RAISE EXCEPTION 'cliente com cartão salvo não muda de loja'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.stripe_customer_id IS NULL AND NEW.default_payment_method_id IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.stripe_customer_id IS NOT DISTINCT FROM OLD.stripe_customer_id
        AND NEW.default_payment_method_id IS NOT DISTINCT FROM OLD.default_payment_method_id THEN
    RETURN NEW;
  END IF;

  -- os ids da Stripe do cliente só são gravados pelo SERVIDOR (achado do
  -- Codex): as server functions exigem dona ou gerência (brizu_gerencia_da_loja)
  -- e conferem na Stripe que o customer e o cartão são deste cliente. Gravar
  -- direto pela API, nem a dona: um id de outro cliente viraria cobrança.
  RAISE EXCEPTION 'o cartão salvo do cliente só é gravado pelo servidor (cadastro de cartão)'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_cartao_do_cliente_so_gerencia() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_brizu_cartao_do_cliente_so_gerencia ON public.clients;
CREATE TRIGGER trg_brizu_cartao_do_cliente_so_gerencia
  BEFORE INSERT OR UPDATE OF stripe_customer_id, default_payment_method_id, shop_id ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.brizu_cartao_do_cliente_so_gerencia();

COMMENT ON FUNCTION public.brizu_cartao_do_cliente_so_gerencia() IS
  'Correção 2c: stripe_customer_id e default_payment_method_id de clients só pela sessão do servidor (cadastro de cartão com brizu_gerencia_da_loja), e cliente com cartão não muda de loja.';

-- -----------------------------------------------------------------------------
-- Falta em cobrança ('pending') fica CONGELADA para quem não é o servidor
-- (achado do Codex): entre a reserva e a resposta da Stripe, ninguém troca
-- valor, loja, cliente, agendamento, status nem o PaymentIntent pela API, nem
-- apaga a falta (em cobrança ou já paga). A
-- política "owners write no_show" deixa a dona gravar o evento; sem esta
-- trava, uma edição no meio faria a Stripe cobrar um retrato e o banco guardar
-- outro. Recusa com 42501.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.brizu_falta_em_cobranca_congelada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  -- apagar a falta em cobrança ou já paga perde o vínculo com o PaymentIntent
  -- e deixaria registrar (e cobrar) a mesma falta de novo
  IF TG_OP = 'DELETE' THEN
    IF OLD.charge_status IN ('pending', 'paid') THEN
      RAISE EXCEPTION 'falta em cobrança ou já paga não pode ser apagada'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  -- só o fluxo de cobrança (servidor) leva uma falta para 'pending' ou 'paid'
  IF NEW.charge_status IS DISTINCT FROM OLD.charge_status
     AND NEW.charge_status IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'falta em cobrança não pode ser alterada agora'
      USING ERRCODE = '42501';
  END IF;
  -- em cobrança OU já paga: congelada (reabrir uma falta paga deixaria
  -- cobrá-la de novo; achado do DeepSeek)
  IF OLD.charge_status IN ('pending', 'paid') AND (
       NEW.charge_amount IS DISTINCT FROM OLD.charge_amount
    OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
    OR NEW.client_id IS DISTINCT FROM OLD.client_id
    OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
    OR NEW.charge_status IS DISTINCT FROM OLD.charge_status
    OR NEW.stripe_payment_intent_id IS DISTINCT FROM OLD.stripe_payment_intent_id
  ) THEN
    RAISE EXCEPTION 'falta em cobrança não pode ser alterada agora'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_falta_em_cobranca_congelada() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_brizu_falta_em_cobranca_congelada ON public.barber_no_show_events;
CREATE TRIGGER trg_brizu_falta_em_cobranca_congelada
  BEFORE UPDATE OR DELETE ON public.barber_no_show_events
  FOR EACH ROW EXECUTE FUNCTION public.brizu_falta_em_cobranca_congelada();
