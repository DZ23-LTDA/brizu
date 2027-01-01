-- Verificação do plano Vitrine (migração 20261124001340): loja sem plano pago
-- nem teste ativo não recebe agendamento. Roda numa transação e DESFAZ tudo.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/vitrine-sem-agendamento.sql
--
-- Usa uma loja existente que esteja pronta para agendar; rode num banco de
-- teste/homologação. O gatilho de appointments só vale para chamadas pela API;
-- aqui confere-se a regra que ele usa (brizu_recurso_liberado 'agenda'). Para
-- exercitar o próprio gatilho, como supabase_admin:
--   SET SESSION AUTHORIZATION authenticator; SET ROLE service_role;
--   INSERT INTO appointments … numa loja Vitrine  → ERRO plan_no_agenda
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_pronta boolean;
  v_faltando text[];
BEGIN
  SELECT s.id INTO v_loja
    FROM public.shops s
    CROSS JOIN LATERAL public.shop_ready_for_bookings(s.id) r
   WHERE r.ready
   LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'nenhuma loja pronta para agendar: a verificação não pode exercer a regra';
  END IF;

  -- 1) teste vencido, plano free: vira Vitrine
  UPDATE public.shops SET plan = 'free', trial_ends_at = now() - interval '1 day' WHERE id = v_loja;
  SELECT r.ready, r.missing INTO v_pronta, v_faltando FROM public.shop_ready_for_bookings(v_loja) r;
  IF v_pronta OR NOT ('plan_no_online_booking' = ANY (v_faltando)) THEN
    RAISE EXCEPTION 'loja Vitrine continuou pronta para agendar';
  END IF;
  IF public.shop_is_bookable(v_loja) THEN
    RAISE EXCEPTION 'loja Vitrine continuou aceitando reserva de horário';
  END IF;
  IF private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'loja Vitrine com agenda liberada (o gatilho deixaria agendar)';
  END IF;

  -- 2) em teste: volta a agendar
  UPDATE public.shops SET trial_ends_at = now() + interval '3 days' WHERE id = v_loja;
  IF NOT (SELECT r.ready FROM public.shop_ready_for_bookings(v_loja) r) THEN
    RAISE EXCEPTION 'loja em teste grátis ficou sem agendamento';
  END IF;

  -- 2b) plano pago ativo (sem teste): agenda e agendamento continuam
  UPDATE public.shops
     SET plan = 'pro', plan_status = 'active', plan_expires_at = now() + interval '30 days',
         trial_ends_at = now() - interval '30 days'
   WHERE id = v_loja;
  IF NOT (SELECT r.ready FROM public.shop_ready_for_bookings(v_loja) r)
     OR NOT private.brizu_recurso_liberado(v_loja, 'agenda')
     OR NOT private.brizu_recurso_liberado(v_loja, 'whatsapp') THEN
    RAISE EXCEPTION 'loja PAGA ficou sem agenda ou sem agendamento';
  END IF;

  -- 2c) pagamento atrasado (até 7 dias), regra já existente antes deste lote:
  --     a equipe continua usando a agenda no painel (carência), mas o
  --     agendamento ONLINE pausa até regularizar (plan_status <> 'active').
  UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = now() - interval '2 days'
   WHERE id = v_loja;
  IF NOT private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'loja em carência ficou sem agenda no painel';
  END IF;
  SELECT r.ready, r.missing INTO v_pronta, v_faltando FROM public.shop_ready_for_bookings(v_loja) r;
  IF v_pronta OR NOT ('plan_not_active' = ANY (v_faltando)) THEN
    RAISE EXCEPTION 'carência: agendamento online deveria pausar (plan_not_active)';
  END IF;
  IF public.shop_is_bookable(v_loja) THEN
    RAISE EXCEPTION 'carência: reserva de horário online deveria pausar';
  END IF;

  -- 3) dz23_plan_state continua igual à conta interna (para quem pode ler)
  IF (SELECT access FROM public.dz23_plan_state(v_loja))
     IS DISTINCT FROM (SELECT access FROM private.brizu_plano_acesso(v_loja)) THEN
    RAISE EXCEPTION 'dz23_plan_state diverge da conta interna';
  END IF;

  RAISE NOTICE 'plano Vitrine sem agendamento OK';
END $$;

ROLLBACK;
