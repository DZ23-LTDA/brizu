-- Recibo da comanda na conta do cliente (item 1.170, 2º commit da 3277).
--   * posse: só a conta que FEZ o agendamento (appointments.agendado_por), a mesma regra do comprovante
--     (3272). Ficha ligada pelo telefone não dá posse: quem herdou o número e entra com OUTRA conta não lê.
--     NÃO cobre a conta nascida do WhatsApp (sem e-mail): hoje o código entrega a quem recebeu o número a
--     MESMA conta, e agendado_por confere. Quem fecha isso é a 3434 (número que pode ter mudado de dono abre
--     conta nova); esta migração não vai ao principal sem ela ou sem barreira própria.
--   * situação de agora: devoluções do balcão que não foram desfeitas e estornos pela internet.
--   * sai o que o cliente precisa: itens, somas, forma, quem atendeu e os dados do estabelecimento. Não sai nome
--     de cliente, motivo de devolução nem quem da equipe registrou.
--   * plano vencido não esconde: é leitura, sem o portão de escrita.
-- Prova: tests/sql/recibo-do-cliente.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_meus_recibos(_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(array_agg(DISTINCT ap.id), ARRAY[]::uuid[])
    FROM public.appointments ap
    JOIN public.comandas k
      ON k.appointment_id = ap.id AND k.shop_id = ap.shop_id AND k.status = 'closed'
   WHERE auth.uid() IS NOT NULL
     AND ap.id = ANY (_ids[1:100])
     AND ap.agendado_por = auth.uid()
$$;
COMMENT ON FUNCTION public.brizu_meus_recibos(uuid[]) IS
  'Brizu 3430: quais destes agendamentos, feitos pela conta de quem chama, têm comanda fechada.';
REVOKE ALL ON FUNCTION public.brizu_meus_recibos(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_meus_recibos(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_meu_recibo(_appointment_id uuid)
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
  SELECT c.* INTO k
    FROM public.appointments ap
    JOIN public.comandas c
      ON c.appointment_id = ap.id AND c.shop_id = ap.shop_id AND c.status = 'closed'
   WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
   ORDER BY c.closed_at DESC, c.id
   LIMIT 1;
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
    'comanda', jsonb_build_object(
      'id', k.id,
      'closed_at', k.closed_at,
      'total_cents', k.total_cents,
      'discount_cents', k.discount_cents,
      'pago_online_cents', k.pago_online_cents,
      'payment_method', k.payment_method,
      'profissional', (SELECT p.name FROM public.professionals p WHERE p.id = k.professional_id)),
    'itens', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity, 'total_cents', i.total_cents)
                       ORDER BY i.created_at, i.id)
        FROM public.comanda_items i WHERE i.comanda_id = k.id), '[]'::jsonb),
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
COMMENT ON FUNCTION public.brizu_meu_recibo(uuid) IS
  'Brizu 3430: recibo da comanda fechada de um agendamento, para a conta que o fez; NULL para os demais.';
REVOKE ALL ON FUNCTION public.brizu_meu_recibo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_meu_recibo(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
