-- Desfaz 20261124003609: brizu_meu_recibo volta a montar os dados (003430 + 003496 + 003517) e somem o corpo único
-- e a porta da equipe. Voltar primeiro o app. ANTES dos desfazeres da 003517 e da 003496, que trocam trechos dela.
-- Para aplicar a 003609 de novo depois disto: tire a versão 20261124003609 de supabase_migrations.schema_migrations e
-- rode a migração ANTES de publicar o app novo. Só republicar o app não recria as funções.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- plpgsql só resolve os nomes ao rodar: fora de ordem, o recibo antigo quebraria só no primeiro cliente
DO $$
BEGIN
  IF to_regprocedure('public.brizu_sessao_ve(uuid,timestamptz)') IS NULL
     OR to_regprocedure('private.brizu_formas_da_receita(uuid)') IS NULL OR to_regclass('private.brizu_gorjetas') IS NULL
     OR to_regclass('private.brizu_devolucoes_de_balcao') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'private'::regnamespace AND proname = 'brizu_emitente')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'private'::regnamespace AND proname = 'brizu_sessao_de_pacote') THEN
    RAISE EXCEPTION 'desfazer da 3609 fora de ordem: rode-o antes dos desfazeres das migrações anteriores a ela';
  END IF;
END $$;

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
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)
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
COMMENT ON FUNCTION public.brizu_meu_recibo(uuid) IS
  'Brizu 3430: recibo da comanda fechada de um agendamento, para a conta que o fez; NULL para os demais.';

DROP FUNCTION public.brizu_cupom_da_comanda(uuid);
DROP FUNCTION private.brizu_cupom_dados(uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
