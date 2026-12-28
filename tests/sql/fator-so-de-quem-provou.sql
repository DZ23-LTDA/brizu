-- Quem está só com o número não põe segundo fator nem chave na conta, e quem ficou trancado tem saída (20261124003538).
--
-- Prova, gravando como o Auth grava (sessão supabase_auth_admin):
--   * o ATAQUE: autenticador, por aplicativo, telefone ou chave, em conta só de WhatsApp, em conta com e-mail sem confirmar e em conta
--     cujo e-mail foi posto por um aparelho a confirmar; cadastrar e passar a valer são recusados, e a pessoa continua entrando;
--   * dona, sócia, administração, gerência, recepção, profissional, cliente e estranho com e-mail confirmado continuam podendo;
--   * e-mail posto num aparelho provado derruba a sessão de quem herdou o número, que não troca mais nada;
--   * "Não fui eu" tira o que foi criado depois da chegada do outro, e deixa o que é da pessoa;
--   * cliente sem o aplicativo: espera, aviso, cancelamento e conclusão, e quem não pode usar esta saída;
--   * a sequência inteira: entrar com o número herdado, pôr e-mail, cadastrar fator, recusada já no e-mail;
--   * durante a espera, ninguém troca e-mail, senha nem telefone, nem exclui a conta;
--   * vinte pedidos de resgate confirmados por estranhos, e o da pessoa entra e aparece na plataforma;
--   * a exclusão pedida ao estabelecimento por aparelho a confirmar, e a atendida depois de ele perder a confirmação.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.pelo_auth(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  -- cada pedido é uma transação do Auth: o que ficou de antes é conferido antes
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  EXECUTE _sql;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RESET SESSION AUTHORIZATION;
  RETURN 'passou';
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLERRM;
END $f$;
-- o servidor conclui o primeiro e-mail com o segredo que o banco lhe deu (20261124003572)
CREATE FUNCTION pg_temp.poe_email(_conta uuid, _email text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pelo_auth(format('UPDATE auth.users SET email = %L, encrypted_password = ''nova'', raw_user_meta_data = %L WHERE id = %L',
    _email, jsonb_build_object('brizu_liberacao', public.brizu_liberar_primeiro_email(_conta, _email)), _conta));
$f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
-- o INSERT que o Auth faz no cadastro, e o UPDATE da conferência
CREATE FUNCTION pg_temp.cadastra(_conta uuid, _id uuid, _tipo text DEFAULT 'totp') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pelo_auth(format(
    'INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret, phone) VALUES (%L, %L, %L, %L, ''unverified'', now(), now(), ''x'', %L)',
    _id, _conta, 'f-' || _id, _tipo, CASE WHEN _tipo = 'phone' THEN '5511900000000' END));
$f$;
CREATE FUNCTION pg_temp.verifica(_id uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pelo_auth(format('UPDATE auth.mfa_factors SET status = ''verified'', updated_at = now() WHERE id = %L', _id));
$f$;
CREATE FUNCTION pg_temp.sessao(_conta uuid, _em timestamptz, _aal text DEFAULT 'aal1') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _conta, _em, now(), _aal::auth.aal_level);
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.como(_conta uuid, _sessao uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _conta, 'role', 'authenticated', 'session_id', _sessao)::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN EXECUTE _sql INTO v; EXCEPTION WHEN OTHERS THEN v := 'ERRO ' || SQLERRM; END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.viva(_conta uuid, _sessao uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_conta, _sessao, 'SELECT public.brizu_sessao_viva()::text');
$f$;
-- a lista de resgates, como a super administração a lê
CREATE FUNCTION pg_temp.como_plataforma(_conta uuid) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb; v_s uuid := pg_temp.sessao(_conta, now(), 'aal2');
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _conta, 'role', 'authenticated', 'session_id', v_s, 'aal', 'aal2',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch FROM now())::bigint)))::text, true);
  SET LOCAL ROLE authenticated;
  v := public.brizu_resgates_da_plataforma();
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_wa constant uuid := gen_random_uuid(); v_wa2 constant uuid := gen_random_uuid(); v_sem constant uuid := gen_random_uuid(); v_herdou constant uuid := gen_random_uuid();
  v_dona constant uuid := gen_random_uuid(); v_socia constant uuid := gen_random_uuid(); v_adm constant uuid := gen_random_uuid(); v_ger constant uuid := gen_random_uuid();
  v_rec constant uuid := gen_random_uuid(); v_prof constant uuid := gen_random_uuid(); v_cli constant uuid := gen_random_uuid(); v_estranho constant uuid := gen_random_uuid();
  v_plat constant uuid := gen_random_uuid();
  dela constant text := repeat('a', 64); dele constant text := repeat('b', 64);
  s_dela uuid; s_dele uuid; s_solta uuid; s_cli uuid; s_ladrao uuid;
  v_quem uuid; v_f uuid; v_loja uuid; v_loja2 uuid; v_n integer; v_t text; v_j jsonb; v_p uuid; v_ficha uuid; v_ficha2 uuid; v_ficha3 uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password, created_at)
  SELECT u, 'fp-' || u || '@teste.invalid', now(), 'x', now() - interval '1 year'
    FROM unnest(ARRAY[v_herdou, v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_cli, v_estranho, v_plat]) u;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password, created_at) VALUES
    (v_wa, 'wa_5511933353801@dz23.local', now(), '5511933353801', now(), '', now() - interval '1 year'),
    (v_wa2, 'wa_5511933353802@dz23.local', now(), '5511933353802', now(), '', now() - interval '1 year'),
    (v_sem, 'fp-sem-' || v_sem || '@teste.invalid', NULL, NULL, NULL, 'x', now() - interval '1 year');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_plat, 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova FP', 'prova-fp-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova FP 2', 'prova-fp2-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner'), (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'),
    (v_loja, v_ger, 'manager'), (v_loja, v_rec, 'reception'), (v_loja, v_prof, 'professional') ON CONFLICT DO NOTHING;
  SET LOCAL session_replication_role = origin;
  -- o e-mail desta foi posto por um aparelho a confirmar
  INSERT INTO private.brizu_contas_por_aparelho (user_id) VALUES (v_herdou);
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_herdou, private.brizu_hash_do_aparelho(dela), now() - interval '1 year', now());
  -- a pessoa, no aparelho dela, e quem herdou o número, no dele
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_wa, private.brizu_hash_do_aparelho(dela), now() - interval '1 year', now());
  s_dela := pg_temp.sessao(v_wa, now() - interval '1 year');
  s_dele := pg_temp.sessao(v_wa, now() - interval '1 hour');
  PERFORM pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', dela));
  PERFORM pg_temp.como(v_wa, s_dele, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', dele));
  PERFORM pg_temp.quer('ela está dentro', pg_temp.viva(v_wa, s_dela), 'true');

  -- ── o ataque, chamando o Auth direto: qualquer tipo de fator
  FOREACH v_t IN ARRAY ARRAY['totp', 'phone', 'webauthn'] LOOP
    PERFORM pg_temp.quer('ATAQUE: ' || v_t || ' em conta só de WhatsApp', pg_temp.cadastra(v_wa, gen_random_uuid(), v_t), 'email_nao_confirmado');
    PERFORM pg_temp.quer('ATAQUE: ' || v_t || ' com e-mail sem confirmar', pg_temp.cadastra(v_sem, gen_random_uuid(), v_t), 'email_nao_confirmado');
    PERFORM pg_temp.quer('ATAQUE: ' || v_t || ' com o e-mail de quem herdou', pg_temp.cadastra(v_herdou, gen_random_uuid(), v_t), 'aparelho_a_confirmar');
  END LOOP;
  PERFORM pg_temp.quer('ela continua dentro', pg_temp.viva(v_wa, s_dela), 'true');
  -- um que já estivesse lá pela metade não passa a valer, nem muda de conta
  v_f := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES (v_f, v_wa, 'velho', 'totp', 'unverified', now(), now(), 'x');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('ATAQUE: verificar o que ficou pela metade', pg_temp.verifica(v_f), 'email_nao_confirmado');
  UPDATE auth.mfa_factors SET updated_at = now() WHERE id = v_f;
  DELETE FROM auth.mfa_factors WHERE id = v_f;
  v_f := gen_random_uuid();
  PERFORM pg_temp.quer('estranho cadastra na dele', pg_temp.cadastra(v_estranho, v_f), 'passou');
  PERFORM pg_temp.quer('ATAQUE: mudar o fator de conta', pg_temp.pelo_auth(format('UPDATE auth.mfa_factors SET user_id = %L WHERE id = %L', v_wa, v_f)), 'email_nao_confirmado');
  DELETE FROM auth.mfa_factors WHERE id = v_f;
  -- chave de acesso e código por e-mail, que só o servidor grava
  FOREACH v_quem IN ARRAY ARRAY[v_wa, v_sem, v_herdou] LOOP
    v_t := CASE WHEN v_quem = v_herdou THEN 'aparelho_a_confirmar' ELSE 'email_nao_confirmado' END;
    BEGIN
      SET LOCAL ROLE service_role;
      INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (v_quem, 'fp-' || v_quem, 'k', 0);
      RAISE EXCEPTION 'ATAQUE: a chave entrou';
    EXCEPTION WHEN insufficient_privilege THEN PERFORM pg_temp.quer('ATAQUE: chave de acesso', SQLERRM, v_t);
    END;
    RESET ROLE;
    BEGIN
      INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v_quem);
      RAISE EXCEPTION 'ATAQUE: o código por e-mail entrou';
    EXCEPTION WHEN insufficient_privilege THEN PERFORM pg_temp.quer('ATAQUE: código por e-mail', SQLERRM, v_t);
    END;
    PERFORM pg_temp.quer('a tela sabe', public.brizu_recusa_do_segundo_fator(v_quem), v_t);
  END LOOP;
  -- a chave dele também não entra pela API
  PERFORM pg_temp.quer('ATAQUE: chave pela API', pg_temp.como(v_wa, s_dele, format('INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (%L, ''x'', ''k'', 0) RETURNING ''entrou''', v_wa)), 'ERRO permission denied%');
  -- senha, e-mail e telefone, direto no Auth, com a sessão dele
  PERFORM pg_temp.quer('ATAQUE: senha', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''dele'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('ATAQUE: e-mail', pg_temp.pelo_auth(format('UPDATE auth.users SET email_change = ''dele@teste.invalid'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('ATAQUE: telefone', pg_temp.pelo_auth(format('UPDATE auth.users SET phone_change = ''5511933353899'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');

  -- ── quem tem e-mail confirmado continua podendo, seja quem for
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_cli, v_estranho, v_plat] LOOP
    IF public.brizu_recusa_do_segundo_fator(v_quem) IS NOT NULL THEN RAISE EXCEPTION 'recusou conta com e-mail'; END IF;
    BEGIN
      v_f := gen_random_uuid();
      PERFORM pg_temp.quer('cadastra', pg_temp.cadastra(v_quem, v_f), 'passou');
      PERFORM pg_temp.quer('verifica', pg_temp.verifica(v_f), 'passou');
      INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (v_quem, 'ok-' || v_quem, 'k', 0);
      INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v_quem);
      RAISE EXCEPTION USING ERRCODE = 'P0098';
    EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
    END;
  END LOOP;

  -- ── o primeiro e-mail, no aparelho dela: a sessão dele cai junto, e ele não troca a senha nova
  BEGIN
    s_solta := pg_temp.sessao(v_wa, now() - interval '30 minutes');
    PERFORM public.brizu_liberar_pelo_numero(v_wa, dela, 'email');
    PERFORM pg_temp.quer('ela põe o e-mail', pg_temp.poe_email(v_wa, 'fp-ela@teste.invalid'), 'passou');
    IF EXISTS (SELECT 1 FROM auth.sessions WHERE id IN (s_dele, s_solta)) THEN RAISE EXCEPTION 'ATAQUE: a sessão de quem herdou sobreviveu ao e-mail, e troca a senha no Auth'; END IF;
    PERFORM pg_temp.quer('ela fica', pg_temp.viva(v_wa, s_dela), 'true');
    PERFORM pg_temp.quer('e vê tudo', pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_sessao_ve_desde()::text'), '-infinity');
    v_f := gen_random_uuid();
    PERFORM pg_temp.quer('agora ela liga o segundo fator', pg_temp.cadastra(v_wa, v_f), 'passou');
    PERFORM pg_temp.quer('e ele vale', pg_temp.verifica(v_f), 'passou');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- ── a sequência de quem herdou: pôr e-mail e, com ele, cadastrar o fator. Para no e-mail, com ou sem sinal dela
  BEGIN
    IF public.brizu_liberar_pelo_numero(v_wa, dele, 'email') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: pôs e-mail com ela em uso'; END IF;
    UPDATE private.brizu_aparelhos SET visto_em = now() - interval '200 days' WHERE user_id = v_wa AND provado_em IS NOT NULL;
    UPDATE auth.sessions SET created_at = now() - interval '1 year', updated_at = now() - interval '200 days' WHERE id = s_dela;
    IF public.brizu_liberar_pelo_numero(v_wa, dele, 'email') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: sem sinal dela, entrou na espera do e-mail'; END IF;
    PERFORM pg_temp.quer('ATAQUE: e-mail direto no Auth', pg_temp.pelo_auth(format('UPDATE auth.users SET email = ''fp-ele@teste.invalid'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
    PERFORM pg_temp.quer('ATAQUE: e o fator', pg_temp.cadastra(v_wa, gen_random_uuid()), 'email_nao_confirmado');
    -- mesmo com o e-mail posto à força, o fator para
    INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate)
    VALUES (v_wa, 'email', private.brizu_hash_do_aparelho(dele), now(), now() + interval '5 minutes');
    PERFORM pg_temp.quer('e-mail à força', pg_temp.poe_email(v_wa, 'fp-ele@teste.invalid'), 'passou');
    PERFORM pg_temp.quer('ela continua dentro', pg_temp.viva(v_wa, s_dela), 'true');
    PERFORM pg_temp.quer('ATAQUE: fator com o e-mail dele', pg_temp.cadastra(v_wa, gen_random_uuid()), 'aparelho_a_confirmar');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- "Fui eu" no aparelho antigo: o novo dela passa a pôr
  BEGIN
    SELECT a.id INTO v_p FROM private.brizu_aparelhos a WHERE a.user_id = v_wa AND a.provado_em IS NULL;
    PERFORM pg_temp.quer('fui eu', pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_responder_aparelho(%L, true)', v_p)), 'confirmado');
    IF public.brizu_liberar_pelo_numero(v_wa, dele, 'email') IS NOT NULL THEN RAISE EXCEPTION 'confirmado, e ainda não põe e-mail'; END IF;
    PERFORM pg_temp.quer('ela põe o e-mail no novo', pg_temp.poe_email(v_wa, 'fp-ela2@teste.invalid'), 'passou');
    PERFORM pg_temp.quer('e liga o segundo fator', pg_temp.cadastra(v_wa, gen_random_uuid()), 'passou');
    IF (SELECT count(*) FROM auth.sessions WHERE id IN (s_dela, s_dele)) <> 2 THEN RAISE EXCEPTION 'os dois aparelhos dela deviam ficar'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- ── "Não fui eu": o dela é de antes, e fica
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter, created_at) VALUES
      (v_wa, 'fp-dela', 'k', 0, now() - interval '100 days'), (v_wa, 'fp-dele', 'k', 0, now() - interval '10 minutes');
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES
      (gen_random_uuid(), v_wa, 'dela', 'totp', 'unverified', now() - interval '100 days', now(), 'x'), (gen_random_uuid(), v_wa, 'dele', 'totp', 'unverified', now() - interval '10 minutes', now(), 'x');
    SET LOCAL session_replication_role = origin;
    INSERT INTO private.brizu_codigos_de_recuperacao (user_id, codigo_hash, criado_em) VALUES (v_wa, repeat('1', 64), now() - interval '100 days'), (v_wa, repeat('2', 64), now());
    SELECT a.id INTO v_p FROM private.brizu_aparelhos a WHERE a.user_id = v_wa AND a.provado_em IS NULL;
    PERFORM pg_temp.quer('não fui eu', pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_responder_aparelho(%L, false)', v_p)), 'numero_solto');
    SELECT string_agg(credential_id, ',') INTO v_t FROM public.user_passkeys WHERE user_id = v_wa;
    PERFORM pg_temp.quer('chaves', v_t, 'fp-dela');
    SELECT string_agg(friendly_name, ',') INTO v_t FROM auth.mfa_factors WHERE user_id = v_wa;
    PERFORM pg_temp.quer('fatores', v_t, 'dela');
    SELECT string_agg(left(codigo_hash, 1), ',') INTO v_t FROM private.brizu_codigos_de_recuperacao WHERE user_id = v_wa;
    PERFORM pg_temp.quer('códigos', v_t, '1');
    PERFORM pg_temp.quer('ela fica dentro', pg_temp.viva(v_wa, s_dela), 'true');
    IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = s_dele) THEN RAISE EXCEPTION 'a sessão dele ficou'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- o fator dele já valia: ao cair, a sessão dela fica
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES (gen_random_uuid(), v_wa, 'dele', 'totp', 'verified', now(), now(), 'x');
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.quer('trancada', pg_temp.viva(v_wa, s_dela), 'false');
    PERFORM private.brizu_so_este_aparelho(v_wa, s_dela::text, private.brizu_hash_do_aparelho(dela));
    PERFORM pg_temp.quer('destrancada', pg_temp.viva(v_wa, s_dela), 'true');
    IF EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_wa) THEN RAISE EXCEPTION 'o fator dele ficou'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- criado depois da chegada dele, mas conferido na sessão dela: fica. O conferido na sessão dele sai
  BEGIN
    v_f := gen_random_uuid(); v_p := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES
      (v_f, v_wa, 'conferido por ela', 'totp', 'verified', now(), now(), 'x'), (v_p, v_wa, 'conferido por ele', 'totp', 'verified', now(), now(), 'x');
    UPDATE auth.sessions SET factor_id = v_f, aal = 'aal2' WHERE id = s_dela;
    UPDATE auth.sessions SET factor_id = v_p, aal = 'aal2' WHERE id = s_dele;
    SET LOCAL session_replication_role = origin;
    PERFORM private.brizu_so_este_aparelho(v_wa, s_dela::text, private.brizu_hash_do_aparelho(dela));
    SELECT string_agg(friendly_name, ',') INTO v_t FROM auth.mfa_factors WHERE user_id = v_wa;
    PERFORM pg_temp.quer('fatores pela sessão', v_t, 'conferido por ela');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- ele nunca apresentou o aparelho: vale a data da sessão dele
  BEGIN
    DELETE FROM private.brizu_aparelhos WHERE user_id = v_wa AND provado_em IS NULL;
    s_solta := pg_temp.sessao(v_wa, now() - interval '20 minutes');
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter, created_at) VALUES
      (v_wa, 'fp-dela', 'k', 0, now() - interval '100 days'), (v_wa, 'fp-dele', 'k', 0, now() - interval '10 minutes');
    SET LOCAL session_replication_role = origin;
    PERFORM private.brizu_so_este_aparelho(v_wa, s_dela::text, private.brizu_hash_do_aparelho(dela));
    SELECT string_agg(credential_id, ',') INTO v_t FROM public.user_passkeys WHERE user_id = v_wa;
    PERFORM pg_temp.quer('chaves, sem o aparelho dele', v_t, 'fp-dela');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- ── a saída de quem ficou sem o aplicativo
  v_f := gen_random_uuid();
  PERFORM pg_temp.cadastra(v_cli, v_f);
  PERFORM pg_temp.verifica(v_f);
  s_cli := pg_temp.sessao(v_cli, now());
  s_ladrao := pg_temp.sessao(v_cli, now() - interval '1 day', 'aal2');
  PERFORM pg_temp.quer('trancado', pg_temp.viva(v_cli, s_cli), 'false');
  PERFORM pg_temp.quer('a tela oferece', public.brizu_saida_do_segundo_fator(v_cli)::text, '{"serve": true, "pedido": null}');
  IF public.brizu_concluir_saida_do_segundo_fator(v_cli, s_cli) THEN RAISE EXCEPTION 'ATAQUE: concluiu sem pedir'; END IF;
  IF public.brizu_pedir_saida_do_segundo_fator(v_cli, s_dela) IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: pediu com a sessão de outra conta'; END IF;
  v_j := public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
  IF NOT (v_j ->> 'novo')::boolean OR (v_j ->> 'libera_em')::timestamptz <> now() + interval '7 days' THEN RAISE EXCEPTION 'espera errada: %', v_j; END IF;
  IF (SELECT count(*) FROM private.brizu_avisos_por_email WHERE user_id = v_cli AND tipo = 'conta.saida_do_fator') <> 1 THEN RAISE EXCEPTION 'não avisou por e-mail'; END IF;
  IF public.brizu_concluir_saida_do_segundo_fator(v_cli, s_cli) THEN RAISE EXCEPTION 'ATAQUE: concluiu antes da hora'; END IF;
  PERFORM pg_temp.quer('segue trancado', pg_temp.viva(v_cli, s_cli), 'false');
  UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() + interval '2 days' WHERE user_id = v_cli;
  v_j := public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
  IF (v_j ->> 'novo')::boolean OR (v_j ->> 'libera_em')::timestamptz <> now() + interval '2 days' THEN RAISE EXCEPTION 'pedir de novo recomeçou a espera: %', v_j; END IF;
  -- enquanto corre, nada muda por onde ela volta: nem direto no Auth, nem pela exclusão
  FOREACH v_t IN ARRAY ARRAY['encrypted_password = ''outra''', 'email = ''outro@teste.invalid''', 'phone = ''5511933351477'''] LOOP
    PERFORM pg_temp.quer('ATAQUE: ' || v_t, pg_temp.pelo_auth(format('UPDATE auth.users SET %s WHERE id = %L', v_t, v_cli)), 'saida_do_fator_em_andamento');
  END LOOP;
  PERFORM pg_temp.quer('ATAQUE: exclui a conta', private.brizu_recusa_credencial(v_cli, 'exclusao'), 'saida_do_fator_em_andamento');
  -- aplicativo de hoje: quem invadiu não segura a porta sem o e-mail
  PERFORM pg_temp.quer('ATAQUE: o invasor cancela', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'confirme_o_email');
  PERFORM pg_temp.quer('ATAQUE: cancela sem dizer', public.brizu_cancelar_saida_do_segundo_fator(v_cli, NULL), 'confirme_o_email');
  BEGIN
    PERFORM pg_temp.quer('com o e-mail, cancela', public.brizu_cancelar_saida_do_segundo_fator(v_cli, true), 'cancelada');
    PERFORM pg_temp.quer('nada a cancelar', public.brizu_cancelar_saida_do_segundo_fator(v_cli, true), 'nao_ha');
    PERFORM pg_temp.quer('cancelado, a senha troca com a liberação', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''nova'', raw_user_meta_data = %L WHERE id = %L',
      jsonb_build_object('brizu_liberacao', private.brizu_nova_liberacao(v_cli, NULL, 'senha', '', '2 minutes', true)), v_cli)), 'passou');
    IF (SELECT string_agg(dados ->> 'passo', ',' ORDER BY dados ->> 'passo') FROM private.brizu_avisos_por_email WHERE user_id = v_cli AND tipo = 'conta.saida_do_fator') IS DISTINCT FROM 'cancelada,pedida' THEN
      RAISE EXCEPTION 'o cancelamento não avisou';
    END IF;
    -- aplicativo antigo é da pessoa: ela cancela de dentro, sem depender do e-mail
    UPDATE auth.mfa_factors SET created_at = now() - interval '31 days' WHERE id = v_f;
    PERFORM public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
    PERFORM pg_temp.quer('aplicativo antigo cancela', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'cancelada');
    IF NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE target_user_id = v_cli AND action = 'conta.saida_do_fator_cancelada' AND metadata ->> 'provou_email' = 'false') THEN
      RAISE EXCEPTION 'a plataforma não vê quem cancelou sem provar o e-mail';
    END IF;
    -- uma vez (20261124003552): quem ligou o aplicativo há meses não cancela para sempre. O cancelamento com o e-mail, acima, não contou
    PERFORM public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
    PERFORM pg_temp.quer('ATAQUE: cancela o segundo pedido', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'confirme_o_email');
    PERFORM pg_temp.quer('ATAQUE: insiste', public.brizu_cancelar_saida_do_segundo_fator(v_cli, NULL), 'confirme_o_email');
    PERFORM pg_temp.quer('quem prova o e-mail ainda cancela', public.brizu_cancelar_saida_do_segundo_fator(v_cli, true), 'cancelada');
    PERFORM public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
    PERFORM pg_temp.quer('ATAQUE: cancela o terceiro', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'confirme_o_email');
    UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() WHERE user_id = v_cli;
    IF NOT public.brizu_concluir_saida_do_segundo_fator(v_cli, s_cli) THEN RAISE EXCEPTION 'a dona da conta segue trancada'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  BEGIN
    -- o cancelamento de outra conta não pesa nesta
    INSERT INTO private.brizu_saidas_canceladas_sem_codigo (user_id) VALUES (v_wa);
    PERFORM pg_temp.quer('com o e-mail, não gasta', public.brizu_cancelar_saida_do_segundo_fator(v_cli, true), 'cancelada');
    PERFORM pg_temp.quer('sem pedido, não gasta', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'nao_ha');
    UPDATE auth.mfa_factors SET created_at = now() - interval '31 days' WHERE id = v_f;
    PERFORM public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
    PERFORM pg_temp.quer('o de outra conta não conta', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'cancelada');
    DELETE FROM private.brizu_saidas_canceladas_sem_codigo WHERE user_id = v_cli;
    -- um aplicativo novo ao lado do antigo: volta a exigir o e-mail
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES (gen_random_uuid(), v_cli, 'novo', 'totp', 'verified', now(), now(), 'x');
    PERFORM public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli);
    PERFORM pg_temp.quer('ATAQUE: cancela com o aplicativo novo', public.brizu_cancelar_saida_do_segundo_fator(v_cli, false), 'confirme_o_email');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- passou da validade: recomeça
  BEGIN
    UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() - interval '8 days' WHERE user_id = v_cli;
    IF public.brizu_concluir_saida_do_segundo_fator(v_cli, s_cli) THEN RAISE EXCEPTION 'concluiu um pedido velho'; END IF;
    IF NOT (public.brizu_pedir_saida_do_segundo_fator(v_cli, s_cli) ->> 'novo')::boolean THEN RAISE EXCEPTION 'pedido velho não recomeçou'; END IF;
    UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() - interval '8 days' WHERE user_id = v_cli;
    PERFORM private.brizu_descartar_vencidos(1000);
    IF EXISTS (SELECT 1 FROM private.brizu_saidas_do_segundo_fator WHERE user_id = v_cli) THEN RAISE EXCEPTION 'pedido vencido ficou guardado'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() WHERE user_id = v_cli;
  IF NOT public.brizu_concluir_saida_do_segundo_fator(v_cli, s_cli) THEN RAISE EXCEPTION 'passada a espera, não concluiu'; END IF;
  PERFORM pg_temp.quer('entrou', pg_temp.viva(v_cli, s_cli), 'true');
  PERFORM pg_temp.quer('ATAQUE: a senha de quem a fez pedir', (SELECT 'senha=' || encrypted_password FROM auth.users WHERE id = v_cli), 'senha=');
  PERFORM pg_temp.quer('até criar outra, só o e-mail abre a conta', public.brizu_sessao_em_recuperacao(v_cli)::text, s_cli::text);
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = s_ladrao) OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_cli)
     OR EXISTS (SELECT 1 FROM private.brizu_saidas_do_segundo_fator WHERE user_id = v_cli) THEN
    RAISE EXCEPTION 'sobrou o aplicativo, o pedido ou o outro aparelho';
  END IF;
  IF (SELECT count(*) FROM public.platform_audit_log WHERE target_user_id = v_cli AND action LIKE 'conta.saida_do_fator%') <> 2 THEN RAISE EXCEPTION 'auditoria incompleta'; END IF;
  IF (SELECT count(*) FROM private.brizu_avisos_por_email WHERE user_id = v_cli AND dados ->> 'passo' IN ('pedida', 'concluida')) <> 2 THEN RAISE EXCEPTION 'faltou aviso de um passo'; END IF;
  -- quem tem papel volta pelo resgate, com conferência; conta sem aplicativo não tem do que sair
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_plat] LOOP
    v_f := gen_random_uuid();
    PERFORM pg_temp.cadastra(v_quem, v_f);
    PERFORM pg_temp.verifica(v_f);
    IF public.brizu_pedir_saida_do_segundo_fator(v_quem, pg_temp.sessao(v_quem, now())) IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: conta com papel saiu sem conferência'; END IF;
    PERFORM pg_temp.quer('a tela não oferece', public.brizu_saida_do_segundo_fator(v_quem)::text, '{"serve": false,%');
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY[v_wa, v_estranho, gen_random_uuid()] LOOP
    PERFORM pg_temp.quer('sem aplicativo', public.brizu_saida_do_segundo_fator(v_quem)::text, '{"serve": false,%');
  END LOOP;

  -- ── vinte pedidos confirmados por estranhos: o da pessoa entra, e a plataforma o vê
  FOR v_n IN 1..20 LOOP
    v_p := gen_random_uuid();
    IF NOT public.brizu_abrir_pedido_de_resgate(v_p, 'fp-' || v_dona || '@teste.invalid', 'Loja', 'estranho' || v_n || '@teste.invalid', '11987654321', 'h')
       OR NOT public.brizu_confirmar_pedido_de_resgate(v_p, 'h') THEN RAISE EXCEPTION 'preparo: pedido % não entrou', v_n; END IF;
  END LOOP;
  v_p := gen_random_uuid();
  IF NOT public.brizu_abrir_pedido_de_resgate(v_p, 'fp-' || v_dona || '@teste.invalid', 'Prova FP', 'vitima@teste.invalid', '11987654321', 'certo')
     OR NOT public.brizu_confirmar_pedido_de_resgate(v_p, 'certo') THEN
    RAISE EXCEPTION 'ATAQUE: os pedidos de estranhos calaram a pessoa';
  END IF;
  DELETE FROM auth.mfa_factors WHERE user_id = v_plat;
  v_j := pg_temp.como_plataforma(v_plat);
  IF (SELECT count(*) FROM jsonb_array_elements(v_j) r WHERE r ->> 'informado' = 'fp-' || v_dona || '@teste.invalid') <> 21
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) r WHERE r ->> 'id' = v_p::text) THEN
    RAISE EXCEPTION 'a plataforma não vê o pedido da pessoa entre os outros';
  END IF;
  -- a mesma caixa continua com limite
  FOR v_n IN 1..5 LOOP
    PERFORM public.brizu_abrir_pedido_de_resgate(gen_random_uuid(), 'fp-alvo' || v_n || '@teste.invalid', 'Loja', 'caixa@teste.invalid', '11987654321', 'h');
  END LOOP;
  IF public.brizu_abrir_pedido_de_resgate(gen_random_uuid(), 'fp-alvo6@teste.invalid', 'Loja', 'caixa@teste.invalid', '11987654321', 'h') THEN RAISE EXCEPTION 'o limite por caixa sumiu'; END IF;

  -- ── a exclusão pedida ao estabelecimento: com ou sem registro de antes, a mesma resposta a quem não provou
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'ANTIGA', '11933351401', v_wa, now() - interval '200 days') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja2, 'DE AGORA', '11933351499', v_wa, now()) RETURNING id INTO v_ficha2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'COM EMAIL', '11933351498', v_estranho, now()) RETURNING id INTO v_ficha3;
  SET LOCAL session_replication_role = origin;
  FOREACH v_quem IN ARRAY ARRAY[v_ficha, v_ficha2, v_ficha3, gen_random_uuid()] LOOP
    PERFORM pg_temp.quer('ATAQUE: pede a exclusão', public.lgpd_pedir_exclusao_na_loja(v_wa, v_quem, s_dele::text)::text, '{"situacao": "confirme_o_aparelho"}');
  END LOOP;
  PERFORM pg_temp.quer('ATAQUE: sem dizer a sessão', public.lgpd_pedir_exclusao_na_loja(v_wa, v_ficha, NULL)::text, '{"situacao": "confirme_o_aparelho"}');
  PERFORM pg_temp.quer('ATAQUE: sessão de outra conta', public.lgpd_pedir_exclusao_na_loja(v_wa, v_ficha, s_cli::text)::text, '{"situacao": "confirme_o_aparelho"}');
  IF EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE user_id = v_wa) THEN RAISE EXCEPTION 'ATAQUE: o pedido foi gravado'; END IF;
  PERFORM pg_temp.quer('conta com e-mail pede', public.lgpd_pedir_exclusao_na_loja(v_estranho, v_ficha3, NULL) ->> 'situacao', 'criado');
  -- ela pede, e o estabelecimento atende
  BEGIN
    v_j := public.lgpd_pedir_exclusao_na_loja(v_wa, v_ficha, s_dela::text);
    PERFORM pg_temp.quer('ela pede', v_j ->> 'situacao', 'criado');
    PERFORM pg_temp.quer('e é atendida', public.lgpd_anonimizar_ficha(v_dona, (v_j ->> 'id')::uuid) ->> 'situacao', 'anonimizado');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- a gerência abriu a ficha a ele por engano: ele pede, e ela desfaz. Quem tem gestão não apaga mais por este pedido
  INSERT INTO private.brizu_fichas_do_aparelho (aparelho_id, client_id) SELECT a.id, v_ficha FROM private.brizu_aparelhos a WHERE a.user_id = v_wa AND a.provado_em IS NULL;
  PERFORM pg_temp.quer('só a ficha aberta', public.lgpd_pedir_exclusao_na_loja(v_wa, v_ficha2, s_dele::text) ->> 'situacao', 'confirme_o_aparelho');
  v_j := public.lgpd_pedir_exclusao_na_loja(v_wa, v_ficha, s_dele::text);
  PERFORM pg_temp.quer('com a ficha aberta, pede', v_j ->> 'situacao', 'criado');
  BEGIN
    PERFORM pg_temp.quer('confirmado, atende', public.lgpd_anonimizar_ficha(v_dona, (v_j ->> 'id')::uuid) ->> 'situacao', 'anonimizado');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  BEGIN
    DELETE FROM private.brizu_fichas_do_aparelho WHERE client_id = v_ficha;
    FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger] LOOP
      PERFORM pg_temp.quer('ATAQUE: atende sem confirmação', public.lgpd_anonimizar_ficha(v_quem, (v_j ->> 'id')::uuid)::text, '{"situacao": "aparelho_sem_confirmacao"}');
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- "Não fui eu" tira o aparelho: o pedido dele para, e segue aberto para a gestão recusar
  PERFORM private.brizu_so_este_aparelho(v_wa, s_dela::text, private.brizu_hash_do_aparelho(dela));
  PERFORM pg_temp.quer('ATAQUE: atende depois do "Não fui eu"', public.lgpd_anonimizar_ficha(v_dona, (v_j ->> 'id')::uuid)::text, '{"situacao": "aparelho_sem_confirmacao"}');
  IF (SELECT name FROM public.clients WHERE id = v_ficha) <> 'ANTIGA' OR (SELECT status FROM public.lgpd_pedidos_titular WHERE id = (v_j ->> 'id')::uuid) <> 'aberto' THEN
    RAISE EXCEPTION 'ATAQUE: o histórico dela sumiu, ou o pedido fechou sozinho';
  END IF;
  PERFORM pg_temp.quer('a gestão recusa', public.lgpd_recusar_pedido(v_dona, (v_j ->> 'id')::uuid, 'Pedido de outra pessoa')::text, '%recusado%');

  -- ── nada disto abre para quem fala com a API
  FOREACH v_t IN ARRAY ARRAY['public.brizu_recusa_do_segundo_fator(uuid)', 'public.brizu_saida_do_segundo_fator(uuid)', 'public.brizu_pedir_saida_do_segundo_fator(uuid,uuid)',
                             'public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)', 'public.brizu_cancelar_saida_do_segundo_fator(uuid,boolean)',
                             'public.lgpd_pedir_exclusao_na_loja(uuid,uuid,text)'] LOOP
    IF has_function_privilege('anon', v_t, 'EXECUTE') OR has_function_privilege('authenticated', v_t, 'EXECUTE') OR NOT has_function_privilege('service_role', v_t, 'EXECUTE') THEN
      RAISE EXCEPTION '% com permissão errada', v_t;
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', 'private.lgpd_pedir_exclusao_na_loja(uuid,uuid)', 'EXECUTE') OR has_table_privilege('service_role', 'private.brizu_pedidos_por_aparelho', 'SELECT') THEN
    RAISE EXCEPTION 'o pedido sem a sessão ainda tem como ser feito';
  END IF;
  IF has_table_privilege('authenticated', 'private.brizu_saidas_do_segundo_fator', 'SELECT') OR has_table_privilege('service_role', 'private.brizu_saidas_do_segundo_fator', 'SELECT') THEN
    RAISE EXCEPTION 'pedido de saída aberto à API';
  END IF;
END $$;

SELECT 'ok: segundo fator só de quem provou' AS resultado;
ROLLBACK;
