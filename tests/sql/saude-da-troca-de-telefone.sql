-- Prova da 20261124002950 (F23 B6): a saúde da fila da troca de telefone.
--   - só o service_role executa (anon e authenticated, não);
--   - conta pendentes, a idade da mais antiga e as com 5 tentativas ou mais;
--   - o último erro sai por lista fechada: texto livre (número, id, e-mail)
--     vira 'erro não classificado'; SQLSTATE e 'ficha não chegou' saem.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;

-- ACL: só o servidor
SELECT pg_temp.confere(
  NOT has_function_privilege('anon', 'public.saude_da_troca_de_telefone()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.saude_da_troca_de_telefone()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.saude_da_troca_de_telefone()', 'EXECUTE'),
  'a saúde da troca de telefone deve ser só do service_role');
SELECT pg_temp.confere(
  (SELECT prosecdef FROM pg_proc WHERE oid = 'public.saude_da_troca_de_telefone()'::regprocedure),
  'a função lê a fila privada: tem de ser SECURITY DEFINER');

-- fila conhecida (só a desta prova)
DO $$
DECLARE v_u1 uuid := gen_random_uuid(); v_u2 uuid := gen_random_uuid(); r record;
BEGIN
  DELETE FROM private.brizu_troca_fichas_pendente;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_u1, 'saude-troca-1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'saude-troca-2-' || v_u2 || '@teste.invalid');
  SET LOCAL session_replication_role = origin;
  INSERT INTO private.brizu_troca_fichas_pendente (user_id, novo, criado_em, tentado_em, tentativas, ultimo_erro) VALUES
    (v_u1, '11977771234', now() - interval '30 hours', now() - interval '2 hours', 6,
     'troca da conta ' || v_u1 || ' (ana@exemplo.com) para 11977771234 falhou'),
    (v_u2, '11977775678', now() - interval '1 hour', NULL, 0, NULL);
  SELECT * INTO r FROM public.saude_da_troca_de_telefone();
  PERFORM pg_temp.confere(r.pendentes = 2, 'pendentes: ' || r.pendentes);
  PERFORM pg_temp.confere(r.mais_antiga_horas BETWEEN 29.9 AND 30.1, 'mais antiga: ' || r.mais_antiga_horas);
  PERFORM pg_temp.confere(r.com_muitas_tentativas = 1, 'com 5 tentativas ou mais: ' || r.com_muitas_tentativas);
  -- texto livre (id, e-mail, número) não sai: vira 'erro não classificado'
  PERFORM pg_temp.confere(r.ultimo_erro = 'erro não classificado',
    'o último erro não saiu mascarado: ' || coalesce(r.ultimo_erro, 'nulo'));
  -- o vocabulário da 2420 sai como está
  UPDATE private.brizu_troca_fichas_pendente SET ultimo_erro = '23505' WHERE user_id = v_u1;
  SELECT * INTO r FROM public.saude_da_troca_de_telefone();
  PERFORM pg_temp.confere(r.ultimo_erro = 'SQLSTATE 23505', 'SQLSTATE: ' || coalesce(r.ultimo_erro, 'nulo'));
  UPDATE private.brizu_troca_fichas_pendente SET ultimo_erro = 'ficha não chegou' WHERE user_id = v_u1;
  SELECT * INTO r FROM public.saude_da_troca_de_telefone();
  PERFORM pg_temp.confere(r.ultimo_erro = 'ficha não chegou', 'ficha não chegou: ' || coalesce(r.ultimo_erro, 'nulo'));
  -- fila vazia: zero e nulos
  DELETE FROM private.brizu_troca_fichas_pendente;
  SELECT * INTO r FROM public.saude_da_troca_de_telefone();
  PERFORM pg_temp.confere(r.pendentes = 0 AND r.mais_antiga_horas IS NULL AND r.com_muitas_tentativas = 0
                          AND r.ultimo_erro IS NULL, 'fila vazia: ' || r::text);
END $$;

ROLLBACK;
