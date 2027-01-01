-- Estado da defesa da 20261124003593: depois que a conta muda de mãos (saída do segundo fator em 7 dias; desarme da conta), a marca
-- private.brizu_conta_mudou_de_maos fecha a conta por 30 segundos para QUALQUER transação do Auth cujo xid seja diferente do que gravou a
-- marca, e some passada a janela, na limpeza e com a conta.
--
-- Esta prova é de UMA conexão e UMA transação (BEGIN ... ROLLBACK): todos os statements compartilham o mesmo xid. Por isso a transação que
-- conclui NÃO se barra (é o xid que gravou a marca), e para simular "outra transação" trocamos o xid gravado na marca por um valor distinto
-- ('1'::xid8). Isso exercita exatamente a condição de brizu_acabou_de_concluir (transacao IS DISTINCT FROM pg_current_xact_id()).
-- A corrida real entre duas conexões do primeiro e-mail e do resgate está em conclusao-do-email-concorrencia.sh; a dos dois casos daqui
-- (saída e desarme) foi conferida por leitura, não por execução de corrida (ver o commit).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

SET CONSTRAINTS ALL DEFERRED;

CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;

-- o que o Auth faz: a role supabase_auth_admin, com os gatilhos conferidos na hora (como numa transação do Auth)
CREATE FUNCTION pg_temp.pelo_auth(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  EXECUTE _sql;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  RESET SESSION AUTHORIZATION;
  RETURN 'passou';
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLERRM;
END $f$;

-- a tela, pela API, na sessão da pessoa
CREATE FUNCTION pg_temp.libera(_conta uuid, _sessao uuid, _tipo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _conta, 'session_id', _sessao, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT coalesce(r ->> 'segredo', r ->> 'situacao') INTO v FROM public.brizu_liberar_credencial(_tipo, NULL) r;
  RESET ROLE;
  RETURN v;
END $f$;

-- conta com aplicativo verificado, e-mail de verdade, senha, uma sessão; sem papel. Devolve [conta, sessao]
CREATE FUNCTION pg_temp.conta_com_fator(_email text) RETURNS uuid[] LANGUAGE plpgsql AS $f$
DECLARE u uuid := gen_random_uuid(); s uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (u, _email, now(), 'da-dona');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (s, u, now(), now(), 'aal2');
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
  VALUES (gen_random_uuid(), u, 'app', 'totp', 'verified', 's', now() - interval '40 days', now());
  SET LOCAL session_replication_role = origin;
  RETURN ARRAY[u, s];
END $f$;

-- o corpo da prova: um caso que já deixou a marca gravada (conta em brizu_prova.alvo, sessão em brizu_prova.sessao).
-- _sessao_viva: a saída preserva a sessão da pessoa; o desarme apaga todas, então ali não se confere a tela pela sessão
CREATE FUNCTION pg_temp.confere_a_janela(_nome text, _sessao_viva boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE u uuid := current_setting('brizu_prova.alvo')::uuid; s uuid := current_setting('brizu_prova.sessao')::uuid;
BEGIN
  PERFORM pg_temp.quer(_nome || ': a marca foi gravada', (SELECT (em IS NOT NULL)::text FROM private.brizu_conta_mudou_de_maos WHERE user_id = u), 'true');
  PERFORM pg_temp.quer(_nome || ': senha zerada', (SELECT (coalesce(encrypted_password, '') = '')::text FROM auth.users WHERE id = u), 'true');
  PERFORM pg_temp.quer(_nome || ': sem fator', public.brizu_segundo_fator_da_conta(u), 'nenhum');
  -- a própria transação que concluiu não se barra (xid igual ao gravado)
  PERFORM pg_temp.quer(_nome || ': a transação que concluiu não se barra', private.brizu_acabou_de_concluir(u)::text, 'false');
  -- outra transação (xid distinto): a conta está fechada
  UPDATE private.brizu_conta_mudou_de_maos SET transacao = '1'::xid8 WHERE user_id = u;
  PERFORM pg_temp.quer(_nome || ': fecha para outra transação', private.brizu_acabou_de_concluir(u)::text, 'true');
  -- o banco barra a troca sem o segredo, nos 30 s
  PERFORM pg_temp.quer(_nome || ': o banco barra a troca sem prova',
    pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''outra'' WHERE id = %L', u)), 'falta_segundo_fator');
  -- a dona, nos 30 s, é mandada aguardar (situação tratada, não erro cru)
  IF _sessao_viva THEN
    PERFORM pg_temp.quer(_nome || ': a dona vê aguarde', pg_temp.libera(u, s, 'senha'), 'aguarde');
  END IF;
  -- passada a janela: abre, o banco aceita a troca, e sem fator a tela diz que a troca é livre
  UPDATE private.brizu_conta_mudou_de_maos SET em = em - interval '31 seconds' WHERE user_id = u;
  PERFORM pg_temp.quer(_nome || ': passada a janela, abre', private.brizu_acabou_de_concluir(u)::text, 'false');
  PERFORM pg_temp.quer(_nome || ': passada a janela, o banco aceita a troca',
    pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''nova-da-dona'' WHERE id = %L', u)), 'passou');
  IF _sessao_viva THEN
    PERFORM pg_temp.quer(_nome || ': passada a janela, a tela deixa a dona trocar', pg_temp.libera(u, s, 'senha'), 'livre');
  END IF;
END $f$;

DO $prova$
DECLARE r uuid[]; u uuid; s uuid;
BEGIN
  -- ── 1) SAÍDA do segundo fator em 7 dias ─────────────────────────────────────────────────
  r := pg_temp.conta_com_fator('saida.s593@teste.invalid'); u := r[1]; s := r[2];
  PERFORM public.brizu_pedir_saida_do_segundo_fator(u, s);
  UPDATE private.brizu_saidas_do_segundo_fator SET libera_em = now() - interval '1 minute' WHERE user_id = u;
  IF NOT public.brizu_concluir_saida_do_segundo_fator(u, s) THEN RAISE EXCEPTION 'saída: não concluiu'; END IF;
  PERFORM set_config('brizu_prova.alvo', u::text, true); PERFORM set_config('brizu_prova.sessao', s::text, true);
  PERFORM pg_temp.confere_a_janela('saída', true);

  -- a marca some na limpeza de um dia
  UPDATE private.brizu_conta_mudou_de_maos SET em = now() - interval '2 days' WHERE user_id = u;
  PERFORM private.brizu_descartar_vencidos(1000);
  PERFORM pg_temp.quer('saída: a marca vence e some', (SELECT count(*) FROM private.brizu_conta_mudou_de_maos WHERE user_id = u)::text, '0');

  -- ── 2) DESARME da conta (o dono verdadeiro prova a posse) ───────────────────────────────
  r := pg_temp.conta_com_fator('desarme.s593@teste.invalid'); u := r[1]; s := r[2];
  PERFORM private.brizu_cadastro_desarmar_conta(u);
  -- o desarme marca brizu.desarme no escopo da transação (is_local); numa transação só, isso vazaria. A transação do invasor não a tem
  PERFORM set_config('brizu.desarme', '', true);
  PERFORM set_config('brizu_prova.alvo', u::text, true); PERFORM set_config('brizu_prova.sessao', s::text, true);
  PERFORM pg_temp.confere_a_janela('desarme', false);

  -- a marca cai com a conta: a chave estrangeira para auth.users é ON DELETE CASCADE ('c')
  PERFORM pg_temp.quer('desarme: cai com a conta (FK em cascata)',
    (SELECT c.confdeltype::text FROM pg_catalog.pg_constraint c
       JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'private' AND t.relname = 'brizu_conta_mudou_de_maos' AND c.contype = 'f'
        AND c.confrelid = 'auth.users'::regclass LIMIT 1), 'c');
END $prova$;

SELECT 'ok: a conta que mudou de mãos fica fechada por 30 s, abre depois, e some na limpeza e com a conta' AS resultado;

ROLLBACK;
