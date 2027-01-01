-- F23 (LGPD), migração 20261124002650: a cópia do telefone de antes da
-- normalização (private.brizu_f23_telefone_antes, da 20261124002390) some 30 dias
-- depois de gravada.
--   * a linha gravada há 31 dias sai; a de 29 dias e a de agora ficam;
--   * rodar de novo não apaga mais nada (idempotente);
--   * nenhum papel da API (anon, authenticated, service_role) executa as funções
--     nem lê a tabela;
--   * a rotina brizu-retencao-telefone-antes está agendada às 04:37, chamando a
--     função de retenção (com o pg_cron presente).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid;
  v_c31 uuid; v_c29 uuid; v_c0 uuid;
  v_antes integer;
  v_apagados integer;
  v_papel text;
BEGIN
  -- fichas e cópias montadas direto (sem os gatilhos de usuário de clients)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-retencao-f23-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova retenção F23', 'prova-retencao-f23-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha 31', '11926500031')
  RETURNING id INTO v_c31;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha 29', '11926500029')
  RETURNING id INTO v_c29;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha 0', '11926500000')
  RETURNING id INTO v_c0;
  INSERT INTO private.brizu_f23_telefone_antes (client_id, phone_antes, gravado_em) VALUES
    (v_c31, '+55 (11) 92650-0031', now() - interval '31 days'),
    (v_c29, '+55 (11) 92650-0029', now() - interval '29 days'),
    (v_c0, '+55 (11) 92650-0000', now());
  SET LOCAL session_replication_role = origin;

  SELECT count(*) INTO v_antes FROM private.brizu_f23_telefone_antes;

  -- a de 31 dias sai; as outras ficam (e linhas de outras execuções, se houver,
  -- com mais de 30 dias, também saem: a conta é só das que sobram desta prova)
  v_apagados := private.brizu_aplicar_retencao_telefone_antes();
  IF v_apagados < 1
     OR EXISTS (SELECT 1 FROM private.brizu_f23_telefone_antes WHERE client_id = v_c31)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_f23_telefone_antes WHERE client_id = v_c29)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_f23_telefone_antes WHERE client_id = v_c0) THEN
    RAISE EXCEPTION 'retenção: a linha de 31 dias devia sair e as de 29 dias e de agora, ficar (apagadas: %)', v_apagados;
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_f23_telefone_antes WHERE gravado_em < now() - interval '30 days') THEN
    RAISE EXCEPTION 'retenção: sobrou linha com mais de 30 dias';
  END IF;

  -- de novo: nada mais a apagar
  v_apagados := private.brizu_aplicar_retencao_telefone_antes();
  IF v_apagados <> 0 THEN
    RAISE EXCEPTION 'retenção: a segunda execução não devia apagar nada (apagou %)', v_apagados;
  END IF;

  -- nenhum papel da API executa as funções nem lê a tabela
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_papel, 'private.brizu_aplicar_retencao_telefone_antes()', 'EXECUTE')
       OR has_function_privilege(v_papel, 'private.brizu_agendar_retencao_telefone_antes()', 'EXECUTE')
       OR has_table_privilege(v_papel, 'private.brizu_f23_telefone_antes', 'SELECT')
       OR has_table_privilege(v_papel, 'private.brizu_f23_telefone_antes', 'DELETE') THEN
      RAISE EXCEPTION 'permissão errada: % não pode executar a retenção nem ler a cópia', v_papel;
    END IF;
  END LOOP;

  -- a rotina diária está agendada (no banco com pg_cron)
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND NOT EXISTS (SELECT 1 FROM cron.job
                      WHERE jobname = 'brizu-retencao-telefone-antes'
                        AND schedule = '37 4 * * *'
                        AND command = 'SELECT private.brizu_aplicar_retencao_telefone_antes();'
                        AND active) THEN
    RAISE EXCEPTION 'a rotina brizu-retencao-telefone-antes não está agendada às 04:37';
  END IF;

  RAISE NOTICE 'telefone-antes-retencao: ok (havia %, ficaram as recentes)', v_antes;
END $$;

ROLLBACK;
