-- Brizu 1.277: um só corpo de dados do cupom não fiscal, com duas portas.
--   * private.brizu_cupom_dados: os dados (o corpo que era de brizu_meu_recibo, 003430 + 003517);
--   * public.brizu_cupom_da_comanda: a equipe. Dona, sócia e gerente, qualquer dia; recepção, só a fechada no dia
--     (a mesma regra com que ela lê a comanda, 002210). Profissional não, como hoje. Só o primeiro nome do cliente;
--   * public.brizu_meu_recibo: o cliente que fez o agendamento, na sessão que enxerga a ficha (003496).
-- brizu_emitente_da_comanda e brizu_sessao_da_comanda ficam para o app anterior durante a publicação.
-- Depende de 003430, 003479 e 003517. Subir a migração ANTES do app.
-- Prova: tests/sql/cupom-da-comanda.sql. Roteiro: item 1.277.
-- Rollback: docs/deploy/rollback/20261124003609-desfaz-cupom-da-comanda.sql (antes dos da 003517 e da 003496).
BEGIN;

SET LOCAL lock_timeout = '10s';

-- plpgsql só resolve os nomes ao rodar: sem esta conferência a falta apareceria no primeiro recibo
DO $$
BEGIN
  IF to_regprocedure('public.brizu_sessao_ve(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION '3609: aplique antes a 003479 (public.brizu_sessao_ve)';
  END IF;
  IF to_regprocedure('private.brizu_formas_da_receita(uuid)') IS NULL OR to_regclass('private.brizu_gorjetas') IS NULL THEN
    RAISE EXCEPTION '3609: aplique antes a 003465 e a 003483';
  END IF;
END $$;

-- ── o corpo único ────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_cupom_dados(_comanda_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  k public.comandas%ROWTYPE;
  s public.shops%ROWTYPE;
  v_fuso text;
BEGIN
  SELECT c.* INTO k FROM public.comandas c WHERE c.id = _comanda_id AND c.status = 'closed';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO s FROM public.shops WHERE id = k.shop_id;
  v_fuso := s.timezone;
  IF v_fuso IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = v_fuso) THEN
    v_fuso := 'America/Sao_Paulo';
  END IF;

  -- nome, razão social e CNPJ pela mesma regra do recibo da equipe (003427)
  RETURN private.brizu_emitente(k.shop_id) || jsonb_build_object(
    'fuso', v_fuso,
    'pacote', private.brizu_sessao_de_pacote(k.appointment_id),
    'comanda', jsonb_build_object(
      'id', k.id,
      'closed_at', k.closed_at,
      'total_cents', k.total_cents,
      'discount_cents', k.discount_cents,
      'pago_online_cents', k.pago_online_cents,
      'payment_method', k.payment_method,
      'profissional', (SELECT p.name FROM public.professionals p WHERE p.id = k.professional_id)),
    'itens', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity, 'total_cents', i.total_cents,
                                          'unit_price_cents', i.unit_price_cents)
                       ORDER BY i.created_at, i.id)
        FROM public.comanda_items i WHERE i.comanda_id = k.id), '[]'::jsonb),
    'formas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('forma', y.forma, 'centavos', y.centavos) ORDER BY y.forma)
        FROM (SELECT x.key AS forma, sum(x.value::text::integer) AS centavos
                FROM public.finance_entries f
               CROSS JOIN LATERAL jsonb_each(private.brizu_formas_da_receita(f.id)) x
               WHERE f.comanda_id = k.id AND f.shop_id = k.shop_id AND f.kind = 'income'
               GROUP BY x.key) y), '[]'::jsonb),
    'gorjetas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('nome', g.profissional_nome, 'centavos', g.valor_cents, 'forma', g.forma,
                                          'devolvida', g.devolvida_em IS NOT NULL) ORDER BY g.registrada_em, g.id)
        FROM private.brizu_gorjetas g
       WHERE g.comanda_id = k.id AND g.shop_id = k.shop_id), '[]'::jsonb),
    'devolucoes', coalesce((
      SELECT jsonb_agg(jsonb_build_object('centavos', d.valor_cents, 'forma', d.forma) ORDER BY d.feita_em, d.id)
        FROM private.brizu_devolucoes_de_balcao d
       WHERE d.comanda_id = k.id AND d.desfeita_em IS NULL), '[]'::jsonb),
    'estornado_cents', (
      SELECT coalesce(sum(cp.refunded_cents), 0)::integer
        FROM public.customer_payments cp
       WHERE cp.appointment_id = k.appointment_id AND cp.shop_id = k.shop_id AND cp.provider = 'STRIPE'
         AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')),
    'em_andamento_cents', (
      SELECT coalesce(sum(r.amount_cents), 0)::integer
        FROM public.customer_payments cp
        JOIN public.customer_payment_refunds r ON r.payment_id = cp.id AND r.status IN ('RESERVED', 'PENDING')
       WHERE cp.appointment_id = k.appointment_id AND cp.shop_id = k.shop_id AND cp.provider = 'STRIPE'));
END;
$$;
COMMENT ON FUNCTION private.brizu_cupom_dados(uuid) IS
  'Brizu 3609: os dados do cupom de uma comanda fechada. Não confere quem lê: a porta confere antes.';
REVOKE ALL ON FUNCTION private.brizu_cupom_dados(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ── a porta da equipe ────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_cupom_da_comanda(_comanda_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  k public.comandas%ROWTYPE;
  v_cliente text;
BEGIN
  SELECT c.* INTO k FROM public.comandas c WHERE c.id = _comanda_id AND c.status = 'closed';
  -- comanda que não existe, aberta ou que a pessoa não lê: a mesma resposta vazia
  IF NOT FOUND OR auth.uid() IS NULL
     OR (public.is_shop_manager(k.shop_id, auth.uid())
         OR (public.is_shop_staff(k.shop_id, auth.uid())
             AND k.closed_at >= public.brizu_inicio_do_dia_da_loja(k.shop_id)
             AND k.closed_at <= statement_timestamp())) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  -- só o primeiro nome. Nome com CPF no meio ou que é só um número de telefone não vai para o papel
  SELECT split_part(private.brizu_sem_cpf(c.name), ' ', 1) INTO v_cliente
    FROM public.clients c WHERE c.id = k.client_id AND c.shop_id = k.shop_id;
  RETURN private.brizu_cupom_dados(k.id)
         || jsonb_build_object('cliente', CASE WHEN v_cliente ~ '[[:alpha:]]' THEN v_cliente END);
END;
$$;
COMMENT ON FUNCTION public.brizu_cupom_da_comanda(uuid) IS
  'Brizu 3609: cupom da comanda fechada para a equipe (gestão sempre; recepção só no dia); NULL para os demais.';
REVOKE ALL ON FUNCTION public.brizu_cupom_da_comanda(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_cupom_da_comanda(uuid) TO authenticated;

-- ── a porta do cliente: a posse não muda ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.brizu_meu_recibo(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_comanda uuid;
BEGIN
  SELECT c.id INTO v_comanda
    FROM public.appointments ap
    JOIN public.comandas c
      ON c.appointment_id = ap.id AND c.shop_id = ap.shop_id AND c.status = 'closed'
   WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)
   ORDER BY c.closed_at DESC, c.id
   LIMIT 1;
  RETURN private.brizu_cupom_dados(v_comanda);
END;
$$;
COMMENT ON FUNCTION public.brizu_meu_recibo(uuid) IS
  'Brizu 3609: recibo da comanda fechada de um agendamento, para a conta que o fez; NULL para os demais.';

COMMIT;

NOTIFY pgrst, 'reload schema';
