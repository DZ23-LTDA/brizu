-- Verificação da gravação atômica do estado da assinatura (migração
-- 20261124001370 e 20261124001380). Roda numa transação e DESFAZ tudo. Só em banco local/de teste.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/estado-assinatura-atomico.sql
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  r record;
  v_ini timestamptz := date_trunc('second', now()) - interval '1 day';
  v_fim timestamptz := date_trunc('second', now()) + interval '29 days';
BEGIN
  SELECT id INTO v_loja FROM public.shops LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'sem loja para verificar'; END IF;

  -- em dia: vencimento = fim do período
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(v_loja, 'active', 'pro', 'monthly', v_ini, v_fim);
  IF NOT r.gravado OR r.vencimento <> v_fim THEN RAISE EXCEPTION 'active deveria gravar o fim do período'; END IF;

  -- atraso: conta do início do período (vencimento não pago), não do fim
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(v_loja, 'past_due', 'pro', 'monthly', v_ini, v_fim);
  IF r.vencimento <> v_ini THEN RAISE EXCEPTION 'past_due deveria ancorar no início do período: %', r.vencimento; END IF;

  -- evento repetido do atraso com início mais novo: NÃO reinicia a carência
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(v_loja, 'past_due', 'pro', 'monthly', now(), v_fim);
  IF r.vencimento <> v_ini THEN RAISE EXCEPTION 'past_due repetido não pode avançar o vencimento: %', r.vencimento; END IF;

  -- fatura falhou antes do fim do período pago: vencimento = fim do pago (futuro)
  UPDATE public.shops SET plan_status = 'active', plan_expires_at = now() + interval '1 hour' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'pro', 'monthly', now() + interval '1 hour', now() + interval '31 days');
  IF r.vencimento <= now() THEN
    RAISE EXCEPTION 'atraso antecipado não pode cortar antes do fim do período pago: %', r.vencimento;
  END IF;

  -- atraso sem fatura em aberto (início desconhecido) e vencimento futuro: mantém
  UPDATE public.shops SET plan_status = 'active', plan_expires_at = date_trunc('second', now()) + interval '20 days' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(v_loja, 'past_due', 'pro', 'monthly', NULL, NULL);
  IF r.vencimento <> date_trunc('second', now()) + interval '20 days' THEN
    RAISE EXCEPTION 'atraso sem período não pago conhecido não pode mudar o vencimento: %', r.vencimento;
  END IF;

  -- pagou: volta a active com o novo fim
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(v_loja, 'active', 'pro', 'monthly', v_ini, v_fim);
  IF r.vencimento <> v_fim THEN RAISE EXCEPTION 'pagamento deveria gravar o novo fim'; END IF;

  -- rotina com leitura velha (esperava active vencida em v_ini): nada gravado
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'pro', 'monthly', v_ini, v_ini, 'active', v_ini);
  IF r.gravado THEN RAISE EXCEPTION 'rotina com leitura velha não pode sobrescrever a renovação'; END IF;
  IF (SELECT plan_status FROM public.shops WHERE id = v_loja) <> 'active' THEN
    RAISE EXCEPTION 'a renovação deveria continuar valendo';
  END IF;

  -- versão começa vazia: a 1ª gravação versionada a preenche
  UPDATE public.shops SET plan_estado_versao = NULL WHERE id = v_loja;

  -- versão: retrato consultado antes (past_due) chegando depois do novo (active) é recusado
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'pro', 'monthly', v_ini, v_fim, NULL, NULL, now());
  IF NOT r.gravado THEN RAISE EXCEPTION 'estado novo deveria gravar'; END IF;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'pro', 'monthly', v_ini, v_fim, NULL, NULL, now() - interval '1 second');
  IF r.gravado OR (SELECT plan_status FROM public.shops WHERE id = v_loja) <> 'active' THEN
    RAISE EXCEPTION 'retrato velho da Stripe não pode apagar o pagamento';
  END IF;
  IF (SELECT plan_estado_versao FROM public.shops WHERE id = v_loja) IS NULL THEN
    RAISE EXCEPTION 'a 1ª gravação versionada deveria preencher a versão';
  END IF;

  -- Pix em dia não é rebaixado por falha da assinatura antiga de cartão
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'pro', 'monthly', now() + interval '30 days', now() + interval '30 days',
    NULL, NULL, NULL, 'woovi');
  IF NOT r.gravado THEN RAISE EXCEPTION 'Pix deveria gravar'; END IF;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'pro', 'monthly', now() - interval '1 day', now() + interval '29 days',
    NULL, NULL, now() + interval '1 hour', 'stripe', 'stripe');
  IF r.gravado OR (SELECT plan_status FROM public.shops WHERE id = v_loja) <> 'active' THEN
    RAISE EXCEPTION 'falha do cartão antigo não pode rebaixar plano pago por Pix';
  END IF;
  -- mas rebaixa quando o plano atual veio da própria Stripe
  UPDATE public.shops SET plan_origem = 'stripe', plan_estado_versao = NULL WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'pro', 'monthly', now() - interval '1 day', now() + interval '29 days',
    NULL, NULL, now(), 'stripe', 'stripe');
  IF NOT r.gravado THEN RAISE EXCEPTION 'atraso da própria Stripe deveria gravar'; END IF;

  -- loja em dia SEM origem conhecida e com Pix cobrindo hoje: Stripe não rebaixa
  INSERT INTO public.pix_charges (shop_id, plan_code, amount_cents, correlation_id, status, paid_at)
  VALUES (v_loja, 'pro_monthly', 101, gen_random_uuid()::text, 'paid', now() - interval '2 days');
  UPDATE public.shops SET plan_status = 'active', plan_origem = NULL, plan_estado_versao = NULL,
         plan_expires_at = now() + interval '10 days' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'canceled', 'pro', 'monthly', NULL, NULL, NULL, NULL, now(), 'stripe', 'stripe');
  IF r.gravado THEN RAISE EXCEPTION 'origem desconhecida com Pix vigente não pode ser rebaixada'; END IF;
  DELETE FROM public.pix_charges WHERE shop_id = v_loja AND amount_cents = 101;
  -- ...e SEM Pix cobrindo hoje: a Stripe rebaixa (nada pago a proteger)
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'canceled', 'pro', 'monthly', NULL, NULL, NULL, NULL, now(), 'stripe', 'stripe');
  IF NOT r.gravado THEN RAISE EXCEPTION 'origem desconhecida sem Pix deveria ser rebaixável'; END IF;
  UPDATE public.shops SET plan_status = 'active' WHERE id = v_loja;

  -- loja em teste (trialing) conta como em dia
  UPDATE public.shops SET plan_status = 'trialing', plan_origem = 'woovi',
         plan_expires_at = now() + interval '7 days' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'canceled', 'pro', 'monthly', NULL, NULL, NULL, NULL, now(), 'stripe', 'stripe');
  IF r.gravado THEN RAISE EXCEPTION 'loja em teste não pode ser rebaixada por outro gateway'; END IF;
  UPDATE public.shops SET plan_status = 'active' WHERE id = v_loja;

  -- plano ativo SEM vencimento conta como em dia
  UPDATE public.shops SET plan_origem = 'woovi', plan_expires_at = NULL WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'canceled', 'pro', 'monthly', NULL, NULL, NULL, NULL, now(), 'stripe', 'stripe');
  IF r.gravado THEN RAISE EXCEPTION 'plano ativo sem vencimento não pode ser rebaixado por outro gateway'; END IF;

  -- override transacional: grava override + loja + auditoria; um só ativo
  DECLARE
    o1 uuid;
    o2 uuid;
    dono uuid := (SELECT owner_id FROM public.shops WHERE id = v_loja);
  BEGIN
    o1 := (public.brizu_criar_override(v_loja, 'pro', 'manual', 'grant', 'teste 1', 0, now() + interval '30 days', dono)->>'id')::uuid;
    o2 := (public.brizu_criar_override(v_loja, 'starter', 'manual', 'cancel', 'teste 2', 0, NULL, dono)->>'id')::uuid;
    IF (SELECT active FROM public.subscription_overrides WHERE id = o1)
       OR NOT (SELECT active FROM public.subscription_overrides WHERE id = o2) THEN
      RAISE EXCEPTION 'só o override mais novo deveria ficar ativo';
    END IF;
    IF (SELECT plan_status FROM public.shops WHERE id = v_loja) <> 'canceled' THEN
      RAISE EXCEPTION 'o override deveria gravar o estado da loja';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.integration_logs
                    WHERE shop_id = v_loja AND payload->>'overrideId' = o2::text) THEN
      RAISE EXCEPTION 'o override deveria gravar a auditoria';
    END IF;
    -- só o servidor cria override
    IF has_function_privilege('authenticated',
         'public.brizu_criar_override(uuid,text,text,text,text,integer,timestamptz,uuid)', 'EXECUTE')
       OR has_function_privilege('anon',
         'public.brizu_criar_override(uuid,text,text,text,text,integer,timestamptz,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'brizu_criar_override não pode ser chamada por usuários';
    END IF;
    -- loja inexistente: nada grava (nem o override)
    BEGIN
      PERFORM public.brizu_criar_override(gen_random_uuid(), 'pro', 'manual', 'grant', 'x', 0, NULL, dono);
      RAISE EXCEPTION 'loja inexistente deveria falhar';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'brizu_criar_override: loja inexistente%' THEN RAISE; END IF;
    END;
  END;

  -- "Pix vale até acabar": com Pix pago cobrindo hoje, ativação da Stripe não troca
  -- plano/ciclo/origem (só pode estender o vencimento)
  INSERT INTO public.pix_charges (shop_id, plan_code, amount_cents, correlation_id, status, paid_at)
  VALUES (v_loja, 'premium_yearly', 100, gen_random_uuid()::text, 'paid', now() - interval '10 days');
  UPDATE public.shops SET plan = 'premium', plan_cycle = 'yearly', plan_status = 'active',
         plan_origem = 'woovi', plan_estado_versao = NULL,
         plan_expires_at = date_trunc('second', now()) + interval '356 days' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'starter', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', NULL);
  IF (SELECT plan || '/' || plan_cycle || '/' || plan_origem FROM public.shops WHERE id = v_loja)
     <> 'premium/yearly/woovi' THEN
    RAISE EXCEPTION 'Pix vigente: o cartão não pode trocar plano/ciclo/origem';
  END IF;
  -- loja antiga com origem DESCONHECIDA e Pix cobrindo hoje: também protegida
  UPDATE public.shops SET plan_origem = NULL, plan_estado_versao = NULL WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'starter', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', NULL);
  IF (SELECT plan || '/' || plan_cycle || '/' || coalesce(plan_origem, 'nula') FROM public.shops WHERE id = v_loja)
     <> 'premium/yearly/nula' THEN
    RAISE EXCEPTION 'origem desconhecida com Pix vigente: o cartão não pode trocar o plano';
  END IF;
  UPDATE public.shops SET plan_origem = 'woovi' WHERE id = v_loja;

  -- e um atraso do cartão nesse período não rebaixa
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'past_due', 'starter', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', 'stripe');
  IF r.gravado THEN RAISE EXCEPTION 'Pix vigente: atraso do cartão não pode rebaixar'; END IF;
  -- loja BLOQUEADA (cancelada pelo admin) com Pix ainda no prazo: o cartão ativa
  UPDATE public.shops SET plan_status = 'canceled', plan_origem = 'manual', plan_estado_versao = NULL
   WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'starter', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', NULL);
  IF (SELECT plan_status || '/' || plan_origem FROM public.shops WHERE id = v_loja) <> 'active/stripe' THEN
    RAISE EXCEPTION 'loja bloqueada: o pagamento no cartão deveria ativar';
  END IF;
  -- Pix em dia SEM vencimento: a ativação do cartão não cria prazo
  UPDATE public.shops SET plan_status = 'active', plan_origem = 'woovi', plan_expires_at = NULL,
         plan_estado_versao = NULL WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'starter', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', NULL);
  IF (SELECT plan_expires_at FROM public.shops WHERE id = v_loja) IS NOT NULL THEN
    RAISE EXCEPTION 'Pix sem vencimento: o cartão não pode criar prazo';
  END IF;
  DELETE FROM public.pix_charges WHERE shop_id = v_loja AND plan_code = 'premium_yearly' AND amount_cents = 100;

  -- ativação de outro gateway não encurta vencimento já pago
  UPDATE public.shops SET plan_status = 'active', plan_origem = 'woovi', plan_estado_versao = NULL,
         plan_expires_at = date_trunc('second', now()) + interval '300 days' WHERE id = v_loja;
  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    v_loja, 'active', 'pro', 'monthly', now(), now() + interval '30 days', NULL, NULL, now(), 'stripe', NULL);
  IF r.vencimento < date_trunc('second', now()) + interval '300 days' THEN
    RAISE EXCEPTION 'ativação de outro gateway encurtou o vencimento pago: %', r.vencimento;
  END IF;

  -- só o servidor chama
  IF has_function_privilege('authenticated',
       'public.brizu_gravar_estado_assinatura(uuid,text,text,text,timestamptz,timestamptz,text,timestamptz,timestamptz,text,text)', 'EXECUTE')
     OR has_function_privilege('anon',
       'public.brizu_gravar_estado_assinatura(uuid,text,text,text,timestamptz,timestamptz,text,timestamptz,timestamptz,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_gravar_estado_assinatura não pode ser chamada por usuários';
  END IF;

  RAISE NOTICE 'estado da assinatura atômico OK';
END $$;

ROLLBACK;

-- A dona da loja NÃO altera origem nem versão do plano pela API
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT owner_id FROM public.shops WHERE owner_id IS NOT NULL LIMIT 1), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET ROLE authenticated;
DO $$
BEGIN
  BEGIN
    UPDATE public.shops SET plan_origem = 'woovi' WHERE owner_id = auth.uid();
    RAISE EXCEPTION 'a dona não pode alterar plan_origem';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.shops SET plan_estado_versao = now() WHERE owner_id = auth.uid();
    RAISE EXCEPTION 'a dona não pode alterar plan_estado_versao';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'origem e versão do plano só pelo servidor OK';
END $$;
ROLLBACK;
