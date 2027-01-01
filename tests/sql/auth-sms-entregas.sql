-- Entregas do Send SMS Hook do Auth (20261124002640, F23 passo 2, fatia 2).
-- A repetição só fica sem reenviar depois de SUCESSO; depois de falha tenta de
-- novo; durante o envio responde "em andamento"; reserva parada há mais de
-- 15 s (o processo caiu) conta como falha; resultado incerto nunca é
-- reservado de novo. Retenção de 24 h. Só o
-- service_role executa.
-- Roda numa transação desfeita no fim: não deixa linha.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.confere(ok boolean, msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', msg; END IF;
END $$;

DO $$
DECLARE
  e1 text := repeat('a', 64);
  e2 text := repeat('b', 64);
  e3 text := repeat('c', 64);
  e4 text := repeat('9', 64);
  velha text := repeat('d', 64);
BEGIN
  -- privilégios: só o service_role executa; a tabela não é de ninguém
  PERFORM pg_temp.confere(
    has_function_privilege('service_role', 'public.brizu_auth_sms_reservar(text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brizu_auth_sms_concluir(text, text)', 'EXECUTE'),
    'service_role não executa as funções das entregas');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_auth_sms_reservar(text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_auth_sms_reservar(text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_auth_sms_concluir(text, text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_auth_sms_concluir(text, text)', 'EXECUTE'),
    'anon ou authenticated executa as funções das entregas');
  PERFORM pg_temp.confere(
    NOT has_table_privilege('service_role', 'private.brizu_auth_sms_entregas', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'private.brizu_auth_sms_entregas', 'SELECT')
    AND NOT has_table_privilege('anon', 'private.brizu_auth_sms_entregas', 'SELECT'),
    'a tabela das entregas tem leitura direta');
  PERFORM pg_temp.confere(
    (SELECT prosecdef AND proconfig @> ARRAY['search_path=""']
       FROM pg_proc WHERE oid = 'public.brizu_auth_sms_reservar(text)'::regprocedure),
    'reservar sem SECURITY DEFINER ou sem search_path vazio');

  -- nova: reservado; de novo durante o envio: em andamento
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e1) = 'reservado', 'entrega nova não reservou');
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e1) = 'em_andamento',
    'repetição durante o envio não respondeu em_andamento');

  -- falhou: a repetição reserva de novo
  PERFORM public.brizu_auth_sms_concluir(e1, 'falhou');
  PERFORM pg_temp.confere((SELECT estado FROM private.brizu_auth_sms_entregas WHERE entrega = e1) = 'falhou',
    'conclusão com falha não gravou falhou');
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e1) = 'reservado',
    'repetição depois de falha não reservou de novo');

  -- enviado: a repetição não reenvia, e enviado nunca volta a falhou
  PERFORM public.brizu_auth_sms_concluir(e1, 'enviado');
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e1) = 'ja_enviado',
    'repetição depois de sucesso não respondeu ja_enviado');
  PERFORM public.brizu_auth_sms_concluir(e1, 'falhou');
  PERFORM pg_temp.confere((SELECT estado FROM private.brizu_auth_sms_entregas WHERE entrega = e1) = 'enviado',
    'uma conclusão com falha desfez um envio feito');
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e1) = 'ja_enviado',
    'depois da conclusão tardia, a repetição reenviaria');

  -- reserva parada há mais de 15 s (o processo caiu no meio): conta como falha
  -- e a próxima tentativa envia; antes disso, ainda é "em andamento"
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e2) = 'reservado', 'e2 não reservou');
  UPDATE private.brizu_auth_sms_entregas SET atualizado_em = clock_timestamp() - interval '14 seconds' WHERE entrega = e2;
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e2) = 'em_andamento',
    'reserva de 14 s foi retomada (dois SMS ao mesmo tempo)');
  UPDATE private.brizu_auth_sms_entregas SET atualizado_em = clock_timestamp() - interval '16 seconds' WHERE entrega = e2;
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e2) = 'reservado',
    'reserva parada há mais de 15 s não expirou (a pessoa ficaria sem SMS)');

  -- enviado antigo não vira reenvio por tempo (só "enviando" vence)
  PERFORM public.brizu_auth_sms_reservar(e3);
  PERFORM public.brizu_auth_sms_concluir(e3, 'enviado');
  UPDATE private.brizu_auth_sms_entregas SET atualizado_em = clock_timestamp() - interval '2 hours' WHERE entrega = e3;
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e3) = 'ja_enviado',
    'entrega enviada há 2 h foi reservada de novo');

  -- incerto (o SMS pode ter saído): nunca volta a ser reservado, nem por tempo,
  -- e um desfecho gravado não muda depois
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e4) = 'reservado', 'e4 não reservou');
  PERFORM public.brizu_auth_sms_concluir(e4, 'incerto');
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e4) = 'incerto',
    'repetição de entrega incerta não respondeu incerto (reenviaria)');
  UPDATE private.brizu_auth_sms_entregas SET atualizado_em = clock_timestamp() - interval '2 hours' WHERE entrega = e4;
  PERFORM pg_temp.confere(public.brizu_auth_sms_reservar(e4) = 'incerto',
    'entrega incerta de 2 h foi reservada de novo (SMS duplicado)');
  PERFORM public.brizu_auth_sms_concluir(e4, 'falhou');
  PERFORM pg_temp.confere((SELECT estado FROM private.brizu_auth_sms_entregas WHERE entrega = e4) = 'incerto',
    'uma conclusão tardia mudou o estado incerto');

  -- retenção: linhas com mais de 24 h somem na reserva seguinte; as recentes ficam
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_auth_sms_entregas WHERE entrega = e3),
    'a limpeza levou uma entrega de 2 h');
  INSERT INTO private.brizu_auth_sms_entregas VALUES (velha, 'enviado', clock_timestamp() - interval '25 hours');
  PERFORM public.brizu_auth_sms_reservar(repeat('e', 64));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_auth_sms_entregas WHERE entrega = velha),
    'entrega de mais de 1 dia ficou na tabela');

  -- entrada inválida: recusa
  BEGIN
    PERFORM public.brizu_auth_sms_reservar('nao-e-resumo');
    RAISE EXCEPTION 'FALHOU: reservar aceitou entrega fora do formato';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_auth_sms_concluir(e1, NULL);
    RAISE EXCEPTION 'FALHOU: concluir aceitou resultado nulo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_auth_sms_concluir(e1, 'enviando');
    RAISE EXCEPTION 'FALHOU: concluir aceitou um resultado fora da lista';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;

-- pelo service_role (como o app chama), sem acesso direto à tabela
SET LOCAL ROLE service_role;
DO $$
BEGIN
  IF public.brizu_auth_sms_reservar(repeat('f', 64)) IS DISTINCT FROM 'reservado' THEN
    RAISE EXCEPTION 'FALHOU: service_role não reservou';
  END IF;
  PERFORM public.brizu_auth_sms_concluir(repeat('f', 64), 'enviado');
  BEGIN
    PERFORM 1 FROM private.brizu_auth_sms_entregas;
    RAISE EXCEPTION 'FALHOU: service_role lê a tabela direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

ROLLBACK;
\echo ok: entregas do hook de SMS
