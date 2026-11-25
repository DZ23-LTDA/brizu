-- Verificação da gravação atômica do estado da assinatura (migração
-- 20261124001370). Roda numa transação e DESFAZ tudo. Só em banco local/de teste.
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

  -- só o servidor chama
  IF has_function_privilege('authenticated',
       'public.brizu_gravar_estado_assinatura(uuid,text,text,text,timestamptz,timestamptz,text,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon',
       'public.brizu_gravar_estado_assinatura(uuid,text,text,text,timestamptz,timestamptz,text,timestamptz,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_gravar_estado_assinatura não pode ser chamada por usuários';
  END IF;

  RAISE NOTICE 'estado da assinatura atômico OK';
END $$;

ROLLBACK;
