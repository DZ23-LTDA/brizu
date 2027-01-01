-- Comprovante na conta só para quem pagou (R64, ataque no papel, seção 7), com devolução em andamento e
-- todos os pagamentos do atendimento.
--
-- Furo: a 3270 usava eh_agendamento_do_usuario (quem agendou OU a conta ligada à ficha). Com número de
-- telefone reciclado, telefone de ficha trocado pela equipe ou um convidado que usa a ficha de outra
-- pessoa, a conta da ficha lia um pagamento que não fez.
-- Regra (decisão do orquestrador, opção (b), reversível pela dona): na conta, só quem FEZ o agendamento logada
-- (appointments.agendado_por) lê o comprovante. Sem agendado_por não há como provar quem pagou: a conta não vê
-- (a tela diz para pedir ao estabelecimento, sem revelar se há pagamento). O convidado continua lendo pelo
-- token da tela de pagamento (3271).
-- Para ninguém que agendou logado ficar sem o seu: o gatilho a1_brizu_agendado_por_da_conta preenche
-- agendado_por quando a pessoa logada cria um atendimento na PRÓPRIA ficha por qualquer caminho (a função
-- book_appointment_customer não gravava). O que dá a posse é SER QUEM CRIOU (auth.uid() no momento do
-- INSERT), não o vínculo da ficha: a equipe criando na ficha de um cliente não preenche nada. Atendimentos
-- antigos sem agendado_por continuam sem.
-- Estorno pedido e ainda não confirmado (customer_payment_refunds RESERVED ou PENDING) sai como
-- "devolucao_em_andamento", nunca só "pago". Dois pagamentos no atendimento: os dois.
-- Formato novo (conta e convidado): {"comprovantes": [...]} do mais novo para o mais antigo, ou NULL.
-- O app novo sobe junto com esta migração.
-- Desfazer: docs/deploy/rollback/20261124003272-desfaz-comprovante-so-de-quem-pagou.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.brizu_agendado_por_da_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF NEW.agendado_por IS NULL AND auth.uid() IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.clients AS c
                  WHERE c.id = NEW.client_id AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())) THEN
    NEW.agendado_por := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_agendado_por_da_conta() FROM PUBLIC, anon, authenticated;
-- a1_: depois do a0_brizu_agendado_por_protegido (que confere o que o cliente mandou); este só completa
DROP TRIGGER IF EXISTS a1_brizu_agendado_por_da_conta ON public.appointments;
CREATE TRIGGER a1_brizu_agendado_por_da_conta
  BEFORE INSERT ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_agendado_por_da_conta();

-- Os pagamentos que receberam dinheiro deste atendimento, do mais novo para o mais antigo.
-- Sem posse: quem chama prova.
CREATE OR REPLACE FUNCTION private.brizu_comprovantes_do_atendimento(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a record;
  v_loja text;
  v_servico text;
  v_cnpj text;
  v_razao text;
  v_fuso text;
  v_lista jsonb;
BEGIN
  SELECT ap.id, ap.shop_id, ap.starts_at, ap.service_id INTO a
    FROM public.appointments ap WHERE ap.id = _appointment_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT s.name, s.cnpj, s.legal_name, s.timezone INTO v_loja, v_cnpj, v_razao, v_fuso
    FROM public.shops s WHERE s.id = a.shop_id;
  v_cnpj := upper(regexp_replace(COALESCE(v_cnpj, ''), '[^0-9A-Za-z]', '', 'g'));
  IF v_cnpj !~ '^[0-9A-Z]{12}[0-9]{2}$' THEN
    v_cnpj := NULL;
  END IF;
  v_razao := private.brizu_sem_cpf(v_razao);
  v_loja := COALESCE(private.brizu_sem_cpf(v_loja), 'Estabelecimento');
  IF v_fuso IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = v_fuso) THEN
    v_fuso := 'America/Sao_Paulo';
  END IF;
  SELECT sv.name INTO v_servico FROM public.services sv WHERE sv.id = a.service_id;

  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'numero', upper(left(replace(cp.id::text, '-', ''), 8)),
           'pago_em', COALESCE(cp.paid_at, cp.created_at),
           'valor_centavos', cp.amount_cents,
           'tipo', CASE WHEN cp.deposit_amount_cents IS NOT NULL THEN 'sinal' ELSE 'pagamento' END,
           'estornado_centavos', cp.refunded_cents,
           'estorno_em_andamento_centavos', NULLIF(ab.soma, 0),
           'estado', CASE
                       WHEN cp.status = 'CHARGEBACK' THEN 'contestado'
                       WHEN ab.soma > 0 THEN 'devolucao_em_andamento'
                       WHEN cp.status = 'PAID' THEN 'pago'
                       WHEN cp.status = 'PARTIALLY_REFUNDED' THEN 'estornado_em_parte'
                       ELSE 'estornado'
                     END,
           'metodo', cp.method,
           'moeda', cp.currency,
           'estabelecimento', v_loja,
           'servico', COALESCE(NULLIF(cp.service_name, ''), v_servico),
           'horario', a.starts_at,
           'fuso', v_fuso,
           'cnpj', v_cnpj,
           'razao_social', v_razao
         )) ORDER BY cp.created_at DESC, cp.id DESC)
    INTO v_lista
    FROM public.customer_payments cp
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(r.amount_cents), 0)::integer AS soma
        FROM public.customer_payment_refunds r
       WHERE r.payment_id = cp.id AND r.status IN ('RESERVED', 'PENDING')
    ) ab
   WHERE cp.appointment_id = a.id
     AND cp.shop_id = a.shop_id
     AND cp.provider = 'STRIPE'
     AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK');
  RETURN v_lista;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comprovantes_do_atendimento(uuid) FROM PUBLIC, anon, authenticated;

-- o montador que o convidado (3271) já usa: todos os pagamentos, no formato novo
CREATE OR REPLACE FUNCTION private.brizu_montar_comprovante(_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE WHEN lista IS NULL THEN NULL ELSE jsonb_build_object('comprovantes', lista) END
    FROM (SELECT private.brizu_comprovantes_do_atendimento(_appointment_id) AS lista) t
$$;
REVOKE ALL ON FUNCTION private.brizu_montar_comprovante(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.brizu_comprovante_do_sinal(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR _appointment_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.appointments ap
                     WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_montar_comprovante(_appointment_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_comprovante_do_sinal(uuid) IS
  'Comprovantes dos pagamentos de UM agendamento para a conta que o agendou logada (agendado_por), ou NULL (20261124003272).';
REVOKE ALL ON FUNCTION public.brizu_comprovante_do_sinal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_comprovante_do_sinal(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_agendamentos_com_comprovante(_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(array_agg(DISTINCT ap.id), ARRAY[]::uuid[])
    FROM public.appointments ap
   WHERE auth.uid() IS NOT NULL
     AND ap.id = ANY (_ids[1:100])
     AND ap.agendado_por = auth.uid()
     AND EXISTS (
       SELECT 1
         FROM public.customer_payments cp
        WHERE cp.appointment_id = ap.id
          AND cp.shop_id = ap.shop_id
          AND cp.provider = 'STRIPE'
          AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
     );
$$;
REVOKE ALL ON FUNCTION public.brizu_agendamentos_com_comprovante(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_agendamentos_com_comprovante(uuid[]) TO authenticated;

-- O balcão: quem cuida do atendimento (dona, sócia, gerência e recepção DO estabelecimento) abre o mesmo
-- comprovante do cliente. Profissional não (veria valores dos colegas). NULL = sem permissão; lista vazia =
-- não há pagamento pela internet neste atendimento.
CREATE OR REPLACE FUNCTION public.brizu_comprovante_pela_equipe(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR _appointment_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.appointments ap
      JOIN public.shops s ON s.id = ap.shop_id
     WHERE ap.id = _appointment_id
       AND (s.owner_id = auth.uid() OR EXISTS (
             SELECT 1 FROM public.shop_members m
              WHERE m.shop_id = s.id AND m.user_id = auth.uid()
                AND m.role IN ('owner', 'admin', 'manager', 'reception')))
  ) THEN
    RETURN NULL;
  END IF;
  RETURN COALESCE(private.brizu_montar_comprovante(_appointment_id), jsonb_build_object('comprovantes', '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_comprovante_pela_equipe(uuid) IS
  'Comprovantes de um atendimento para dona, sócia, gerência e recepção do estabelecimento; NULL para os demais (20261124003272).';
REVOKE ALL ON FUNCTION public.brizu_comprovante_pela_equipe(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_comprovante_pela_equipe(uuid) TO authenticated;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_comprovante_pela_equipe(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não lê o comprovante da equipe';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_agendamentos_com_comprovante(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas nas funções do comprovante';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
