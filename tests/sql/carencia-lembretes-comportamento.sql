-- Comportamento da carência e dos lembretes de cobrança no banco EM VIGOR
-- (correção 11, item 3: substitui conferências de texto de migração em
-- tests/unit/carencia-lembretes.test.ts). Complementa
-- supabase/verificacoes/carencia-3-dias.sql e estado-assinatura-atomico.sql,
-- que já provam: carência de 3 dias, só o online pausa, atraso sem data,
-- atraso dentro do período pago, unpaid sem teste, ancoragem do vencimento,
-- gravação versionada, origem do plano e override numa transação.
--
-- Aqui: unpaid/incomplete/paused sem acesso de teste; a reserva de lembrete nasce
-- "não entregue"; a chave do lembrete é (loja, tipo, vencimento); tipo fora da
-- lista é recusado; a tabela e a função da rotina são só do servidor.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_acesso text;
  v_status text;
  r record;
  v_cmd text;
  v_restricao text;
  v_venc timestamptz;
BEGIN
  -- loja sem ajuste administrativo ativo e sem Pix cobrindo hoje: essas
  -- entradas também mexem no acesso e mascarariam a regra
  SELECT s.id INTO v_loja
    FROM public.shops s
   WHERE NOT EXISTS (
           SELECT 1 FROM public.subscription_overrides o WHERE o.shop_id = s.id AND o.active)
     AND NOT public.brizu_pix_cobre_hoje(s.id)
   ORDER BY s.created_at
   LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'sem loja neutra (sem override ativo nem Pix vigente) no banco local';
  END IF;

  -- controle: o mesmo cenário com teste grátis no prazo e status de teste
  -- dá acesso; sem isso, as recusas abaixo não provariam nada
  UPDATE public.shops
     SET plan = 'pro', plan_status = 'trialing', plan_expires_at = NULL,
         trial_ends_at = now() + interval '5 days'
   WHERE id = v_loja;
  SELECT access INTO STRICT v_acesso FROM private.brizu_plano_acesso(v_loja);
  IF v_acesso IS DISTINCT FROM 'TRIAL' THEN
    RAISE EXCEPTION 'controle: loja em teste no prazo deveria ter acesso de teste (TRIAL): %', v_acesso;
  END IF;

  -- sem pagamento confirmado: nem o teste grátis no prazo libera
  FOREACH v_status IN ARRAY ARRAY['unpaid', 'incomplete', 'paused'] LOOP
    UPDATE public.shops
       SET plan_status = v_status, plan_expires_at = now() + interval '10 days',
           trial_ends_at = now() + interval '5 days'
     WHERE id = v_loja;
    SELECT access INTO STRICT v_acesso FROM private.brizu_plano_acesso(v_loja);
    IF v_acesso IS DISTINCT FROM 'RESTRICTED' THEN
      RAISE EXCEPTION 'assinatura % não pode receber acesso de teste: %', v_status, v_acesso;
    END IF;
  END LOOP;

  -- vencimentos LIVRES para esta loja (o banco local pode já ter lembretes):
  -- parte de um instante único e avança até nenhum dos dois existir
  v_venc := date_trunc('second', clock_timestamp()) + interval '200 years';
  WHILE EXISTS (
    SELECT 1 FROM public.brizu_lembretes_cobranca l
     WHERE l.shop_id = v_loja AND l.vencimento IN (v_venc, v_venc + interval '1 month')
  ) LOOP
    v_venc := v_venc + interval '1 day';
  END LOOP;

  -- reserva de lembrete: nasce não entregue, sem data de entrega e sem canal
  INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
  VALUES (v_loja, 'vence_em_2_dias', v_venc)
  RETURNING entregue, entregue_em, canais, reservado_em INTO r;
  IF r.entregue OR r.entregue_em IS NOT NULL OR r.canais IS DISTINCT FROM '{}'::text[] OR r.reservado_em IS NULL THEN
    RAISE EXCEPTION 'reserva nova deveria nascer não entregue: %', row_to_json(r);
  END IF;

  -- a chave é (loja, tipo, vencimento): outro tipo ou outro vencimento é outro lembrete
  INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
  VALUES (v_loja, 'atrasado_dia_1', v_venc),
         (v_loja, 'vence_em_2_dias', v_venc + interval '1 month');
  BEGIN
    INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
    VALUES (v_loja, 'vence_em_2_dias', v_venc);
    RAISE EXCEPTION 'lembrete repetido (mesma loja, tipo e vencimento) foi aceito';
  EXCEPTION WHEN unique_violation THEN
    -- tem de ser a chave do lembrete, não outra restrição com o mesmo código
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    IF v_restricao IS DISTINCT FROM 'brizu_lembretes_cobranca_pkey' THEN
      RAISE EXCEPTION 'o repetido foi barrado por % e não pela chave do lembrete', v_restricao;
    END IF;
  END;

  -- teste grátis (20261124003399 e 003619): os quatro avisos entram, cada um uma vez por fim do teste
  INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
  VALUES (v_loja, 'teste_em_3_dias', v_venc), (v_loja, 'teste_em_1_dia', v_venc), (v_loja, 'teste_terminou', v_venc), (v_loja, 'teste_na_metade', v_venc);
  BEGIN
    INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento) VALUES (v_loja, 'teste_terminou', v_venc);
    RAISE EXCEPTION 'aviso de fim do teste repetido foi aceito';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- tipo fora da lista decidida é recusado
  BEGIN
    INSERT INTO public.brizu_lembretes_cobranca (shop_id, tipo, vencimento)
    VALUES (v_loja, 'atrasado_dia_4', v_venc);
    RAISE EXCEPTION 'tipo de lembrete fora da lista foi aceito';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    IF v_restricao IS DISTINCT FROM 'brizu_lembretes_cobranca_tipo_check' THEN
      RAISE EXCEPTION 'o tipo inválido foi barrado por % e não pela lista de tipos', v_restricao;
    END IF;
  END;

  -- só o servidor: anon e authenticated sem nenhum acesso à tabela; service_role com CRUD
  IF has_table_privilege('anon', 'public.brizu_lembretes_cobranca', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.brizu_lembretes_cobranca', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'brizu_lembretes_cobranca não pode ser acessível a anon/authenticated';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.brizu_lembretes_cobranca', 'SELECT')
      AND has_table_privilege('service_role', 'public.brizu_lembretes_cobranca', 'INSERT')
      AND has_table_privilege('service_role', 'public.brizu_lembretes_cobranca', 'UPDATE')
      AND has_table_privilege('service_role', 'public.brizu_lembretes_cobranca', 'DELETE')) THEN
    RAISE EXCEPTION 'o servidor (service_role) deveria ler e gravar os lembretes';
  END IF;

  -- a rotina diária: EXECUTA a função em vigor (dentro desta transação, que
  -- será desfeita) e confere o job que ELA agenda. Exige
  -- pg_cron/pg_net (extensões do Supabase local); sem elas, isto falha.
  -- (estar agendado em produção é conferido no deploy, em
  -- supabase/verificacoes/deploy-rotinas-agendadas.sql)
  IF NOT has_function_privilege('service_role', 'public.brizu_agendar_rotina_cobranca()', 'EXECUTE') THEN
    RAISE EXCEPTION 'o servidor (service_role) deveria poder agendar a rotina diária';
  END IF;
  -- banco novo sem os segredos do deploy: cria sentinelas NESTA transação
  -- (desfeita no fim) só para a função poder agendar; nenhum valor real é lido.
  -- Validar os VALORES de produção é papel da verificação de deploy.
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    PERFORM vault.create_secret('https://hook.invalid', 'BARBER_HOOK_BASE_URL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') THEN
    PERFORM vault.create_secret('sentinela-de-teste', 'CRON_SECRET');
  END IF;
  -- job já existente (banco local): estraga horário, comando e ativo NESTA transação, para
  -- provar que é a função que o deixa certo (e não a linha que já estava lá)
  PERFORM cron.alter_job(j.jobid, schedule := '0 0 1 1 *', command := 'SELECT 1', active := false)
     FROM cron.job j WHERE j.jobname = 'brizu-rotina-cobranca';
  IF public.brizu_agendar_rotina_cobranca() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'brizu_agendar_rotina_cobranca() não agendou (pg_cron ou pg_net ausentes?)';
  END IF;
  SELECT j.active, j.schedule, j.command INTO STRICT r
    FROM cron.job j WHERE j.jobname = 'brizu-rotina-cobranca';
  IF r.active IS DISTINCT FROM true OR r.schedule IS DISTINCT FROM '0 12,13 * * *' THEN
    RAISE EXCEPTION 'brizu-rotina-cobranca agendada de forma errada (ativa=%, horário=%)',
      r.active, r.schedule;
  END IF;
  -- o comando, com os espaços normalizados, tem de ser EXATAMENTE uma chamada
  -- net.http_post ao hook de cobrança com o segredo do Vault (ancorado no
  -- início e no fim: comentário ou literal com as palavras não passa)
  v_cmd := btrim(regexp_replace(r.command, '\s+', ' ', 'g'));
  IF v_cmd !~ ('^SELECT net\.http_post\( url := rtrim\(\( SELECT decrypted_secret FROM vault\.decrypted_secrets '
      || 'WHERE name = ''BARBER_HOOK_BASE_URL'' LIMIT 1 \), ''/''\) \|\| ''/api/public/hooks/billing-reconcile'', '
      || 'headers := jsonb_build_object\( ''Content-Type'', ''application/json'', ''x-cron-secret'', '
      || '\( SELECT decrypted_secret FROM vault\.decrypted_secrets WHERE name = ''CRON_SECRET'' LIMIT 1 \) \), '
      || 'body := ''\{\}''::jsonb, timeout_milliseconds := 300000 \);$') THEN
    RAISE EXCEPTION 'o comando de brizu-rotina-cobranca não é a chamada esperada ao hook de cobrança';
  END IF;

  -- a função que agenda a rotina diária: só o servidor executa
  IF has_function_privilege('anon', 'public.brizu_agendar_rotina_cobranca()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_agendar_rotina_cobranca()', 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_agendar_rotina_cobranca não pode ser executável por anon/authenticated';
  END IF;

  RAISE NOTICE 'carência e lembretes (comportamento) OK';
END $$;

ROLLBACK;
