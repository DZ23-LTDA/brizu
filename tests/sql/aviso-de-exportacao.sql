-- A fila dos avisos de segurança por e-mail (20261124003433).
--
-- Prova:
--   * login recente: agora vale; de 16 minutos, do futuro, sem amr, com amr que não é lista ou com data em texto, não vale;
--   * a fila entrega cada aviso uma vez por reserva, com o endereço de HOJE da conta; conta sem e-mail verdadeiro sai sem destino;
--   * a mensagem gravada na primeira tentativa não muda; enviado não volta; o texto some ao encerrar;
--   * desiste em 3 dias sem tentar e em 23 h depois da primeira tentativa; a linha sai em 30 dias;
--   * só o servidor alcança a fila, e a tabela não é lida por ninguém da API.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.recente(_amr jsonb) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'amr', _amr)::text, true);
  RETURN private.brizu_login_recente();
END $f$;

DO $$
DECLARE
  v_conta uuid := gen_random_uuid(); v_wa uuid := gen_random_uuid(); v_agora bigint := extract(epoch FROM clock_timestamp());
  v_a uuid; v_b uuid; v_j jsonb; v_n int;
BEGIN
  IF NOT pg_temp.recente(jsonb_build_array(jsonb_build_object('method', 'otp', 'timestamp', v_agora - 9999), jsonb_build_object('timestamp', v_agora - 60))) THEN
    RAISE EXCEPTION 'login de agora não valeu';
  END IF;
  FOREACH v_j IN ARRAY ARRAY[jsonb_build_array(jsonb_build_object('timestamp', v_agora - 960)), '[]', 'null', '{"timestamp": 9999999999}', '[{"timestamp": 9999999999}]', '["password"]',
                             jsonb_build_array(jsonb_build_object('timestamp', v_agora::text))]::jsonb[] LOOP
    IF pg_temp.recente(v_j) THEN RAISE EXCEPTION 'login sem prova recente valeu: %', v_j; END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  IF private.brizu_login_recente() THEN RAISE EXCEPTION 'sem token valeu'; END IF;

  DELETE FROM private.brizu_avisos_por_email;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_conta, 'antigo-' || v_conta || '@teste.invalid', now()), (v_wa, 'wa_5511973343300@dz23.local', now());
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, criado_em) VALUES (v_conta, 'x', now() - interval '1 hour') RETURNING id INTO v_a;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo) VALUES (v_wa, 'x') RETURNING id INTO v_b;
  UPDATE auth.users SET email = 'novo-' || v_conta || '@teste.invalid' WHERE id = v_conta;

  v_j := public.brizu_avisos_a_enviar(10);
  IF jsonb_array_length(v_j) <> 2 OR v_j -> 0 ->> 'destino' IS DISTINCT FROM 'novo-' || v_conta || '@teste.invalid'
     OR v_j -> 1 -> 'destino' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'fila errada: %', v_j;
  END IF;
  IF public.brizu_avisos_a_enviar(10) <> '[]'::jsonb THEN RAISE EXCEPTION 'o mesmo aviso saiu duas vezes na reserva'; END IF;
  -- e-mail que a pessoa ainda não confirmou não recebe
  UPDATE auth.users SET email_confirmed_at = NULL WHERE id = v_conta;
  UPDATE private.brizu_avisos_por_email SET reservado_ate = NULL WHERE id = v_a;
  IF public.brizu_avisos_a_enviar(10) -> 0 -> 'destino' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'e-mail não confirmado virou destino'; END IF;

  -- chamada e leitura em comandos separados: na mesma expressão, a leitura não veria a gravação
  IF NOT public.brizu_registrar_envio_do_aviso(v_a, 'tentando', '{"m": 1}') OR NOT public.brizu_registrar_envio_do_aviso(v_a, 'tentando', '{"m": 2}') THEN
    RAISE EXCEPTION 'a tentativa não foi anotada';
  END IF;
  IF (SELECT mensagem FROM private.brizu_avisos_por_email WHERE id = v_a) IS DISTINCT FROM '{"m": 1}'::jsonb THEN
    RAISE EXCEPTION 'a repetição trocou a mensagem';
  END IF;
  IF NOT public.brizu_registrar_envio_do_aviso(v_a, 'enviado') OR public.brizu_registrar_envio_do_aviso(v_a, 'tentando', '{}') THEN
    RAISE EXCEPTION 'o enviado voltou para a fila';
  END IF;
  IF (SELECT mensagem FROM private.brizu_avisos_por_email WHERE id = v_a) IS NOT NULL THEN RAISE EXCEPTION 'o enviado guardou o texto'; END IF;

  UPDATE private.brizu_avisos_por_email SET reservado_ate = NULL, criado_em = now() - interval '73 hours' WHERE id = v_b;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, primeira_tentativa_em, mensagem) VALUES (v_conta, 'x', now() - interval '24 hours', '{}');
  IF public.brizu_avisos_a_enviar(10) <> '[]'::jsonb THEN RAISE EXCEPTION 'aviso fora do prazo ainda saiu'; END IF;
  IF (SELECT count(*) FROM private.brizu_avisos_por_email WHERE estado = 'desistido' AND motivo = 'prazo') <> 2 THEN
    RAISE EXCEPTION 'aviso fora do prazo não foi encerrado';
  END IF;

  UPDATE private.brizu_avisos_por_email SET criado_em = now() - interval '31 days' WHERE id = v_a;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE id = v_a) THEN RAISE EXCEPTION 'o aviso de 31 dias não saiu'; END IF;
  DELETE FROM auth.users WHERE id = v_conta;
  IF EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE user_id = v_conta) THEN RAISE EXCEPTION 'o aviso sobrou depois da conta'; END IF;

  SELECT count(*) INTO v_n FROM pg_proc p, unnest(ARRAY['anon', 'authenticated']) r
   WHERE p.proname IN ('brizu_avisos_a_enviar', 'brizu_registrar_envio_do_aviso', 'brizu_login_recente') AND has_function_privilege(r, p.oid, 'EXECUTE');
  IF v_n > 0 OR has_table_privilege('service_role', 'private.brizu_avisos_por_email', 'SELECT') THEN RAISE EXCEPTION 'a fila de avisos ficou aberta'; END IF;
END $$;

SELECT 'ok: fila dos avisos de segurança' AS resultado;
ROLLBACK;
