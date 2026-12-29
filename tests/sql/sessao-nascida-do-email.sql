-- Quem tem só a senha não tranca a dona fora (20261124003577).
--
-- Prova:
--   * só a sessão criada na transação em que o Auth aceita o link do e-mail ganha a marca. Senha, link do servidor (WhatsApp, chave de
--     acesso e suporte), Google, troca de senha, renovação e PKCE não ganham, e o link pedido e não aberto não sobra para outra entrada;
--   * o ATAQUE: o invasor enche a conta comum nas cinco portas, e a sessão do e-mail e a do Google continuam abertas;
--   * CONTRAPROVA: sem a origem, a mesma sessão do e-mail é recusada;
--   * uma sessão só não enche a conta; cada origem tem teto; o código de 6 números, no máximo 100 por dia;
--   * o Wi-Fi do salão cheio de sessões comuns não barra a dona, e IP desconhecido não junta todo mundo numa conta só;
--   * o link aceito em conta com segundo fator tira as outras sessões, e até a senha nova (ou a saída, ou 30 minutos) só outro link abre a
--     conta. O código conferido pelo servidor passa e não tira ninguém. O ATAQUE do "sair de todos" que já estava em andamento não leva a dona;
--   * a marca morre com a sessão; o registro do link vence em 1 dia; ninguém de fora lê, grava ou conta.
-- No Auth de verdade: scripts/db/prova-saida-da-dona-no-auth.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
-- uma transação do Auth: aqui é tudo uma só, então o aviso do link, que valeria até o fim da dele, é apagado depois
CREATE FUNCTION pg_temp.auth(VARIADIC _sql text[]) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SET SESSION AUTHORIZATION supabase_auth_admin;
  FOREACH v IN ARRAY _sql LOOP EXECUTE v; END LOOP;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('brizu.link_do_email', '', true);
END $f$;
CREATE FUNCTION pg_temp.conta(_email text) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (gen_random_uuid(), _email, now(), 'dela') RETURNING id; $f$;
CREATE FUNCTION pg_temp.sql_sessao(_s uuid, _conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT format('INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (%L, %L, now(), now(), ''aal1'')', _s, _conta); $f$;
CREATE FUNCTION pg_temp.sql_amr(_s uuid, _meio text) RETURNS text LANGUAGE sql AS $f$
  SELECT format('INSERT INTO auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) VALUES (gen_random_uuid(), %L, now(), now(), %L)', _s, _meio); $f$;
CREATE FUNCTION pg_temp.sql_envia(_conta uuid, _token text) RETURNS text LANGUAGE sql AS $f$
  SELECT format('UPDATE auth.users SET recovery_token = %L, recovery_sent_at = now() WHERE id = %L', _token, _conta); $f$;
CREATE FUNCTION pg_temp.sql_aceita(_conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT format('UPDATE auth.users SET recovery_token = '''' WHERE id = %L', _conta); $f$;
CREATE FUNCTION pg_temp.entra(_conta uuid, _como text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); v_token text := md5(v::text) || md5('x' || v::text);
BEGIN
  CASE _como
    WHEN 'senha' THEN PERFORM pg_temp.auth(pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'password'));
    WHEN 'email' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, v_token));
      PERFORM pg_temp.auth(pg_temp.sql_aceita(_conta), pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'otp'));
    WHEN 'servidor' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, v_token));
      PERFORM public.brizu_registrar_link_do_servidor(v_token);
      PERFORM pg_temp.auth(pg_temp.sql_aceita(_conta), pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'otp'));
    WHEN 'codigo' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, (SELECT encode(sha224(convert_to(email || '482913', 'UTF8')), 'hex') FROM auth.users WHERE id = _conta)));
      IF NOT public.brizu_registrar_codigo_do_servidor(_conta, '482913') THEN RAISE EXCEPTION 'o código certo não foi reconhecido'; END IF;
      PERFORM pg_temp.auth(pg_temp.sql_aceita(_conta), pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'otp'));
    -- a conferência falhou depois do registro, e a pessoa abre o link do mesmo e-mail
    WHEN 'link depois do código' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, (SELECT encode(sha224(convert_to(email || '482913', 'UTF8')), 'hex') FROM auth.users WHERE id = _conta)));
      IF NOT public.brizu_registrar_codigo_do_servidor(_conta, '482913') THEN RAISE EXCEPTION 'o código certo não foi reconhecido'; END IF;
      UPDATE private.brizu_links_do_servidor SET criado_em = now() - interval '61 seconds' WHERE so_conferencia;
      PERFORM pg_temp.auth(pg_temp.sql_aceita(_conta), pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'otp'));
    WHEN 'google' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, v_token));
      -- a entrada por fora limpa todos os links pendentes, com a data do envio
      PERFORM pg_temp.auth(format('UPDATE auth.users SET recovery_token = '''', recovery_sent_at = NULL WHERE id = %L', _conta),
                           pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'oauth'));
    WHEN 'pkce' THEN
      PERFORM pg_temp.auth(pg_temp.sql_envia(_conta, v_token));
      PERFORM pg_temp.auth(pg_temp.sql_aceita(_conta));
      PERFORM pg_temp.auth(pg_temp.sql_sessao(v, _conta), pg_temp.sql_amr(v, 'recovery'));
  END CASE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.tenta(_conta uuid, _s uuid, _acao text, _vezes integer, _ip text DEFAULT '10.0.0.') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  FOR i IN 1.._vezes LOOP v := public.brizu_tentativa_do_fator(_conta, _s, _acao, _ip || i); END LOOP;
  RETURN v;
END $f$;

-- ── de onde a sessão nasceu ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_id uuid := pg_temp.conta('dona3577@teste.invalid'); v_outra uuid := pg_temp.conta('outra3577@teste.invalid'); v_s uuid; v_x uuid := gen_random_uuid(); r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('senha', 'comum'), ('servidor', 'comum'), ('codigo', 'comum'), ('google', 'externo'), ('pkce', 'comum'), ('email', 'email'), ('senha', 'comum')) t(como, espera) LOOP
    v_s := pg_temp.entra(v_id, r.como);
    PERFORM pg_temp.quer('entrada por ' || r.como, private.brizu_origem_da_sessao(v_id, v_s), r.espera);
  END LOOP;

  -- o link pedido e não aberto
  PERFORM pg_temp.auth(pg_temp.sql_envia(v_id, repeat('b', 64)));
  v_s := pg_temp.entra(v_id, 'senha');
  PERFORM pg_temp.quer('ATAQUE: senha, com o link da dona pendente', private.brizu_origem_da_sessao(v_id, v_s), 'comum');
  -- a troca de senha limpa o link e a data do envio
  PERFORM pg_temp.auth(format('UPDATE auth.users SET encrypted_password = ''nova'', recovery_token = '''', recovery_sent_at = NULL WHERE id = %L', v_id), pg_temp.sql_sessao(v_x, v_id));
  PERFORM pg_temp.quer('ATAQUE: sessão na transação que troca a senha', private.brizu_origem_da_sessao(v_id, v_x), 'comum');
  -- o link de uma conta não marca a sessão de outra
  v_x := gen_random_uuid();
  PERFORM pg_temp.auth(pg_temp.sql_envia(v_id, repeat('c', 64)));
  PERFORM pg_temp.auth(pg_temp.sql_aceita(v_id), pg_temp.sql_sessao(v_x, v_outra));
  PERFORM pg_temp.quer('ATAQUE: o link de uma conta e a sessão de outra', private.brizu_origem_da_sessao(v_outra, v_x), 'comum');
  -- só o Auth: rotina do banco que limpe a coluna não dá a marca
  v_x := gen_random_uuid();
  PERFORM pg_temp.auth(pg_temp.sql_envia(v_id, repeat('d', 64)));
  UPDATE auth.users SET recovery_token = '' WHERE id = v_id;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_x, v_id, now(), now(), 'aal1');
  PERFORM pg_temp.quer('fora do Auth', private.brizu_origem_da_sessao(v_id, v_x), 'comum');

  -- um link, uma sessão; e a marca morre com ela
  v_s := pg_temp.entra(v_id, 'email');
  PERFORM pg_temp.auth(format('UPDATE auth.sessions SET refreshed_at = now(), updated_at = now() WHERE id = %L', v_s));
  PERFORM pg_temp.quer('renovada, continua', private.brizu_origem_da_sessao(v_id, v_s), 'email');
  PERFORM pg_temp.quer('a sessão do e-mail, perguntada por outra conta', private.brizu_origem_da_sessao(v_outra, v_s), 'comum');
  PERFORM pg_temp.auth(format('DELETE FROM auth.sessions WHERE id = %L', v_s));
  IF EXISTS (SELECT 1 FROM private.brizu_sessoes_do_email WHERE session_id = v_s) THEN RAISE EXCEPTION 'a marca ficou sem a sessão'; END IF;
  PERFORM pg_temp.quer('sessão que não existe', private.brizu_origem_da_sessao(v_id, v_s), 'comum');
END $$;

-- ── o invasor enche a conta comum ────────────────────────────────────────────────────────
DO $$
DECLARE
  v_id uuid := pg_temp.conta('cheia3577@teste.invalid'); v_wa uuid := pg_temp.conta('wa_3577@dz23.local');
  v_dele uuid; v_email uuid; v_google uuid; v_def text; v_acao text;
BEGIN
  FOREACH v_acao IN ARRAY ARRAY['pedir', 'conferir', 'recuperar', 'saida', 'saida-conferir'] LOOP
    FOR i IN 1..5 LOOP PERFORM pg_temp.tenta(v_id, pg_temp.entra(v_id, 'senha'), v_acao, 10, '10.' || i || '.0.'); END LOOP;
    PERFORM pg_temp.quer('a sessão nova com senha: ' || v_acao, pg_temp.tenta(v_id, pg_temp.entra(v_id, 'senha'), v_acao, 1), 'use_o_email');
    PERFORM pg_temp.quer('a do link do servidor também é comum: ' || v_acao, pg_temp.tenta(v_id, pg_temp.entra(v_id, 'servidor'), v_acao, 1), 'use_o_email');
  END LOOP;
  v_email := pg_temp.entra(v_id, 'email'); v_google := pg_temp.entra(v_id, 'google');
  FOREACH v_acao IN ARRAY ARRAY['pedir', 'conferir', 'recuperar', 'saida', 'saida-conferir'] LOOP
    PERFORM pg_temp.quer('ATAQUE: a dona, pelo e-mail: ' || v_acao, pg_temp.tenta(v_id, v_email, v_acao, 1), 'pode');
    PERFORM pg_temp.quer('ATAQUE: a dona, pelo Google: ' || v_acao, pg_temp.tenta(v_id, v_google, v_acao, 1), 'pode');
  END LOOP;

  v_def := pg_get_functiondef('private.brizu_origem_da_sessao(uuid,uuid)'::regprocedure);
  CREATE OR REPLACE FUNCTION private.brizu_origem_da_sessao(_usuario uuid, _sessao uuid) RETURNS text LANGUAGE sql STABLE AS 'SELECT ''comum''::text';
  PERFORM pg_temp.quer('CONTRAPROVA: sem a origem, ela fica trancada', pg_temp.tenta(v_id, v_email, 'pedir', 1), 'use_o_email');
  EXECUTE v_def;

  -- conta sem e-mail verdadeiro não é mandada para um e-mail que não existe
  FOR i IN 1..3 LOOP v_dele := pg_temp.entra(v_wa, 'senha'); PERFORM pg_temp.tenta(v_wa, v_dele, 'pedir', 5); END LOOP;
  PERFORM pg_temp.quer('sem e-mail', pg_temp.tenta(v_wa, pg_temp.entra(v_wa, 'senha'), 'pedir', 1), 'aguarde');
END $$;

-- ── os tetos ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_id uuid := pg_temp.conta('teto3577@teste.invalid'); v_s uuid; v_como text; v_pode integer; v_n integer;
BEGIN
  -- uma sessão só não enche a conta: outra ainda passa
  v_s := pg_temp.entra(v_id, 'senha');
  PERFORM pg_temp.quer('a 5ª', pg_temp.tenta(v_id, v_s, 'pedir', 5), 'pode');
  PERFORM pg_temp.quer('200 pedidos da mesma sessão', pg_temp.tenta(v_id, v_s, 'pedir', 200), 'use_o_email');
  PERFORM pg_temp.quer('outra sessão da conta', pg_temp.tenta(v_id, pg_temp.entra(v_id, 'senha'), 'pedir', 1), 'pode');
  -- o mesmo IP em muitas contas
  FOR i IN 1..30 LOOP
    v_s := pg_temp.conta('ip' || i || '-3577@teste.invalid');
    PERFORM public.brizu_tentativa_do_fator(v_s, gen_random_uuid(), 'pedir', '10.77.0.1');
  END LOOP;
  v_s := pg_temp.conta('ip31-3577@teste.invalid');
  PERFORM pg_temp.quer('o 31º pedido comum do mesmo IP', public.brizu_tentativa_do_fator(v_s, gen_random_uuid(), 'pedir', '10.77.0.1'), 'aguarde');
  PERFORM pg_temp.quer('ATAQUE: a dona pelo e-mail, no mesmo Wi-Fi', public.brizu_tentativa_do_fator(v_s, pg_temp.entra(v_s, 'email'), 'pedir', '10.77.0.1'), 'pode');
  FOR i IN 1..40 LOOP
    v_s := pg_temp.conta('semip' || i || '-3577@teste.invalid');
    PERFORM pg_temp.quer('sem IP conhecido, conta ' || i,
      public.brizu_tentativa_do_fator(v_s, gen_random_uuid(), 'pedir', (ARRAY['unknown', '', NULL])[1 + i % 3]), 'pode');
  END LOOP;

  FOREACH v_como IN ARRAY ARRAY['senha', 'email', 'google'] LOOP
    v_pode := 0;
    -- um dia: a cada volta passam os 15 minutos, e só o contador do dia fica
    FOR volta IN 1..8 LOOP
      FOR i IN 1..6 LOOP
        v_s := pg_temp.entra(v_id, v_como);
        SELECT count(*) FILTER (WHERE public.brizu_tentativa_do_fator(v_id, v_s, 'conferir', '10.' || volta || '.' || i || '.' || j) = 'pode') INTO v_n FROM generate_series(1, 10) j;
        v_pode := v_pode + v_n;
      END LOOP;
      UPDATE public.rate_limit_buckets SET expira_em = now() - interval '1 second', window_start = now() - interval '1 hour'
       WHERE key LIKE 'segundo-fator:conferir:%' AND key NOT LIKE '%conta-dia%';
    END LOOP;
    PERFORM pg_temp.quer('ATAQUE: palpites num dia, por ' || v_como, v_pode::text, '100');
  END LOOP;
END $$;

-- ── a conta em recuperação ───────────────────────────────────────────────────────────────
CREATE FUNCTION pg_temp.com_fator(_email text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.conta(_email);
BEGIN
  INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.tenta_entrar(_conta uuid, _como text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.entra(_conta, _como);
  RETURN 'entrou';
EXCEPTION WHEN raise_exception THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.passaram(_quanto interval) RETURNS void LANGUAGE sql AS $f$
  UPDATE private.brizu_sessoes_do_email SET recupera_desde = now() - _quanto WHERE recupera_desde IS NOT NULL; $f$;
CREATE FUNCTION pg_temp.sessoes(_conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(id::text, ',') FROM auth.sessions WHERE user_id = _conta; $f$;
DO $$
DECLARE
  v_id uuid := pg_temp.com_fator('janela3577@teste.invalid'); v_sem uuid := pg_temp.conta('semfator3577@teste.invalid');
  v_outra uuid := pg_temp.com_fator('vizinha3577@teste.invalid'); v_s uuid; v_dela uuid; v_como text;
  v_recusa constant text := 'recuperacao_em_andamento';
BEGIN
  FOR i IN 1..3 LOOP PERFORM pg_temp.entra(v_id, 'senha'); PERFORM pg_temp.entra(v_sem, 'senha'); END LOOP;
  v_s := pg_temp.entra(v_outra, 'senha');
  v_dela := pg_temp.entra(v_id, 'email');
  PERFORM pg_temp.quer('ATAQUE: as sessões que ele tinha saem', pg_temp.sessoes(v_id), v_dela::text);
  PERFORM pg_temp.quer('a conta vizinha não muda', pg_temp.sessoes(v_outra), v_s::text);
  PERFORM pg_temp.quer('quem recupera', public.brizu_sessao_em_recuperacao(v_id)::text, v_dela::text);
  FOREACH v_como IN ARRAY ARRAY['senha', 'servidor', 'google', 'pkce'] LOOP
    PERFORM pg_temp.quer('ATAQUE: entrar por ' || v_como || ' no meio', pg_temp.tenta_entrar(v_id, v_como), v_recusa);
    PERFORM pg_temp.quer('na conta vizinha, por ' || v_como, pg_temp.tenta_entrar(v_outra, v_como), 'entrou');
  END LOOP;

  -- o código que ela digita, conferido pelo servidor
  PERFORM pg_temp.entra(v_id, 'codigo');
  PERFORM pg_temp.quer('o código não tira a sessão dela', private.brizu_origem_da_sessao(v_id, v_dela), 'email');
  PERFORM pg_temp.quer('nem toma o lugar dela', public.brizu_sessao_em_recuperacao(v_id)::text, v_dela::text);
  PERFORM pg_temp.quer('código errado não é registrado', public.brizu_registrar_codigo_do_servidor(v_id, '000000')::text, 'false');

  v_s := v_dela; v_dela := pg_temp.entra(v_id, 'link depois do código');
  PERFORM pg_temp.quer('se a conferência falhou, o link do mesmo e-mail ainda recupera', public.brizu_sessao_em_recuperacao(v_id)::text, v_dela::text);

  -- o "sair de todos" que o Auth já tinha aceitado termina agora
  PERFORM pg_temp.auth(format('DELETE FROM auth.sessions WHERE user_id = %L', v_id));
  PERFORM pg_temp.quer('ATAQUE: a saída global em andamento', pg_temp.sessoes(v_id), v_dela::text);

  -- tirar o fator não abre a porta
  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = v_id;
  PERFORM pg_temp.quer('ATAQUE: a senha antiga, com o fator já tirado', pg_temp.tenta_entrar(v_id, 'senha'), v_recusa);
  INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v_id);

  -- outro link toma o lugar, mesmo nos primeiros segundos
  v_s := v_dela; v_dela := pg_temp.entra(v_id, 'email');
  PERFORM pg_temp.quer('o link mais novo fica', pg_temp.sessoes(v_id), v_dela::text);

  ALTER TABLE auth.sessions DISABLE TRIGGER aa_brizu_recusar_entrada_na_recuperacao;
  PERFORM pg_temp.quer('CONTRAPROVA: sem o gatilho, ele entra', pg_temp.tenta_entrar(v_id, 'senha'), 'entrou');
  ALTER TABLE auth.sessions ENABLE TRIGGER aa_brizu_recusar_entrada_na_recuperacao;

  -- os três fins
  PERFORM pg_temp.passaram('29 minutes');
  PERFORM pg_temp.quer('aos 29 minutos', pg_temp.tenta_entrar(v_id, 'senha'), v_recusa);
  PERFORM pg_temp.passaram('30 minutes');
  PERFORM pg_temp.quer('quem desistiu entra aos 30', pg_temp.tenta_entrar(v_id, 'senha'), 'entrou');
  v_dela := pg_temp.entra(v_id, 'email');
  PERFORM pg_temp.auth(format('UPDATE auth.users SET last_sign_in_at = now(), raw_user_meta_data = ''{"a":1}'' WHERE id = %L', v_id));
  PERFORM pg_temp.quer('outra mudança na conta não acaba com a recuperação', pg_temp.tenta_entrar(v_id, 'senha'), v_recusa);
  -- o que o Auth faz numa entrada com senha quando a criptografia do banco dele está ligada: regrava só o resumo. As travas da 003572
  -- saem para o pedido chegar ao gatilho
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE auth.users DISABLE TRIGGER ab_brizu_exige_liberacao;
  ALTER TABLE auth.users DISABLE TRIGGER zz_brizu_confere_o_segredo;
  PERFORM pg_temp.auth(format('UPDATE auth.users SET encrypted_password = ''o mesmo, regravado'' WHERE id = %L', v_id));
  PERFORM pg_temp.quer('ATAQUE: a entrada dele regravou o resumo da senha', pg_temp.tenta_entrar(v_id, 'senha'), v_recusa);
  -- e o que ele faz em toda troca de senha
  PERFORM pg_temp.auth(format('UPDATE auth.users SET encrypted_password = ''nova'', recovery_token = '''', recovery_sent_at = NULL WHERE id = %L', v_id));
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE auth.users ENABLE TRIGGER ab_brizu_exige_liberacao;
  ALTER TABLE auth.users ENABLE TRIGGER zz_brizu_confere_o_segredo;
  PERFORM pg_temp.quer('com a senha nova, a entrada volta na hora', pg_temp.tenta_entrar(v_id, 'senha'), 'entrou');
  v_dela := pg_temp.entra(v_id, 'email');
  PERFORM pg_temp.passaram('31 seconds');
  PERFORM pg_temp.auth(format('DELETE FROM auth.sessions WHERE id = %L', v_dela));
  PERFORM pg_temp.quer('ela saiu: a entrada volta', pg_temp.tenta_entrar(v_id, 'senha'), 'entrou');

  -- a conta apagada no primeiro meio minuto não deixa a sessão para trás
  v_dela := pg_temp.entra(v_outra, 'email');
  PERFORM pg_temp.auth(format('DELETE FROM auth.users WHERE id = %L', v_outra));
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_dela) THEN RAISE EXCEPTION 'a sessão ficou sem a conta'; END IF;

  -- sem segundo fator, nada muda
  v_s := pg_temp.entra(v_sem, 'email');
  PERFORM pg_temp.quer('sem segundo fator, as outras ficam', (SELECT count(*)::text FROM auth.sessions WHERE user_id = v_sem), '4');
  PERFORM pg_temp.quer('e a senha entra', pg_temp.tenta_entrar(v_sem, 'senha'), 'entrou');
END $$;

-- ── o registro dos links e as portas ─────────────────────────────────────────────────────
DO $$
DECLARE v_papel text; v_f text; v_t text;
BEGIN
  PERFORM public.brizu_registrar_link_do_servidor(repeat('e', 64));
  IF EXISTS (SELECT 1 FROM private.brizu_links_do_servidor l WHERE l::text LIKE '%' || repeat('e', 64) || '%') THEN RAISE EXCEPTION 'o link ficou guardado por extenso'; END IF;
  UPDATE private.brizu_links_do_servidor SET criado_em = now() - interval '25 hours';
  PERFORM public.brizu_registrar_link_do_servidor(repeat('f', 64));
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.quer('a limpeza tira só o vencido', (SELECT count(*)::text FROM private.brizu_links_do_servidor), '1');
  BEGIN
    PERFORM public.brizu_registrar_link_do_servidor('');
    RAISE EXCEPTION 'aceitou link vazio';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_tentativa_do_fator(gen_random_uuid(), gen_random_uuid(), 'outra', NULL);
    RAISE EXCEPTION 'aceitou ação que não existe';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'supabase_auth_admin'] LOOP
    FOREACH v_t IN ARRAY ARRAY['private.brizu_sessoes_do_email', 'private.brizu_links_do_servidor'] LOOP
      IF has_table_privilege(v_papel, v_t, 'SELECT, INSERT, UPDATE, DELETE') THEN RAISE EXCEPTION 'ATAQUE: % alcança %', v_papel, v_t; END IF;
    END LOOP;
    FOREACH v_f IN ARRAY ARRAY['public.brizu_registrar_link_do_servidor(text)', 'public.brizu_registrar_codigo_do_servidor(uuid,text)',
      'public.brizu_sessao_em_recuperacao(uuid)', 'public.brizu_tentativa_do_fator(uuid,uuid,text,text)', 'private.brizu_origem_da_sessao(uuid,uuid)',
      'private.brizu_comecar_recuperacao(uuid,uuid)'] LOOP
      IF has_function_privilege(v_papel, v_f, 'EXECUTE') <> (v_papel = 'service_role' AND v_f LIKE 'public.%') THEN RAISE EXCEPTION 'porta errada: % em %', v_papel, v_f; END IF;
    END LOOP;
  END LOOP;
END $$;

ROLLBACK;
