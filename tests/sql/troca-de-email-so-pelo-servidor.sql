-- 20261124003579 (item 1.307): a troca de e-mail não se pede ao Auth. A recusa no Auth de verdade está em
-- scripts/db/prova-troca-de-email-no-auth.sh; aqui, a data, os gatilhos e as provas retroativas. Rodar pelo test-db-local.
BEGIN;
CREATE FUNCTION pg_temp.data(_conta uuid) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT to_char(u.email_change_sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM auth.users u WHERE u.id = _conta), 'nula')
$$;
CREATE FUNCTION pg_temp.quer(_o_que text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _o_que, _esperado, _veio; END IF;
END $$;

DO $$
DECLARE
  v_id uuid := gen_random_uuid(); v_wa uuid := gen_random_uuid(); v_real uuid := gen_random_uuid(); v_caso text;
  c_nunca constant text := '2100-01-01 00:00'; c_ja constant text := '2100-01-02 00:00';
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_id, 'troca3579@teste.invalid', now()), (v_wa, NULL, NULL);
  PERFORM pg_temp.quer('a conta nasce fechada', pg_temp.data(v_id), c_nunca);
  PERFORM pg_temp.quer('sem e-mail também', pg_temp.data(v_wa), c_nunca);

  -- tudo o que o Auth ou alguém gravar por cima volta para uma das duas datas
  FOREACH v_caso IN ARRAY ARRAY['NULL', '''2100-01-01 00:00+00'''] LOOP
    EXECUTE format('UPDATE auth.users SET email_change_sent_at = %s WHERE id = %L', v_caso, v_id);
    PERFORM pg_temp.quer('ATAQUE: gravar ' || v_caso, pg_temp.data(v_id), c_nunca);
  END LOOP;
  FOREACH v_caso IN ARRAY ARRAY['now()', '''infinity''', '''epoch''', 'NULL', '''2100-01-01 00:00+00'''] LOOP
    EXECUTE format('UPDATE auth.users SET email_change_sent_at = %s WHERE id = %L', v_caso, v_id);
    PERFORM pg_temp.quer('ATAQUE: gravar ' || v_caso || ' depois de um pedido', pg_temp.data(v_id), c_ja);
  END LOOP;
  INSERT INTO auth.users (id, email, email_change_sent_at) VALUES (v_real, 'real3579@teste.invalid', now());
  PERFORM pg_temp.quer('conta que chega com data de pedido', pg_temp.data(v_real), c_ja);

  -- o Auth grava o pedido assim, primeiro na conta e depois na tabela dos códigos. Nenhum dos dois fica; o de recuperar a senha, sim
  UPDATE auth.users SET email_change = 'alvo3579@teste.invalid', email_change_token_new = 'n3579', email_change_token_current = 'c3579',
         email_change_sent_at = now() WHERE id = v_id;
  UPDATE auth.users SET email_change_token_new = 'n3579' WHERE id = v_id;
  INSERT INTO auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to) VALUES
    (gen_random_uuid(), v_id, 'email_change_token_new', 'n3579', 'alvo3579@teste.invalid'),
    (gen_random_uuid(), v_id, 'email_change_token_current', 'c3579', 'troca3579@teste.invalid'),
    (gen_random_uuid(), v_id, 'recovery_token', 'r3579', 'troca3579@teste.invalid');
  UPDATE auth.one_time_tokens SET token_type = 'email_change_token_new' WHERE user_id = v_id;
  PERFORM pg_temp.quer('ATAQUE: código da troca na conta',
    (SELECT email_change_token_new || email_change_token_current FROM auth.users WHERE id = v_id), '');
  PERFORM pg_temp.quer('ATAQUE: código da troca guardado',
    (SELECT string_agg(token_type::text, ',') FROM auth.one_time_tokens WHERE user_id = v_id), 'recovery_token');
END $$;

-- o preenchimento só mexe nesta coluna: nenhum outro gatilho de auth.users roda com ela
DO $$
DECLARE
  v_outros text;
BEGIN
  SELECT string_agg(t.tgname, ', ') INTO v_outros
    FROM pg_trigger t
   WHERE t.tgrelid = 'auth.users'::regclass AND NOT t.tgisinternal AND (t.tgtype & 16) <> 0 AND t.tgname <> 'zz_brizu_fechar_troca_de_email'
     AND (t.tgattr::text = '' OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
                                            AND a.attname IN ('email_change_sent_at', 'email_change_token_new', 'email_change_token_current')));
  IF v_outros IS NOT NULL THEN RAISE EXCEPTION 'o preenchimento acordaria: %', v_outros; END IF;
END $$;

-- as provas retroativas continuam vendo a conta que nunca trocou de e-mail, e recusando a que trocou
DO $$
DECLARE
  v_nunca uuid := gen_random_uuid(); v_ja uuid := gen_random_uuid(); v_provas text;
BEGIN
  INSERT INTO auth.users (id, email, confirmation_sent_at, email_confirmed_at, email_change_sent_at) VALUES
    (v_nunca, 'nunca3579@teste.invalid', now() - interval '2 days', now() - interval '1 day', NULL),
    (v_ja, 'ja3579@teste.invalid', now() - interval '2 days', now() - interval '1 day', now() - interval '36 hours');
  DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id IN (v_nunca, v_ja);
  PERFORM private.brizu_cadastro_provas_retroativas();
  SELECT string_agg(p.valor, ',') INTO v_provas FROM private.brizu_cadastro_prova_canal p WHERE p.user_id IN (v_nunca, v_ja);
  PERFORM pg_temp.quer('provas retroativas', v_provas, 'nunca3579@teste.invalid');
END $$;

-- ninguém de fora chama as funções
DO $$
DECLARE
  v_papel text; v_funcao text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_funcao IN ARRAY ARRAY['private.brizu_troca_de_email_fechada(boolean)', 'private.brizu_fechar_troca_de_email()',
                                   'private.brizu_descartar_codigo_da_troca()'] LOOP
      IF has_function_privilege(v_papel, v_funcao, 'EXECUTE') THEN RAISE EXCEPTION '% chama %', v_papel, v_funcao; END IF;
    END LOOP;
  END LOOP;
END $$;
ROLLBACK;
