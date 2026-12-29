-- Conta com segundo fator: mudar credencial pede uma liberação da sessão que o conferiu (20261124003572).
--
-- Prova:
--   * o ATAQUE: com só a senha, o Auth não troca senha, e-mail, telefone, login ligado nem fator de dona, sócia, equipe, cliente
--     final e super administração que tenham o código por e-mail ou o aplicativo; quem não tem segundo fator não muda em nada;
--   * o invasor que repete o pedido dele ENQUANTO a dona troca não passa nem gasta a liberação dela, e a mudança dela passa: senha,
--     telefone, aplicativo, Google, primeiro e-mail e fim do resgate;
--   * CONTRAPROVA: sem os gatilhos desta migração, o mesmo invasor passa;
--   * o segredo nunca fica gravado, certo ou errado, venha de quem vier;
--   * só a sessão que provou o fator há até 15 minutos libera: nem outra da mesma conta, nem a do suporte;
--   * a lista cheia, o fator da dona apagado pelo invasor e a dona que desiste e recomeça;
--   * desligar o código por e-mail, desarme do cadastro, exclusão da conta e entrada continuam certos;
--   * ninguém de fora grava em auth.users, auth.identities ou auth.mfa_factors pela API, nem por função nossa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- UM pedido ao Auth: os comandos numa transação dele, com o gatilho do fim. Devolve o erro, ou "passou"; o que passou fica
CREATE FUNCTION pg_temp.auth(VARIADIC _sql text[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := 'passou'; v_um text;
BEGIN
  -- cada pedido é uma transação do Auth: o que ficou de antes é conferido antes
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  BEGIN
    FOREACH v_um IN ARRAY _sql LOOP EXECUTE v_um; END LOOP;
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN v := SQLERRM;
  END;
  RESET SESSION AUTHORIZATION;
  SET CONSTRAINTS ALL DEFERRED;
  -- o próximo pedido é outra transação: aqui é tudo uma só, então a marca desta é trocada
  UPDATE private.brizu_liberacoes SET transacao = '3'::xid8 WHERE transacao IS NOT NULL;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;

-- os pedidos, na ordem em que o Auth grava
CREATE FUNCTION pg_temp.senha(_conta uuid, _nova text, _segredo text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(VARIADIC array_remove(ARRAY[
    format('UPDATE auth.users SET encrypted_password = %L WHERE id = %L', _nova, _conta),
    CASE WHEN _segredo IS NOT NULL THEN format('UPDATE auth.users SET raw_user_meta_data = coalesce(raw_user_meta_data, ''{}'') || %L WHERE id = %L',
                                               jsonb_build_object('brizu_liberacao', _segredo), _conta) END], NULL));
$f$;
CREATE FUNCTION pg_temp.email(_conta uuid, _email text, _segredo text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(VARIADIC array_remove(ARRAY[
    format('UPDATE auth.users SET encrypted_password = ''do-servidor'' WHERE id = %L', _conta),
    format('INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (gen_random_uuid(), %L, ''email'', %L, ''{}'')
            ON CONFLICT DO NOTHING', _conta, _conta),
    format('UPDATE auth.users SET email = %L WHERE id = %L', _email, _conta),
    CASE WHEN _segredo IS NOT NULL THEN format('UPDATE auth.users SET raw_user_meta_data = %L WHERE id = %L',
                                               jsonb_build_object('brizu_liberacao', _segredo), _conta) END], NULL));
$f$;
CREATE FUNCTION pg_temp.pede_sms(_conta uuid, _fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('UPDATE auth.users SET phone_change = %L WHERE id = %L', _fone, _conta)); $f$;
CREATE FUNCTION pg_temp.confirma_sms(_conta uuid, _fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('UPDATE auth.users SET phone = %L, phone_change = '''' WHERE id = %L', _fone, _conta)); $f$;
CREATE FUNCTION pg_temp.google(_conta uuid, _email text, _verificado boolean DEFAULT true, _provedor text DEFAULT 'google') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (gen_random_uuid(), %L, %L, %L, %L)',
    _conta, _provedor, gen_random_uuid(), jsonb_build_object('email', _email, 'email_verified', _verificado))); $f$;
CREATE FUNCTION pg_temp.cadastra(_conta uuid, _fator uuid, _nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
    VALUES (%L, %L, %L, ''totp'', ''unverified'', ''s'', now(), now())', _fator, _conta, _nome)); $f$;
CREATE FUNCTION pg_temp.confere(_fator uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('UPDATE auth.mfa_factors SET status = ''verified'' WHERE id = %L', _fator)); $f$;
CREATE FUNCTION pg_temp.tira(_fator uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth(format('DELETE FROM auth.mfa_factors WHERE id = %L', _fator)); $f$;

-- o que não pode mudar sem a pessoa
CREATE FUNCTION pg_temp.retrato(_conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|', u.encrypted_password, u.email, u.phone, u.email_change, u.phone_change, u.raw_user_meta_data,
           (SELECT string_agg(i.provider || i.provider_id, ',' ORDER BY i.id) FROM auth.identities i WHERE i.user_id = u.id),
           (SELECT string_agg(f.id || f.status::text, ',' ORDER BY f.id) FROM auth.mfa_factors f WHERE f.user_id = u.id))
    FROM auth.users u WHERE u.id = _conta; $f$;
-- quem só tem a senha tenta tudo, com o e-mail da conta e com outros. Sem segundo fator, tudo passa e é desfeito
CREATE FUNCTION pg_temp.invasor(_conta uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text[] := '{}'; i integer; v_r text; v_email text := (SELECT u.email FROM auth.users u WHERE u.id = _conta);
BEGIN
  FOR i IN 1..9 LOOP
    BEGIN
      v_r := CASE i
        WHEN 1 THEN pg_temp.senha(_conta, 'do-invasor')
        WHEN 2 THEN pg_temp.senha(_conta, 'do-invasor', repeat('a', 64))
        WHEN 3 THEN pg_temp.auth(format('UPDATE auth.users SET email = ''invasor@teste.invalid'' WHERE id = %L', _conta))
        WHEN 4 THEN pg_temp.auth(format('UPDATE auth.users SET email_change = ''invasor@teste.invalid'' WHERE id = %L', _conta))
        WHEN 5 THEN pg_temp.pede_sms(_conta, '5511900006666')
        WHEN 6 THEN pg_temp.confirma_sms(_conta, '5511900006666')
        WHEN 7 THEN pg_temp.google(_conta, 'invasor@teste.invalid')
        WHEN 8 THEN pg_temp.google(_conta, v_email, false)
        WHEN 9 THEN pg_temp.cadastra(_conta, gen_random_uuid(), 'do invasor #' || repeat('a', 64)) END;
      RAISE EXCEPTION USING ERRCODE = 'P3572', MESSAGE = v_r;
    EXCEPTION WHEN SQLSTATE 'P3572' THEN v := v || SQLERRM;
    END;
  END LOOP;
  RETURN array_to_string(ARRAY(SELECT DISTINCT x FROM unnest(v) x), ' + ');
END $f$;
CREATE FUNCTION pg_temp.entra(_conta uuid, _meio text DEFAULT NULL, _ha interval DEFAULT '1 minute') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (v, _conta, now(), now(), CASE WHEN _meio = 'totp' THEN 'aal2' ELSE 'aal1' END::auth.aal_level);
  INSERT INTO auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
  VALUES (gen_random_uuid(), v, now(), now(), 'password');
  IF _meio = 'totp' THEN
    INSERT INTO auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
    VALUES (gen_random_uuid(), v, clock_timestamp() - _ha, clock_timestamp() - _ha, 'totp');
  ELSIF _meio IS NOT NULL THEN
    INSERT INTO private.brizu_sessao_confirmada (session_id, user_id, meio, confirmada_em) VALUES (v, _conta, _meio, clock_timestamp() - _ha);
  END IF;
  RETURN v;
END $f$;
-- a tela, pela API: a situação, ou o segredo quando há um
CREATE FUNCTION pg_temp.libera(_conta uuid, _sessao uuid, _tipo text, _valor text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v jsonb; v_erro text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _conta, 'session_id', _sessao, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    v := public.brizu_liberar_credencial(_tipo, _valor);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v_erro, v ->> 'segredo', v ->> 'situacao');
END $f$;
CREATE FUNCTION pg_temp.conta(_email text, _fator text DEFAULT 'email') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (v, _email, now(), 'dela');
  IF _fator = 'email' THEN INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v);
  ELSIF _fator = 'aplicativo' THEN
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
    VALUES (gen_random_uuid(), v, 'dela', 'totp', 'verified', 's', now(), now());
  ELSIF _fator = 'chave' THEN
    INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v, 'k-' || v, 'x');
  END IF;
  RETURN v;
END $f$;

-- ── cada papel, com cada fator ───────────────────────────────────────────────────────────
DO $$
DECLARE
  v_papel text; v_fator text; v_id uuid; v_s uuid; v_seg text; v_antes text; v_loja uuid := gen_random_uuid(); v_dona uuid := pg_temp.conta('loja3572@teste.invalid', 'nenhum');
  c_falta constant text := 'falta_segundo_fator';
BEGIN
  INSERT INTO public.shops (ramos, id, name, slug, owner_id) VALUES (ARRAY['barbearia'], v_loja, 'Prova 3572', 'prova-3572', v_dona);
  FOREACH v_papel IN ARRAY ARRAY['dona', 'socia', 'equipe', 'cliente', 'plataforma'] LOOP
    FOREACH v_fator IN ARRAY ARRAY['nenhum', 'chave', 'email', 'aplicativo'] LOOP
      v_id := pg_temp.conta(format('p3572-%s-%s@teste.invalid', v_papel, v_fator), v_fator);
      IF v_papel IN ('dona', 'socia', 'equipe') THEN
        INSERT INTO public.shop_members (shop_id, user_id, role)
        VALUES (v_loja, v_id, (CASE v_papel WHEN 'equipe' THEN 'reception' ELSE 'owner' END)::public.member_role);
      ELSIF v_papel = 'plataforma' THEN
        INSERT INTO public.user_roles (user_id, role) VALUES (v_id, 'super_admin');
      END IF;
      v_s := pg_temp.entra(v_id);
      PERFORM pg_temp.quer(format('ATAQUE: %s com %s, só a senha', v_papel, v_fator), pg_temp.invasor(v_id),
                           CASE WHEN v_fator IN ('nenhum', 'chave') THEN 'passou' ELSE c_falta END);
      PERFORM pg_temp.quer('a tela, só com a senha', pg_temp.libera(v_id, v_s, 'senha'), CASE WHEN v_fator IN ('nenhum', 'chave') THEN 'livre' ELSE 'sem sessão' END);
      CONTINUE WHEN v_fator IN ('nenhum', 'chave');

      -- a dona conferiu e liberou a senha: o invasor continua de fora, e não gasta a dela
      v_s := pg_temp.entra(v_id, CASE v_fator WHEN 'email' THEN 'codigo_email' ELSE 'totp' END);
      v_seg := pg_temp.libera(v_id, v_s, 'senha');
      v_antes := pg_temp.retrato(v_id);
      PERFORM pg_temp.quer('ATAQUE: enquanto a dona troca a senha', pg_temp.invasor(v_id), c_falta);
      PERFORM pg_temp.quer('nada mudou', pg_temp.retrato(v_id), v_antes);
      PERFORM pg_temp.quer('a dona troca a senha', pg_temp.senha(v_id, 'nova-dela', v_seg), 'passou');
      PERFORM pg_temp.quer('ATAQUE: o segredo já usado', pg_temp.senha(v_id, 'do-invasor', v_seg), c_falta);
      PERFORM pg_temp.quer('a senha é a dela', (SELECT u.encrypted_password || coalesce(u.raw_user_meta_data::text, '{}') FROM auth.users u WHERE u.id = v_id), 'nova-dela{}');
    END LOOP;
  END LOOP;
END $$;

-- ── os outros tipos, com o invasor no meio ───────────────────────────────────────────────
DO $$
DECLARE
  v_id uuid := pg_temp.conta('dela3572@teste.invalid'); v_outra uuid := pg_temp.conta('outra3572@teste.invalid');
  v_s uuid; v_dele uuid; v_x uuid; v_f uuid := gen_random_uuid(); v_f2 uuid := gen_random_uuid(); v_seg text; v_ate timestamptz; v_n integer;
  c_falta constant text := 'falta_segundo_fator';
BEGIN
  v_dele := pg_temp.entra(v_id);
  v_s := pg_temp.entra(v_id, 'codigo_email');

  -- telefone
  PERFORM pg_temp.quer('libera o número dela', pg_temp.libera(v_id, v_s, 'telefone', '+55 11 90000-1111'), 'liberada');
  PERFORM pg_temp.quer('ATAQUE: enquanto ela pede o código', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('ela pede o código', pg_temp.pede_sms(v_id, '5511900001111'), 'passou');
  SELECT l.vale_ate INTO v_ate FROM private.brizu_liberacoes l WHERE l.user_id = v_id AND l.tipo = 'telefone';
  IF v_ate < now() + interval '55 minutes' THEN RAISE EXCEPTION 'pedido o código, ela só tem até %', v_ate; END IF;
  PERFORM pg_temp.quer('ATAQUE: enquanto ela digita', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('pedir de novo o mesmo número não encurta o prazo', pg_temp.libera(v_id, v_s, 'telefone', '5511900001111'), 'liberada');
  SELECT l.vale_ate INTO v_ate FROM private.brizu_liberacoes l WHERE l.user_id = v_id AND l.tipo = 'telefone';
  IF v_ate < now() + interval '55 minutes' THEN RAISE EXCEPTION 'reenviado o código, ela só tem até %', v_ate; END IF;
  PERFORM pg_temp.quer('ela confirma', pg_temp.confirma_sms(v_id, '5511900001111'), 'passou');
  PERFORM pg_temp.quer('ATAQUE: outra troca com a mesma liberação', pg_temp.confirma_sms(v_id, '5511900006666'), c_falta);
  PERFORM pg_temp.quer('número que não é número', pg_temp.libera(v_id, v_s, 'telefone', '12'), 'pedido inválido');
  PERFORM pg_temp.quer('tipo que não existe', pg_temp.libera(v_id, v_s, 'email'), 'pedido inválido');

  -- Google e Apple
  PERFORM pg_temp.quer('libera o Google', pg_temp.libera(v_id, v_s, 'identidade', 'google'), 'liberada');
  PERFORM pg_temp.quer('ATAQUE: enquanto ela liga o Google', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('a Apple não foi liberada', pg_temp.google(v_id, 'dela3572@teste.invalid', true, 'apple'), c_falta);
  PERFORM pg_temp.quer('ela liga o Google dela', pg_temp.google(v_id, 'Dela3572@teste.invalid'), 'passou');
  PERFORM pg_temp.quer('ATAQUE: outro login com a mesma liberação', pg_temp.google(v_id, 'dela3572@teste.invalid'), c_falta);
  PERFORM pg_temp.quer('entrar pelo Google já ligado', pg_temp.auth(format('UPDATE auth.identities SET last_sign_in_at = now() WHERE user_id = %L', v_id)), 'passou');
  PERFORM pg_temp.quer('ATAQUE: desligar um login', pg_temp.auth(format('DELETE FROM auth.identities WHERE user_id = %L', v_id)), c_falta);
  PERFORM pg_temp.quer('ATAQUE: levar o login para outra conta', pg_temp.auth(format('UPDATE auth.identities SET user_id = %L WHERE user_id = %L', v_outra, v_id)), c_falta);

  -- aplicativo. Antes de ela ligar o código por e-mail, o invasor encheu a lista, um deles com o nome que a tela usa
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
  SELECT CASE i WHEN 1 THEN v_f2 ELSE gen_random_uuid() END, v_id, CASE i WHEN 1 THEN 'Aplicativo' ELSE 'cheio ' || i END, 'totp', 'unverified', 's', now(), now()
    FROM generate_series(1, 10) i;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('ATAQUE: fator de antes, que ele conhece, passa a valer', pg_temp.confere(v_f2), c_falta);
  v_seg := pg_temp.libera(v_id, v_s, 'aplicativo');
  SELECT count(*) INTO v_n FROM auth.mfa_factors f WHERE f.user_id = v_id;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ATAQUE: a lista cheia continua, com %', v_n; END IF;
  PERFORM pg_temp.quer('ATAQUE: enquanto ela cadastra', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('ela cadastra', pg_temp.cadastra(v_id, v_f, 'Aplicativo #' || v_seg), 'passou');
  PERFORM pg_temp.quer('o nome não guarda o segredo', (SELECT f.friendly_name FROM auth.mfa_factors f WHERE f.id = v_f), 'Aplicativo');
  PERFORM pg_temp.quer('ATAQUE: outro com o mesmo segredo', pg_temp.cadastra(v_id, gen_random_uuid(), 'Outro #' || v_seg), c_falta);
  PERFORM pg_temp.quer('ATAQUE: enquanto ela digita o código', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('o invasor apaga o fator dela', pg_temp.tira(v_f), 'passou');
  IF NOT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.id = v_f) THEN RAISE EXCEPTION 'ATAQUE: o fator que ela estava cadastrando sumiu'; END IF;
  -- ela desiste e recomeça
  v_seg := pg_temp.libera(v_id, v_s, 'aplicativo');
  PERFORM pg_temp.quer('ela recomeça', pg_temp.cadastra(v_id, v_f2, 'Aplicativo #' || v_seg), 'passou');
  PERFORM pg_temp.quer('ela confere', pg_temp.confere(v_f2), 'passou');
  PERFORM pg_temp.quer('ATAQUE: tirar o aplicativo dela', pg_temp.tira(v_f2), c_falta);
  PERFORM pg_temp.quer('ela libera a saída', pg_temp.libera(v_id, v_s, 'desligar_aplicativo', v_f2::text), 'liberada');
  PERFORM pg_temp.quer('ATAQUE: enquanto ela desliga', pg_temp.invasor(v_id), c_falta);
  PERFORM pg_temp.quer('ela tira', pg_temp.tira(v_f2), 'passou');
  PERFORM pg_temp.quer('fator de outra conta', pg_temp.libera(v_outra, pg_temp.entra(v_outra, 'chave'), 'desligar_aplicativo', v_f2::text), 'pedido inválido');

  -- quem libera: só a sessão que provou, há pouco, e enquanto existe
  PERFORM pg_temp.quer('ATAQUE: a sessão dele, com a dela conferida', pg_temp.libera(v_id, v_dele, 'senha'), 'sem sessão');
  PERFORM pg_temp.quer('conferência de 16 minutos', pg_temp.libera(v_id, pg_temp.entra(v_id, 'codigo_email', '16 minutes'), 'senha'), 'confirmar');
  PERFORM pg_temp.quer('aplicativo de quem só tem a senha', pg_temp.libera(v_id, pg_temp.entra(v_id, 'totp'), 'senha'), 'sem sessão');
  PERFORM pg_temp.quer('sessão de outra conta', pg_temp.libera(v_id, pg_temp.entra(v_outra, 'codigo_email'), 'senha'), 'sem sessão');
  v_seg := pg_temp.libera(v_id, v_s, 'senha');
  UPDATE private.brizu_liberacoes SET vale_ate = clock_timestamp() WHERE user_id = v_id AND tipo = 'senha';
  PERFORM pg_temp.quer('liberação vencida', pg_temp.senha(v_id, 'tarde', v_seg), c_falta);
  v_seg := pg_temp.libera(v_id, v_s, 'senha');
  PERFORM pg_temp.quer('o segredo dela em outra conta', pg_temp.senha(v_outra, 'x', v_seg), c_falta);
  DELETE FROM auth.sessions WHERE id = v_s;
  PERFORM pg_temp.quer('sessão encerrada leva a liberação', pg_temp.senha(v_id, 'x', v_seg), c_falta);

  -- a do suporte: aberta, a API nem chega à função; encerrada, não prova o fator da pessoa
  v_s := pg_temp.entra(v_id, 'chave');
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (gen_random_uuid(), 'equipe3572@teste.invalid', now()) RETURNING id INTO v_x;
  INSERT INTO private.brizu_sessoes_de_suporte (user_id, ator, ator_sessao, shop_id, motivo, session_id, vale_ate, encerrada_em)
  VALUES (v_id, v_x, gen_random_uuid(), (SELECT s.id FROM public.shops s WHERE s.slug = 'prova-3572'), 'prova', v_s, now() - interval '1 minute', now());
  IF private.brizu_sessao_provou_o_fator(v_id, v_s) THEN RAISE EXCEPTION 'ATAQUE: a sessão do suporte prova o fator'; END IF;
END $$;

-- ── o SMS: o envio pergunta antes de contar e de mandar ──────────────────────────────────
DO $$
DECLARE
  v_id uuid := pg_temp.conta('sms3572@teste.invalid'); v_livre uuid := pg_temp.conta('semfator3572@teste.invalid', 'nenhum'); v_corte uuid := pg_temp.conta('corte3572@teste.invalid', 'nenhum');
  v_s uuid; v_papel text; v_f text;
BEGIN
  v_s := pg_temp.entra(v_id, 'codigo_email');
  PERFORM pg_temp.quer('ATAQUE: sem liberação', public.brizu_sms_da_troca(v_id, '5511911106666'), 'sem_liberacao');
  PERFORM pg_temp.quer('ela libera', pg_temp.libera(v_id, v_s, 'telefone', '5511911101111'), 'liberada');
  PERFORM pg_temp.quer('ATAQUE: o número dele, na vez dela', public.brizu_sms_da_troca(v_id, '5511911106666'), 'sem_liberacao');
  PERFORM pg_temp.quer('o dela', public.brizu_sms_da_troca(v_id, '5511911101111'), 'pode');
  PERFORM pg_temp.quer('ela pede o código', pg_temp.pede_sms(v_id, '5511911101111'), 'passou');
  PERFORM pg_temp.quer('ATAQUE: repetir o número dela', public.brizu_sms_da_troca(v_id, '5511911101111'), 'ja_enviado');
  PERFORM pg_temp.quer('ela reenvia', pg_temp.libera(v_id, v_s, 'telefone', '5511911101111'), 'liberada');
  PERFORM pg_temp.quer('com a liberação nova, outro SMS', public.brizu_sms_da_troca(v_id, '5511911101111'), 'pode');
  PERFORM pg_temp.quer('um só', public.brizu_sms_da_troca(v_id, '5511911101111'), 'ja_enviado');
  PERFORM pg_temp.quer('ela confirma', pg_temp.confirma_sms(v_id, '5511911101111'), 'passou');
  PERFORM pg_temp.quer('gasta a liberação, nada mais sai', public.brizu_sms_da_troca(v_id, '5511911101111'), 'sem_liberacao');
  PERFORM pg_temp.libera(v_id, v_s, 'telefone', '5511911103333');
  UPDATE private.brizu_liberacoes SET vale_ate = clock_timestamp() WHERE user_id = v_id AND tipo = 'telefone';
  PERFORM pg_temp.quer('liberação vencida', public.brizu_sms_da_troca(v_id, '5511911103333'), 'sem_liberacao');
  -- a mesma resposta do gatilho, para quem não pede liberação e para quem tem o corte por aparelho
  PERFORM pg_temp.quer('conta sem segundo fator', public.brizu_sms_da_troca(v_livre, '5511911104444') || ' ' || pg_temp.pede_sms(v_livre, '5511911104444'), 'livre passou');
  INSERT INTO private.brizu_contas_por_aparelho (user_id) VALUES (v_corte);
  PERFORM pg_temp.quer('com o corte por aparelho', public.brizu_sms_da_troca(v_corte, '5511911105555'), 'sem_liberacao');
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'supabase_auth_admin'] LOOP
    FOREACH v_f IN ARRAY ARRAY['public.brizu_sms_da_troca(uuid,text)', 'private.brizu_telefone_pede_liberacao(uuid)'] LOOP
      IF has_function_privilege(v_papel, v_f, 'EXECUTE') <> (v_papel = 'service_role' AND v_f LIKE 'public.%') THEN RAISE EXCEPTION 'porta errada: % em %', v_papel, v_f; END IF;
    END LOOP;
  END LOOP;
END $$;

-- ── o segredo não fica em lugar nenhum ───────────────────────────────────────────────────
DO $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data) VALUES (v_id, 'meta3572@teste.invalid', now(), '{"brizu_liberacao": "x", "full_name": "Ana"}');
  PERFORM pg_temp.quer('no cadastro', (SELECT u.raw_user_meta_data::text FROM auth.users u WHERE u.id = v_id), '{"full_name": "Ana"}');
  UPDATE auth.users SET raw_user_meta_data = '{"brizu_liberacao": {"a": 1}, "full_name": "Bia"}' WHERE id = v_id;
  PERFORM pg_temp.quer('pela manutenção', (SELECT u.raw_user_meta_data::text FROM auth.users u WHERE u.id = v_id), '{"full_name": "Bia"}');
  PERFORM pg_temp.quer('pelo Auth, errado', pg_temp.auth(format('UPDATE auth.users SET raw_user_meta_data = ''{"brizu_liberacao": null}'' WHERE id = %L', v_id)), 'passou');
  PERFORM pg_temp.quer('sai também', (SELECT u.raw_user_meta_data::text FROM auth.users u WHERE u.id = v_id), '{}');
END $$;

-- ── as liberações que valiam pela conta: telefone, primeiro e-mail e resgate ─────────────
-- cada uma com o invasor no meio e, como contraprova, sem os gatilhos desta migração
CREATE FUNCTION pg_temp.janelas(_rotulo text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_wa uuid := gen_random_uuid(); v_s uuid;
  v_ap text := md5(_rotulo) || md5('a' || _rotulo);
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password)
  VALUES (v_wa, 'wa_3572' || _rotulo || '@dz23.local', now(), '55119' || lpad((abs(hashtext(_rotulo)) % 99999999)::text, 8, '0'), now(), 'dela');
  v_s := pg_temp.entra(v_wa);
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_wa, private.brizu_hash_do_aparelho(v_ap), now() - interval '1 year', now());
  INSERT INTO private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) VALUES (v_s, v_wa, private.brizu_hash_do_aparelho(v_ap));

  -- telefone (20261124003497)
  PERFORM pg_temp.quer(_rotulo || ': sem liberação, nem ela', pg_temp.pede_sms(v_wa, '5511900002222'), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer(_rotulo || ': ela libera o número', pg_temp.libera(v_wa, v_s, 'telefone', '5511900002222'), 'liberada');
  PERFORM pg_temp.quer(_rotulo || ', ATAQUE: o número dele na vez dela', pg_temp.pede_sms(v_wa, '5511900007777'), _espera);
  IF _espera = 'passou' THEN RETURN; END IF;
  PERFORM pg_temp.quer(_rotulo || ': ela pede', pg_temp.pede_sms(v_wa, '5511900002222'), 'passou');
  PERFORM pg_temp.quer(_rotulo || ', ATAQUE: confirma o dele', pg_temp.confirma_sms(v_wa, '5511900007777'), _espera);
  PERFORM pg_temp.quer(_rotulo || ': ela confirma', pg_temp.confirma_sms(v_wa, '5511900002222'), 'passou');
END $f$;
DO $$
DECLARE
  v_wa uuid; v_cli uuid; v_seg text; v_antes text; v_modo text; v_link text; v_r jsonb; c_falta constant text := 'falta_segundo_fator';
BEGIN
  PERFORM pg_temp.janelas('com', c_falta);

  FOREACH v_modo IN ARRAY ARRAY['com', 'sem'] LOOP
    IF v_modo = 'sem' THEN
      ALTER TABLE auth.users DISABLE TRIGGER ab_brizu_exige_liberacao;
      ALTER TABLE auth.users DISABLE TRIGGER zz_brizu_confere_o_segredo;
      PERFORM pg_temp.janelas('contraprova', 'passou');
    END IF;

    -- primeiro e-mail (20261124003447)
    v_wa := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (v_wa, 'wa_b3572' || v_modo || '@dz23.local', now(), 'dela');
    PERFORM pg_temp.quer('sem o pedido do número, o servidor não libera', public.brizu_liberar_primeiro_email(v_wa, 'x@teste.invalid'), NULL);
    INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate) VALUES (v_wa, 'email', 'h', now(), now() + interval '5 minutes');
    PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: a senha dele antes de ela provar, ' || v_modo, pg_temp.senha(v_wa, 'do-invasor'), CASE v_modo WHEN 'com' THEN c_falta ELSE 'passou' END);
    IF v_modo = 'com' THEN
      v_seg := public.brizu_liberar_primeiro_email(v_wa, 'Primeiro3572@teste.invalid');
      v_antes := pg_temp.retrato(v_wa);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: a senha', pg_temp.senha(v_wa, 'do-invasor'), c_falta);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: segredo inventado', pg_temp.senha(v_wa, 'do-invasor', repeat('b', 64)), c_falta);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: só a senha, com o segredo certo', pg_temp.senha(v_wa, 'do-invasor', v_seg), c_falta);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: outro e-mail', pg_temp.email(v_wa, 'invasor@teste.invalid'), c_falta);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: o mesmo e-mail com a senha dele', pg_temp.email(v_wa, 'primeiro3572@teste.invalid'), c_falta);
      PERFORM pg_temp.quer('primeiro e-mail, ATAQUE: por link', pg_temp.auth(format('UPDATE auth.users SET email_change = ''primeiro3572@teste.invalid'' WHERE id = %L', v_wa)), c_falta);
      PERFORM pg_temp.quer('nada mudou', pg_temp.retrato(v_wa), v_antes);
      PERFORM pg_temp.quer('o servidor conclui', pg_temp.email(v_wa, 'primeiro3572@teste.invalid', v_seg), 'passou');
      PERFORM pg_temp.quer('a senha é a dela', (SELECT u.encrypted_password || u.email FROM auth.users u WHERE u.id = v_wa), 'do-servidorprimeiro3572@teste.invalid');
    END IF;

    -- fim do resgate (20261124003445): o invasor tem sessão e aplicativo na conta
    v_cli := pg_temp.conta('resgate3572' || v_modo || '@teste.invalid', 'aplicativo');
    PERFORM pg_temp.entra(v_cli, 'totp');
    v_link := md5(v_modo) || md5('link' || v_modo);
    INSERT INTO private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, estado, user_id, libera_em, link_hash, link_expira)
    VALUES (gen_random_uuid(), 'x', 'Prova', 'volta3572' || v_modo || '@teste.invalid', '11987654321', 'liberado', v_cli, now() - interval '1 minute', v_link, now() + interval '1 hour');
    PERFORM pg_temp.quer('resgate liberado, antes de abrir o link', pg_temp.senha(v_cli, 'do-invasor'), 'resgate_em_andamento');
    v_r := public.brizu_abrir_conclusao_do_resgate(v_link);
    PERFORM pg_temp.quer('resgate, ATAQUE: a senha dele nos 5 minutos, ' || v_modo, pg_temp.senha(v_cli, 'do-invasor'), CASE v_modo WHEN 'com' THEN c_falta ELSE 'passou' END);
    CONTINUE WHEN v_modo = 'sem';
    PERFORM pg_temp.quer('resgate, ATAQUE: tudo', pg_temp.invasor(v_cli), c_falta);
    PERFORM pg_temp.quer('resgate, ATAQUE: a sessão dele, com o aplicativo dele, libera a senha',
      pg_temp.senha(v_cli, 'do-invasor', pg_temp.libera(v_cli, (SELECT s.id FROM auth.sessions s WHERE s.user_id = v_cli), 'senha')), c_falta);
    PERFORM pg_temp.quer('resgate, ATAQUE: só a senha, com o segredo certo', pg_temp.senha(v_cli, 'do-invasor', v_r ->> 'segredo'), c_falta);
    PERFORM pg_temp.quer('o servidor conclui o resgate', pg_temp.email(v_cli, 'volta3572com@teste.invalid', v_r ->> 'segredo'), 'passou');
    PERFORM pg_temp.quer('e fecha', public.brizu_fechar_resgate((v_r ->> 'id')::uuid)::text, 'true');
    IF EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_cli) OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_cli)
       OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_cli AND u.encrypted_password = 'do-servidor' AND u.email = 'volta3572com@teste.invalid') THEN
      RAISE EXCEPTION 'o resgate terminou e a conta não é só de quem resgatou';
    END IF;
  END LOOP;
  ALTER TABLE auth.users ENABLE TRIGGER ab_brizu_exige_liberacao;
  ALTER TABLE auth.users ENABLE TRIGGER zz_brizu_confere_o_segredo;
END $$;

-- ── o pedido do invasor que já estava em andamento quando o e-mail novo entrou ────────────
-- o primeiro e-mail e o resgate, cada um sozinho; como contraprova, sem a espera de 30 segundos
CREATE FUNCTION pg_temp.conclui(_caso text, _rotulo text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  v_conta uuid; v_seg text; v_r jsonb; v_link text := md5(_rotulo) || md5('l' || _rotulo); v_novo text := 'novo3572' || _rotulo || '@teste.invalid';
BEGIN
  IF _caso = 'primeiro e-mail' THEN
    v_conta := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (v_conta, 'wa_c3572' || _rotulo || '@dz23.local', now(), 'dela');
    INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate) VALUES (v_conta, 'email', 'h', now(), now() + interval '5 minutes');
    v_seg := public.brizu_liberar_primeiro_email(v_conta, v_novo);
    PERFORM pg_temp.quer(_rotulo || ': conclui', pg_temp.email(v_conta, v_novo, v_seg), 'passou');
  ELSE
    v_conta := pg_temp.conta('tomada3572' || _rotulo || '@teste.invalid');
    INSERT INTO private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, estado, user_id, libera_em, link_hash, link_expira)
    VALUES (gen_random_uuid(), 'x', 'Prova', v_novo, '11987654321', 'liberado', v_conta, now() - interval '1 minute', v_link, now() + interval '1 hour');
    v_r := public.brizu_abrir_conclusao_do_resgate(v_link);
    PERFORM pg_temp.quer(_rotulo || ': conclui', pg_temp.email(v_conta, v_novo, v_r ->> 'segredo'), 'passou');
    PERFORM pg_temp.quer(_rotulo || ': fecha', public.brizu_fechar_resgate((v_r ->> 'id')::uuid)::text, 'true');
  END IF;
  RETURN v_conta;
END $f$;
DO $$
DECLARE
  v_conta uuid; v_caso text; v_n int := 0; v_def text := pg_get_functiondef('private.brizu_acabou_de_concluir(uuid)'::regprocedure);
BEGIN
  FOREACH v_caso IN ARRAY ARRAY['primeiro e-mail', 'resgate'] LOOP
    v_n := v_n + 1;
    v_conta := pg_temp.conclui(v_caso, 'com' || v_n);
    IF pg_temp.invasor(v_conta) ~ 'passou' THEN RAISE EXCEPTION '%, ATAQUE: passou o pedido que já estava em andamento', v_caso; END IF;
    PERFORM pg_temp.quer(v_caso || ': a tela manda esperar', pg_temp.libera(v_conta, pg_temp.entra(v_conta), 'senha'), 'aguarde');
    UPDATE private.brizu_liberacoes SET usada_em = usada_em - interval '31 seconds' WHERE user_id = v_conta;
    PERFORM pg_temp.quer(v_caso || ': depois, troca a senha como sempre', pg_temp.senha(v_conta, 'outra-dela'), 'passou');

    EXECUTE replace(v_def, 'SELECT EXISTS (', 'SELECT false AND EXISTS (');
    v_conta := pg_temp.conclui(v_caso, 'sem' || v_n);
    PERFORM pg_temp.quer(v_caso || ', contraprova: sem a espera, a senha dele entra', pg_temp.senha(v_conta, 'do-invasor'), 'passou');
    EXECUTE v_def;
  END LOOP;
END $$;

-- ── o que continua como era ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_id uuid := pg_temp.conta('fica3572@teste.invalid', 'aplicativo'); v_novo uuid; v_f uuid := gen_random_uuid(); v_antes text;
BEGIN
  PERFORM pg_temp.quer('entrar regrava a linha', pg_temp.auth(format('UPDATE auth.users SET last_sign_in_at = now(), encrypted_password = encrypted_password, email = email, phone = phone WHERE id = %L', v_id)), 'passou');
  v_antes := pg_temp.retrato(v_id);
  PERFORM pg_temp.quer('pedir links', pg_temp.auth(format('UPDATE auth.users SET confirmation_token = ''a'', confirmation_sent_at = now(),
    recovery_token = ''b'', recovery_sent_at = now() WHERE id = %L', v_id)), 'passou');
  PERFORM pg_temp.quer('ATAQUE: pedir link não limpa nada', pg_temp.retrato(v_id), v_antes);

  -- primeiro aplicativo de uma conta sem fator, com um cadastro abandonado que o Auth apaga na mesma transação
  v_novo := pg_temp.conta('primeira3572@teste.invalid', 'nenhum');
  PERFORM pg_temp.quer('abandonado', pg_temp.cadastra(v_novo, gen_random_uuid(), 'abandonado'), 'passou');
  PERFORM pg_temp.quer('primeiro aplicativo', pg_temp.cadastra(v_novo, v_f, 'certo'), 'passou');
  PERFORM pg_temp.quer('confere, e o abandonado sai junto', pg_temp.auth(format('UPDATE auth.mfa_factors SET status = ''verified'' WHERE id = %L', v_f),
    format('DELETE FROM auth.mfa_factors WHERE user_id = %L AND status = ''unverified''', v_novo)), 'passou');

  -- o dono do e-mail desarma a conta que outra pessoa abriu, dentro do Auth. A marca vale só para aquela conta
  GRANT EXECUTE ON FUNCTION private.brizu_cadastro_desarmar_conta(uuid) TO supabase_auth_admin;
  GRANT USAGE ON SCHEMA private TO supabase_auth_admin;
  PERFORM pg_temp.quer('ATAQUE: o desarme de uma conta não abre outra', pg_temp.auth(format('SELECT private.brizu_cadastro_desarmar_conta(%L)', v_novo),
    format('UPDATE auth.users SET encrypted_password = ''x'' WHERE id = %L', v_id)), 'falta_segundo_fator');
  PERFORM pg_temp.quer('desarme do cadastro', pg_temp.auth(format('SELECT private.brizu_cadastro_desarmar_conta(%L)', v_novo)), 'passou');
  IF EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_novo) THEN RAISE EXCEPTION 'o desarme deixou o fator'; END IF;
  PERFORM set_config('brizu.desarme', '', true);

  -- excluir a conta leva login e fator, sem liberação
  INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (gen_random_uuid(), v_id, 'google', 'g-fim', '{}');
  PERFORM pg_temp.quer('excluir a conta', pg_temp.auth(format('DELETE FROM auth.users WHERE id = %L', v_id)), 'passou');
  IF EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_id) THEN RAISE EXCEPTION 'o login ficou depois da exclusão'; END IF;
END $$;

-- desligar o código por e-mail sem o aplicativo no lugar: a sessão que pede precisa ter passado pelo fator há pouco
DO $$
DECLARE
  v_id uuid := pg_temp.conta('desliga3572@teste.invalid', 'nenhum'); v_s uuid; v_nome text; v_r text;
BEGIN
  FOREACH v_nome IN ARRAY ARRAY['só senha', 'só senha, com outra sessão conferida', 'login de agora, conferência de 20 minutos', 'suporte',
                                'troca pelo aplicativo', 'conferida'] LOOP
    DELETE FROM auth.sessions WHERE user_id = v_id;
    INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v_id) ON CONFLICT DO NOTHING;
    v_s := pg_temp.entra(v_id, CASE WHEN v_nome LIKE 'só senha%' THEN NULL WHEN v_nome = 'suporte' THEN 'suporte' ELSE 'codigo_email' END,
                         CASE WHEN v_nome LIKE '%20 minutos' OR v_nome = 'troca pelo aplicativo' THEN '20 minutes' ELSE '1 minute' END::interval);
    IF v_nome LIKE '%outra sessão conferida' THEN PERFORM pg_temp.entra(v_id, 'codigo_email'); END IF;
    IF v_nome = 'troca pelo aplicativo' THEN
      INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
      VALUES (gen_random_uuid(), v_id, 'dela', 'totp', 'verified', 's', now(), now());
    END IF;
    BEGIN
      v_r := public.brizu_desligar_codigo_por_email(v_id, v_s)::text;
    EXCEPTION WHEN insufficient_privilege THEN v_r := SQLERRM;
    END;
    PERFORM pg_temp.quer('desligar o e-mail, ' || v_nome, v_r, CASE WHEN v_nome LIKE 'só senha%' THEN 'false'
      WHEN v_nome IN ('troca pelo aplicativo', 'conferida') THEN 'true' ELSE 'falta_segundo_fator' END);
    IF (v_r = 'true') = EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email WHERE user_id = v_id) THEN
      RAISE EXCEPTION 'desligar o e-mail, %: a resposta não bate com o que ficou', v_nome;
    END IF;
    DELETE FROM auth.mfa_factors WHERE user_id = v_id;
  END LOOP;
END $$;

-- a trava dos gatilhos não vale para a API. O que ela alcança nas três tabelas do Auth, direto ou por função no meio, é esta lista
DO $$
DECLARE v_nomes text[]; v_mais text[]; v_api text;
BEGIN
  CREATE TEMP TABLE funcoes ON COMMIT DROP AS
    SELECT p.oid, p.proname::text AS nome, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS corpo, p.prorettype = 'trigger'::regtype AS gatilho,
           has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS da_api
      FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind IN ('f', 'p');
  SELECT array_agg(f.nome) INTO v_nomes FROM funcoes f
   WHERE f.corpo ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?|merge\s+into)\s+(only\s+)?"?auth"?\s*\.\s*"?(users|identities|mfa_factors)\M';
  LOOP
    -- gatilho não se chama: ele roda pela tabela
    SELECT array_agg(DISTINCT f.nome) INTO v_mais FROM funcoes f
     WHERE f.nome <> ALL (v_nomes)
       AND f.corpo ~ ('\m(' || (SELECT string_agg(n, '|') FROM unnest(v_nomes) n WHERE NOT EXISTS (SELECT 1 FROM funcoes g WHERE g.nome = n AND g.gatilho)) || ')\s*\(');
    EXIT WHEN v_mais IS NULL;
    v_nomes := v_nomes || v_mais;
  END LOOP;
  SELECT string_agg(f.nome, ', ' ORDER BY f.nome) INTO v_api FROM funcoes f WHERE f.da_api AND NOT f.gatilho AND f.nome = ANY (v_nomes);
  PERFORM pg_temp.quer('funções da API que chegam a gravar no Auth', v_api,
    'brizu_liberar_credencial, brizu_responder_aparelho, brizu_responder_pedido_do_numero');
END $$;

-- "não fui eu" tira fator sem liberação: em conta com segundo fator, nem o aparelho provado de sessão tomada chega lá
CREATE FUNCTION pg_temp.nao_fui_eu(_conta uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_s uuid := pg_temp.entra(_conta, CASE WHEN public.brizu_segundo_fator_da_conta(_conta) = 'nenhum' THEN NULL ELSE 'totp' END, '20 minutes');
  v_ap text := encode(extensions.gen_random_bytes(32), 'hex'); v_outro uuid; v_r text; v_pedido timestamptz;
BEGIN
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (_conta, private.brizu_hash_do_aparelho(v_ap), now() - interval '1 year', now());
  INSERT INTO private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) VALUES (v_s, _conta, private.brizu_hash_do_aparelho(v_ap));
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia) VALUES (_conta, 'outro' || _conta, now() - interval '1 year') RETURNING id INTO v_outro;
  PERFORM public.brizu_liberar_pelo_numero(_conta, v_ap, 'email');
  SELECT p.pedido_em INTO v_pedido FROM private.brizu_pedidos_do_numero p WHERE p.user_id = _conta;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _conta, 'session_id', v_s, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  v_r := public.brizu_responder_pedido_do_numero(v_ap, v_pedido, false) || ', ' || public.brizu_responder_aparelho(v_outro, false);
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v_r;
END $f$;
DO $$
DECLARE v_id uuid := pg_temp.conta('naofuieu3572@teste.invalid', 'aplicativo'); v_wa uuid := gen_random_uuid(); v_antes text := pg_temp.retrato(v_id);
BEGIN
  INSERT INTO private.brizu_contas_por_aparelho (user_id, livre_desde) VALUES (v_id, now() - interval '1 year');
  PERFORM pg_temp.quer('ATAQUE: "não fui eu" em conta com segundo fator', pg_temp.nao_fui_eu(v_id), 'terminou, terminou');
  PERFORM pg_temp.quer('o fator e as credenciais ficam', pg_temp.retrato(v_id), v_antes);
  -- contraprova: na conta só de WhatsApp, a mesma chamada age
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_wa, 'wa_n3572@dz23.local', now());
  PERFORM pg_temp.quer('só de WhatsApp', pg_temp.nao_fui_eu(v_wa), 'terminou, numero_solto');
END $$;

-- a tabela das liberações e quem as cria: fechadas
DO $$
DECLARE v_papel text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin'] LOOP
    IF has_table_privilege(v_papel, 'private.brizu_liberacoes', 'SELECT, INSERT, UPDATE, DELETE')
       OR has_function_privilege(v_papel, 'private.brizu_nova_liberacao(uuid,uuid,text,text,interval,boolean)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'private.brizu_usar_liberacao(uuid,text,text)', 'EXECUTE')
       OR (v_papel <> 'service_role' AND has_function_privilege(v_papel, 'public.brizu_liberar_primeiro_email(uuid,text)', 'EXECUTE'))
       OR (v_papel <> 'supabase_auth_admin' AND has_function_privilege(v_papel, 'private.brizu_cadastro_desarmar_conta(uuid)', 'EXECUTE')) THEN
      RAISE EXCEPTION 'ATAQUE: % alcança as liberações', v_papel;
    END IF;
  END LOOP;
END $$;

-- quem dispensa a conferência é a API (authenticator): ninguém pode chegar a essas tabelas por ela
DO $$
DECLARE
  v_papel text; v_tabela text; v_sobra text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['authenticator', 'anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_tabela IN ARRAY ARRAY['auth.users', 'auth.identities', 'auth.mfa_factors'] LOOP
      IF has_table_privilege(v_papel, v_tabela, 'INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege(v_papel, v_tabela, 'INSERT, UPDATE') THEN
        RAISE EXCEPTION 'ATAQUE: % grava em %', v_papel, v_tabela;
      END IF;
    END LOOP;
  END LOOP;

  -- as funções que gravam nelas, e as que chamam essas: nenhuma aberta a quem está logado, nem ao visitante
  WITH RECURSIVE f AS (
    SELECT p.oid, p.proname, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS src
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'private')
  ), alcanca AS (
    SELECT f.oid, f.proname FROM f WHERE f.src ~* '(update|delete\s+from|insert\s+into)\s+(only\s+)?auth\.(users|identities|mfa_factors)\M'
    UNION
    SELECT f.oid, f.proname FROM f JOIN alcanca a ON f.src ~ ('\m' || a.proname || '\s*\(') AND f.oid <> a.oid
  )
  SELECT string_agg(a.oid::regprocedure::text, ', ' ORDER BY 1) INTO v_sobra
    FROM alcanca a JOIN pg_proc p ON p.oid = a.oid
   WHERE p.prorettype <> 'trigger'::regtype
     -- "Não fui eu", só do aparelho já provado: tira o número da conta e derruba as outras sessões. Não põe credencial nenhuma
     AND a.oid <> ALL (ARRAY['public.brizu_responder_pedido_do_numero(text,timestamptz,boolean)', 'public.brizu_responder_aparelho(uuid,boolean)',
                                -- só tira fator por conferir da própria conta, depois do segundo fator (20261124003572)
                                'public.brizu_liberar_credencial(text,text)']::regprocedure[])
     AND (has_function_privilege('anon', a.oid, 'EXECUTE') OR has_function_privilege('authenticated', a.oid, 'EXECUTE'));
  IF v_sobra IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: abertas pela API: %', v_sobra; END IF;
END $$;

ROLLBACK;
