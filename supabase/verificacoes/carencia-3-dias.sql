-- Verificação da carência de 3 dias (migração 20261124001350). Roda numa
-- transação e DESFAZ tudo. SÓ em banco local/de teste (altera uma loja
-- existente dentro da transação).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/carencia-3-dias.sql
--
-- Regra: plano pago vencido há até 3 dias (ainda 'active' ou já 'past_due') =
-- carência (agenda no painel sim, agendamento online não); depois = Vitrine.
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_acesso text;
BEGIN
  SELECT s.id INTO v_loja
    FROM public.shops s
    CROSS JOIN LATERAL public.shop_ready_for_bookings(s.id) r
   WHERE r.ready
   LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'nenhuma loja pronta para agendar: a verificação não pode exercer a regra';
  END IF;

  -- plano pago em dia: tudo liberado
  UPDATE public.shops
     SET plan = 'pro', plan_status = 'active', plan_expires_at = now() + interval '10 days',
         trial_ends_at = now() - interval '30 days'
   WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'FULL' OR NOT private.brizu_recurso_liberado(v_loja, 'link_agendamento') THEN
    RAISE EXCEPTION 'plano em dia deveria ter tudo liberado (%)', v_acesso;
  END IF;

  -- vencido há 1 dia, rotina ainda não marcou ('active'): carência
  UPDATE public.shops SET plan_expires_at = now() - interval '1 day' WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'GRACE' THEN RAISE EXCEPTION 'vencido há 1 dia (active) deveria ser carência: %', v_acesso; END IF;
  IF NOT private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'carência: a agenda no painel deveria continuar';
  END IF;
  IF private.brizu_recurso_liberado(v_loja, 'link_agendamento')
     OR (SELECT r.ready FROM public.shop_ready_for_bookings(v_loja) r) THEN
    RAISE EXCEPTION 'carência: o agendamento online deveria estar pausado';
  END IF;

  -- atrasado mas ainda dentro do período pago (renovação falhou antes): completo
  UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = now() + interval '1 hour'
   WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'FULL' OR NOT private.brizu_recurso_liberado(v_loja, 'link_agendamento') THEN
    RAISE EXCEPTION 'atraso dentro do período pago não pode cortar nada: %', v_acesso;
  END IF;

  -- marcado como atrasado, ainda dentro dos 3 dias: carência
  UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = now() - interval '2 days 23 hours'
   WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'GRACE' THEN RAISE EXCEPTION 'atrasado há menos de 3 dias deveria ser carência: %', v_acesso; END IF;

  -- passou dos 3 dias: Vitrine (atrasado ou ainda 'active')
  UPDATE public.shops SET plan_expires_at = now() - interval '3 days 1 hour' WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'RESTRICTED' OR private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'atrasado há mais de 3 dias deveria virar Vitrine: %', v_acesso;
  END IF;
  UPDATE public.shops SET plan_status = 'active' WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'vencido há mais de 3 dias (active) deveria virar Vitrine: %', v_acesso;
  END IF;

  -- atraso sem data de vencimento: não há carência infinita
  UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = NULL WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'atraso sem data não pode ter carência infinita: %', v_acesso;
  END IF;

  -- lembrete: um só por loja, tipo e vencimento
  INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
  VALUES (v_loja, 'atrasado_dia_1', '2026-01-01T00:00:00Z');
  BEGIN
    INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
    VALUES (v_loja, 'atrasado_dia_1', '2026-01-01T00:00:00Z');
    RAISE EXCEPTION 'lembrete repetido foi aceito';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- sem pagamento confirmado (unpaid), mesmo com teste grátis no prazo: Vitrine
  UPDATE public.shops
     SET plan_status = 'unpaid', plan_expires_at = now() + interval '10 days',
         trial_ends_at = now() + interval '5 days'
   WHERE id = v_loja;
  SELECT access INTO v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'assinatura unpaid não pode receber acesso de teste: %', v_acesso;
  END IF;

  RAISE NOTICE 'carência de 3 dias OK';
END $$;

ROLLBACK;
