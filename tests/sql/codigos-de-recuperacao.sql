-- Códigos de recuperação (20261124003415).
--
-- Prova:
--   * o ATAQUE: código de uma conta não serve em outra, nem numa sessão que não existe, e não é gasto nessas tentativas;
--   * o código vale uma vez, confirma só a sessão que o usou, e gerar de novo invalida os anteriores;
--   * usar não desliga o segundo fator; desligar exige um código usado há até 15 minutos NESTA sessão e derruba as outras;
--   * a confirmação das ações sensíveis só vale para quem entrou há até 15 minutos, e o anônimo nem pergunta;
--   * conta sem segundo fator não gera; conta desarmada perde os códigos; só o servidor chama.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.entra(_u uuid, _aal text DEFAULT 'aal1') RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (gen_random_uuid(), _u, now(), now(), _aal::auth.aal_level) RETURNING id;
$f$;
CREATE FUNCTION pg_temp.vale(_u uuid, _sessao uuid) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _u, 'session_id', _sessao, 'role', 'authenticated')::text, true);
  v := public.brizu_sessao_viva();
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.codigos(_letra text) RETURNS text[] LANGUAGE sql AS $f$
  SELECT array_agg(encode(sha256(convert_to(_letra || n, 'UTF8')), 'hex') ORDER BY n) FROM generate_series(1, 10) n;
$f$;

DO $$
DECLARE
  v_ana uuid := gen_random_uuid(); v_bia uuid := gen_random_uuid();
  v_a constant text[] := pg_temp.codigos('a'); v_b constant text[] := pg_temp.codigos('b');
  v_s uuid; v_t uuid; v_cel uuid; v_ok boolean; v_n int; v_erro text;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES
    (v_ana, 'ana-' || v_ana || '@teste.invalid', now(), now()), (v_bia, 'bia-' || v_bia || '@teste.invalid', now(), now());

  v_ok := public.brizu_gravar_codigos_de_recuperacao(v_ana, v_a);
  IF v_ok THEN RAISE EXCEPTION 'gerou para conta sem segundo fator'; END IF;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) VALUES
    (gen_random_uuid(), v_ana, 'a', 'totp', 'verified', now(), now(), 'x'), (gen_random_uuid(), v_bia, 'b', 'totp', 'verified', now(), now(), 'x');
  v_ok := public.brizu_gravar_codigos_de_recuperacao(v_ana, v_a);
  IF NOT v_ok THEN RAISE EXCEPTION 'não gerou'; END IF;
  BEGIN
    PERFORM public.brizu_gravar_codigos_de_recuperacao(v_ana, v_a[1:9] || v_a[1]);
    RAISE EXCEPTION 'aceitou código repetido';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;

  v_cel := pg_temp.entra(v_ana, 'aal2'); v_s := pg_temp.entra(v_ana); v_t := pg_temp.entra(v_bia);
  -- outra conta, e sessão que não é da conta: não serve e não gasta
  v_n := public.brizu_usar_codigo_de_recuperacao(v_bia, v_t, v_a[1]);
  IF v_n IS NOT NULL THEN RAISE EXCEPTION 'o código da Ana serviu para a Bia'; END IF;
  v_n := public.brizu_usar_codigo_de_recuperacao(v_ana, v_t, v_a[1]);
  IF v_n IS NOT NULL THEN RAISE EXCEPTION 'confirmou a sessão da Bia com o código da Ana'; END IF;
  v_n := public.brizu_codigos_de_recuperacao_restantes(v_ana);
  IF v_n <> 10 OR pg_temp.vale(v_bia, v_t) OR pg_temp.vale(v_ana, v_s) THEN RAISE EXCEPTION 'tentativa errada mudou algo: %', v_n; END IF;
  -- sem ter usado código, ninguém desliga; nem a sessão que tem o autenticador, que faz isso no Auth
  v_ok := public.brizu_desligar_segundo_fator_perdido(v_ana, v_s) OR public.brizu_desligar_segundo_fator_perdido(v_ana, v_cel);
  IF v_ok THEN RAISE EXCEPTION 'desligou sem código'; END IF;

  v_n := public.brizu_usar_codigo_de_recuperacao(v_ana, v_s, v_a[1]);
  IF v_n IS DISTINCT FROM 9 THEN RAISE EXCEPTION 'esperava 9 códigos, veio %', v_n; END IF;
  IF NOT pg_temp.vale(v_ana, v_s) THEN RAISE EXCEPTION 'o código não confirmou a sessão'; END IF;
  IF public.brizu_segundo_fator_da_conta(v_ana) <> 'aplicativo' THEN RAISE EXCEPTION 'usar o código desligou o autenticador'; END IF;
  v_t := pg_temp.entra(v_ana);
  v_n := public.brizu_usar_codigo_de_recuperacao(v_ana, v_t, v_a[1]);
  IF v_n IS NOT NULL OR pg_temp.vale(v_ana, v_t) THEN RAISE EXCEPTION 'o mesmo código valeu duas vezes'; END IF;

  -- gerar de novo invalida os antigos
  v_ok := public.brizu_gravar_codigos_de_recuperacao(v_ana, v_b);
  v_n := public.brizu_usar_codigo_de_recuperacao(v_ana, v_t, v_a[2]);
  IF v_n IS NOT NULL THEN RAISE EXCEPTION 'código da geração anterior valeu'; END IF;

  -- perdeu o aparelho: passados 15 minutos, não; logo depois, sim, e as outras sessões caem
  UPDATE private.brizu_sessao_confirmada SET confirmada_em = now() - interval '16 minutes' WHERE session_id = v_s;
  v_ok := public.brizu_desligar_segundo_fator_perdido(v_ana, v_s);
  IF v_ok THEN RAISE EXCEPTION 'desligou com código usado há 16 minutos'; END IF;
  v_n := public.brizu_usar_codigo_de_recuperacao(v_ana, v_s, v_b[1]);
  v_ok := public.brizu_desligar_segundo_fator_perdido(v_ana, v_s);
  IF NOT v_ok OR public.brizu_segundo_fator_da_conta(v_ana) <> 'nenhum' THEN RAISE EXCEPTION 'não desligou'; END IF;
  IF NOT pg_temp.vale(v_ana, v_s) THEN RAISE EXCEPTION 'derrubou quem recuperou'; END IF;
  IF pg_temp.vale(v_ana, v_cel) OR pg_temp.vale(v_ana, v_t) THEN RAISE EXCEPTION 'outra sessão continuou'; END IF;
  v_n := public.brizu_codigos_de_recuperacao_restantes(v_ana);
  IF v_n <> 0 THEN RAISE EXCEPTION 'sobraram códigos'; END IF;

  v_ok := public.brizu_gravar_codigos_de_recuperacao(v_bia, v_b);
  PERFORM private.brizu_cadastro_desarmar_conta(v_bia);
  IF public.brizu_codigos_de_recuperacao_restantes(v_bia) <> 0 THEN RAISE EXCEPTION 'conta desarmada ficou com códigos'; END IF;
END $$;

DO $$
DECLARE
  v_sub uuid := gen_random_uuid(); v_sessao uuid; v_agora numeric := extract(epoch FROM clock_timestamp());
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_sub, 'role', 'authenticated',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', floor(v_agora) - 60)))::text, true);
  IF NOT public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'recusou quem entrou há um minuto'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_sub, 'role', 'authenticated',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', floor(v_agora) - 16 * 60)))::text, true);
  IF public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'aceitou quem entrou há 16 minutos'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  IF public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'aceitou token sem a hora da entrada'; END IF;
  -- entrou agora, mas ainda deve o segundo fator; depois, a sessão foi encerrada
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES (v_sub, 'conf-' || v_sub || '@teste.invalid', now(), now());
  v_sessao := pg_temp.entra(v_sub);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_sub, 'session_id', v_sessao, 'role', 'authenticated',
    'amr', json_build_array(json_build_object('method', 'password', 'timestamp', floor(v_agora))))::text, true);
  IF NOT public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'recusou a sessão boa'; END IF;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  VALUES (gen_random_uuid(), v_sub, 'c', 'totp', 'verified', now(), now(), 'x');
  IF public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'aceitou sessão que deve o segundo fator'; END IF;
  -- a chave de acesso vale pelos dois fatores e pela confirmação
  IF NOT public.brizu_sessao_por_chave(v_sub, v_sessao) THEN RAISE EXCEPTION 'não marcou a chave'; END IF;
  IF NOT public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'recusou quem acabou de entrar pela chave'; END IF;
  DELETE FROM auth.sessions WHERE id = v_sessao;
  IF public.brizu_confirmacao_recente() THEN RAISE EXCEPTION 'aceitou sessão encerrada'; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  IF has_function_privilege('anon', 'public.brizu_confirmacao_recente()', 'EXECUTE') THEN RAISE EXCEPTION 'anônimo pergunta'; END IF;
END $$;

DO $$
DECLARE f regprocedure; p text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_gravar_codigos_de_recuperacao(uuid,text[])', 'public.brizu_codigos_de_recuperacao_restantes(uuid)',
    'public.brizu_usar_codigo_de_recuperacao(uuid,uuid,text)', 'public.brizu_desligar_segundo_fator_perdido(uuid,uuid)']::regprocedure[]
  LOOP
    FOREACH p IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(p, f, 'EXECUTE') THEN RAISE EXCEPTION '% executa %', p, f; END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN RAISE EXCEPTION 'o servidor não executa %', f; END IF;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(p, 'private.brizu_codigos_de_recuperacao', 'SELECT, INSERT, UPDATE, DELETE') THEN
      RAISE EXCEPTION '% lê ou grava os códigos', p;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
