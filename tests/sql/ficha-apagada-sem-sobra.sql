-- Análise da Sofia só entra para ficha que existe (20261124003599).
--
-- Prova:
--   * as sete tabelas recusam o id de uma ficha que não existe e o de uma anonimizada, e a recusa vem do gatilho;
--   * a fila do Google aceita o motivo novo e os quatro que já existiam;
--   * ficha que existe grava; linha sem cliente também;
--   * nenhuma OUTRA coluna client_id ou customer_id está sem chave estrangeira e sem o gatilho, fora as da lista, com motivo.
--     Id guardado com outro nome, em lista ou em JSON não é visto aqui.
-- A espera entre duas conexões está em tests/sql/importar-clientes-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_ficha uuid; v_sem_nome uuid; v_caso record; v_motivo text; v_tabela text; v_erro text; v_soltas text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-3530-' || v_dona || '@teste.invalid', now());
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3530', 'prova-3530-' || replace(v_dona::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha 3530', '11955553530') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, archived_at, anonimizada_em)
  VALUES (v_loja, 'Cliente removido', '', now(), now()) RETURNING id INTO v_sem_nome;
  SET LOCAL session_replication_role = origin;

  FOREACH v_tabela IN ARRAY ARRAY[
    'sales_hint_events', 'sofia_action_recommendations', 'sofia_customer_profiles',
    'sofia_opportunities', 'sofia_relationship_health', 'sofia_relationship_hint_events',
    'sofia_return_predictions'
  ] LOOP
    FOR v_caso IN SELECT * FROM (VALUES (gen_random_uuid(), 'ficha_nao_existe'), (v_sem_nome, 'ficha_anonimizada')) c(ficha, recusa) LOOP
      v_erro := 'gravou';
      BEGIN
        EXECUTE format('INSERT INTO public.%I (shop_id, customer_id) VALUES ($1, $2)', v_tabela) USING v_loja, v_caso.ficha;
      EXCEPTION WHEN foreign_key_violation THEN v_erro := SQLERRM;
                WHEN OTHERS THEN v_erro := 'outro erro: ' || SQLERRM;
      END;
      IF v_erro IS DISTINCT FROM v_caso.recusa THEN RAISE EXCEPTION '% devia recusar com %: %', v_tabela, v_caso.recusa, v_erro; END IF;
    END LOOP;
  END LOOP;

  INSERT INTO public.sofia_opportunities (shop_id, customer_id, opportunity_type, band, reason_code)
  SELECT v_loja, x, o.opportunity_type, o.band, o.reason_code
    FROM (VALUES ('beard_combo', 'high', 'prova')) o(opportunity_type, band, reason_code), unnest(ARRAY[v_ficha, NULL::uuid]) x;
  IF (SELECT count(*) FROM public.sofia_opportunities WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'a análise de ficha que existe, ou sem cliente, não entrou';
  END IF;

  FOREACH v_motivo IN ARRAY ARRAY['anonimizada', 'conta_excluida', 'nao_gravado', 'saida_da_equipe', 'importacao_desfeita'] LOOP
    INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id) VALUES ('google_contato', v_motivo, 'people/' || v_motivo, v_loja);
  END LOOP;
  BEGIN
    INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id) VALUES ('google_contato', 'inventado', 'people/x', v_loja);
    RAISE EXCEPTION 'a fila aceitou um motivo que ninguém criou';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  SELECT string_agg(n.nspname || '.' || r.relname || '.' || a.attname, ', ' ORDER BY 1) INTO v_soltas
    FROM pg_class r
    JOIN pg_namespace n ON n.oid = r.relnamespace AND n.nspname IN ('public', 'private')
    JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
     AND a.atttypid = 'uuid'::regtype AND a.attname IN ('client_id', 'customer_id')
   WHERE r.relkind IN ('r', 'p') AND NOT r.relispartition
     AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.contype = 'f' AND k.conrelid = r.oid
                        AND k.confrelid = 'public.clients'::regclass AND a.attnum = ANY (k.conkey))
     AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = r.oid AND g.tgenabled <> 'D'
                        AND g.tgfoid = 'private.brizu_analise_exige_ficha()'::regprocedure)
     AND (n.nspname || '.' || r.relname) <> ALL (ARRAY[
       'public.customer_payments',            -- nasce de um atendimento, que tem a chave
       'private.brizu_fora_a_apagar',         -- a fila existe para depois que a ficha some
       'private.brizu_r43_fichas_desligadas', -- conferência da 20261124002440
       'private.lgpd_descarte_em_curso', 'private.lgpd_descarte_falhas', 'private.lgpd_fichas_descartadas']);
  IF v_soltas IS NOT NULL THEN
    RAISE EXCEPTION 'guarda o id do cliente sem chave estrangeira e sem o gatilho: %', v_soltas;
  END IF;

  RAISE NOTICE 'ficha-apagada-sem-sobra OK';
END $$;

ROLLBACK;
