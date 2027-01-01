-- Aviso de exclusão de conta com nova tentativa (003522): quem entra na fila, quem lê, as tentativas, o fim e o
-- prazo do endereço. Roda numa transação e DESFAZ tudo (ROLLBACK).
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000352201', 'confirmada-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352202', 'sem-confirmar-3522@teste.invalid', NULL),
  ('00000000-0000-4000-8000-000000352203', 'wa_3522@dz23.local', now()),
  ('00000000-0000-4000-8000-000000352204', NULL, NULL),
  ('00000000-0000-4000-8000-000000352205', 'imediata-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352206', 'cancela-3522@teste.invalid', now()),
  -- os cinco papéis de um estabelecimento
  ('00000000-0000-4000-8000-000000352211', 'dona-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352212', 'administracao-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352213', 'gerencia-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352214', 'recepcao-3522@teste.invalid', now()),
  ('00000000-0000-4000-8000-000000352215', 'profissional-3522@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, plan_status, bookings_enabled, city) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352211', 'Loja 3522', 'loja-3522', 'America/Sao_Paulo', 'active', true, 'Prova');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352211', 'owner'),
  ('00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352212', 'admin'),
  ('00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352213', 'manager'),
  ('00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352214', 'reception'),
  ('00000000-0000-4000-8000-000000352220', '00000000-0000-4000-8000-000000352215', 'professional')
  ON CONFLICT DO NOTHING;
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $$;
CREATE FUNCTION pg_temp.pedir(_n text, _tipo text DEFAULT 'pendente') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.account_deletion_requests (user_id, email, tipo)
  SELECT u.id, u.email, _tipo FROM auth.users u WHERE u.id = ('00000000-0000-4000-8000-000000' || _n)::uuid
  RETURNING id
$$;
CREATE FUNCTION pg_temp.aviso(_pedido uuid, _tipo text) RETURNS private.brizu_avisos_de_exclusao
LANGUAGE sql AS $$
  SELECT * FROM private.brizu_avisos_de_exclusao WHERE pedido_id = _pedido AND tipo = _tipo
$$;
-- o que a reserva devolve para UM pedido (o banco local pode ter outros na fila)
CREATE FUNCTION pg_temp.reservado(_lista jsonb, _id uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(_lista) i WHERE (i->>'id')::uuid = _id)
$$;

-- Coluna nova nesta tabela precisa de decisão de LGPD antes: a lista é fechada.
SELECT pg_temp.confere(
  (SELECT string_agg(attname::text, ',' ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'private.brizu_avisos_de_exclusao'::regclass AND attnum > 0 AND NOT attisdropped)
  = 'id,pedido_id,tipo,estado,email,tentativas,proxima_em,primeira_tentativa_em,reservado_ate,motivo,created_at',
  'as colunas da fila mudaram: decida o tratamento da coluna nova e atualize a exceção de lgpd-toda-tabela-tem-decisao.sql');

DO $$
DECLARE
  p uuid; p_imediata uuid; p_cancela uuid; a private.brizu_avisos_de_exclusao; v_lista jsonb; v_primeira timestamptz;
  v_espera interval;
BEGIN
  -- quem não entra: sem confirmar, só telefone, sem e-mail
  PERFORM pg_temp.pedir('352202');
  PERFORM pg_temp.pedir('352203');
  PERFORM pg_temp.pedir('352204');
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM private.brizu_avisos_de_exclusao f JOIN public.account_deletion_requests r ON r.id = f.pedido_id
     WHERE r.user_id IN ('00000000-0000-4000-8000-000000352202', '00000000-0000-4000-8000-000000352203',
                         '00000000-0000-4000-8000-000000352204')),
    'conta sem e-mail confirmado entrou na fila');

  -- pedido com e-mail confirmado: um "recebido", pronto para sair
  p := pg_temp.pedir('352201');
  a := pg_temp.aviso(p, 'recebido');
  PERFORM pg_temp.confere(a.email = 'confirmada-3522@teste.invalid' AND a.estado = 'pendente' AND a.proxima_em <= now(),
    'o pedido não enfileirou o aviso');

  -- exclusão imediata: o "recebido" espera, para a conclusão cancelar antes
  p_imediata := pg_temp.pedir('352205', 'imediata');
  v_lista := public.brizu_avisos_de_exclusao_a_enviar(50);
  a := pg_temp.aviso(p, 'recebido');
  PERFORM pg_temp.confere(pg_temp.reservado(v_lista, a.id), 'o aviso pronto não foi reservado');
  PERFORM pg_temp.confere(NOT pg_temp.reservado(v_lista, (pg_temp.aviso(p_imediata, 'recebido')).id),
    'o aviso da exclusão imediata saiu antes dos 2 minutos');

  -- reservado não sai de novo; provedor aceitou e a resposta se perdeu: volta o MESMO id (mesma chave)
  PERFORM pg_temp.confere(NOT pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(50), a.id),
    'o aviso reservado saiu duas vezes');
  UPDATE private.brizu_avisos_de_exclusao SET reservado_ate = now() - interval '1 second' WHERE id = a.id;
  PERFORM pg_temp.confere(pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(50), a.id),
    'a reserva vencida não voltou');
  PERFORM pg_temp.confere((pg_temp.aviso(p, 'recebido')).tentativas = 2, 'a tentativa perdida não contou');

  -- "sem envio" (e-mail não configurado) devolve a tentativa
  PERFORM public.brizu_registrar_aviso_de_exclusao(a.id, 'sem_envio');
  PERFORM pg_temp.confere((pg_temp.aviso(p, 'recebido')).tentativas = 1, 'sem_envio gastou tentativa');

  -- falhas: a próxima é contada da primeira, tudo dentro de 23 h; a sexta desiste
  v_primeira := (pg_temp.aviso(p, 'recebido')).primeira_tentativa_em;
  FOREACH v_espera IN ARRAY ARRAY[interval '5 minutes', interval '30 minutes', interval '2 hours',
                                  interval '8 hours', interval '22 hours'] LOOP
    PERFORM public.brizu_registrar_aviso_de_exclusao(a.id, 'falhou');
    PERFORM pg_temp.confere((pg_temp.aviso(p, 'recebido')).proxima_em = v_primeira + v_espera,
      'próxima tentativa errada: ' || v_espera::text);
    UPDATE private.brizu_avisos_de_exclusao SET proxima_em = now() WHERE id = a.id;
    PERFORM pg_temp.confere(pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(50), a.id), 'não voltou');
  END LOOP;
  PERFORM public.brizu_registrar_aviso_de_exclusao(a.id, 'falhou');
  a := pg_temp.aviso(p, 'recebido');
  PERFORM pg_temp.confere(a.estado = 'desistido' AND a.motivo = 'tentativas' AND a.email IS NULL,
    'a sexta falha não desistiu apagando o endereço');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.brizu_avisos_de_exclusao_falhos() f
                                   WHERE f.pedido_id = p AND f.tipo = 'recebido'),
    'a falha definitiva não aparece para a plataforma');
  UPDATE private.brizu_avisos_de_exclusao SET created_at = now() - interval '31 days' WHERE id = a.id;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_avisos_de_exclusao_falhos() f
                                       WHERE f.pedido_id = p), 'a falha de mais de 30 dias continuou no aviso');

  -- conclusão: o endereço vem da linha antiga do pedido; o "recebido" pendente some sem contar como falha
  -- como nas funções de exclusão: a conta sai ANTES de o pedido ser fechado
  DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000000352205';
  UPDATE public.account_deletion_requests
     SET status = 'concluida', completed_at = now(), email = NULL, motivo = NULL WHERE id = p_imediata;
  PERFORM pg_temp.confere((pg_temp.aviso(p_imediata, 'concluida')).email = 'imediata-3522@teste.invalid',
    'a conclusão não enfileirou o aviso');
  a := pg_temp.aviso(p_imediata, 'recebido');
  PERFORM pg_temp.confere(a.estado = 'desistido' AND a.motivo = 'cancelado' AND a.email IS NULL,
    'o "recebido" de pedido concluído continuou na fila');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_avisos_de_exclusao_falhos() f
                                       WHERE f.pedido_id = p_imediata), 'cancelado contou como falha');

  -- enviado apaga o endereço
  a := pg_temp.aviso(p_imediata, 'concluida');
  PERFORM public.brizu_registrar_aviso_de_exclusao(a.id, 'enviado');
  a := pg_temp.aviso(p_imediata, 'concluida');
  PERFORM pg_temp.confere(a.estado = 'enviado' AND a.email IS NULL, 'o enviado guardou o endereço');

  -- desistência da pessoa: nenhum "recebido" sai depois
  p_cancela := pg_temp.pedir('352206');
  UPDATE public.account_deletion_requests
     SET status = 'cancelada', desistencia = 'Desistência de prova.', email = NULL WHERE id = p_cancela;
  a := pg_temp.aviso(p_cancela, 'recebido');
  PERFORM pg_temp.confere(a.estado = 'desistido' AND a.email IS NULL
    AND NOT pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(50), a.id),
    'pedido cancelado ainda manda "recebido"');
  PERFORM pg_temp.confere((pg_temp.aviso(p_cancela, 'concluida')).id IS NULL, 'cancelado gerou "concluída"');

  -- passadas 23 h da primeira tentativa, desiste: a chave do provedor deixaria de valer
  UPDATE private.brizu_avisos_de_exclusao
     SET estado = 'pendente', email = 'prazo-3522@teste.invalid', motivo = NULL, tentativas = 2,
         primeira_tentativa_em = now() - interval '23 hours 1 minute', reservado_ate = NULL
   WHERE pedido_id = p_cancela AND tipo = 'recebido';
  PERFORM pg_temp.confere(NOT pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(50), a.id),
    'tentou depois de 23 h');
  PERFORM pg_temp.confere((pg_temp.aviso(p_cancela, 'recebido')).motivo = 'prazo', 'não desistiu por prazo');

  -- envio parado: com 37 h e endereço, a rotina de descarte leva a linha; com 34 h, fica
  UPDATE private.brizu_avisos_de_exclusao
     SET estado = 'pendente', email = 'parado-3522@teste.invalid', motivo = NULL, created_at = now() - interval '37 hours'
   WHERE pedido_id = p_cancela AND tipo = 'recebido';
  UPDATE private.brizu_avisos_de_exclusao
     SET estado = 'pendente', email = 'recente-3522@teste.invalid', motivo = NULL, created_at = now() - interval '34 hours'
   WHERE pedido_id = p_imediata AND tipo = 'concluida';
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere((pg_temp.aviso(p_cancela, 'recebido')).id IS NULL,
    'o endereço com mais de 36 h ficou com o envio parado');
  PERFORM pg_temp.confere((pg_temp.aviso(p_imediata, 'concluida')).id IS NOT NULL, 'apagou antes das 35 h');

  -- o aviso nunca tentado passa à frente de uma nova tentativa mais antiga
  UPDATE private.brizu_avisos_de_exclusao
     SET estado = 'pendente', email = 'antiga-3522@teste.invalid', motivo = NULL, tentativas = 1, reservado_ate = NULL,
         primeira_tentativa_em = now(), proxima_em = now() - interval '200 years'
   WHERE pedido_id = p AND tipo = 'recebido';
  UPDATE private.brizu_avisos_de_exclusao SET tentativas = 0, reservado_ate = NULL, proxima_em = now() - interval '100 years'
   WHERE pedido_id = p_imediata AND tipo = 'concluida';
  PERFORM pg_temp.confere(pg_temp.reservado(public.brizu_avisos_de_exclusao_a_enviar(1),
    (pg_temp.aviso(p_imediata, 'concluida')).id), 'a nova tentativa passou na frente do aviso novo');
END $$;

-- os cinco papéis e o anônimo não leem a fila nem chamam as rotinas
CREATE FUNCTION pg_temp.barrado(_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE _sql;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.barrado(text), pg_temp.confere(boolean, text) TO anon, authenticated, service_role;

CREATE FUNCTION pg_temp.confere_barrado(_quem text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY[
    'SELECT 1 FROM private.brizu_avisos_de_exclusao',
    'SELECT public.brizu_avisos_de_exclusao_a_enviar(1)',
    'SELECT public.brizu_avisos_de_exclusao_falhos()',
    'SELECT public.brizu_registrar_aviso_de_exclusao(gen_random_uuid(), ''enviado'')',
    'SELECT public.brizu_agendar_avisos_de_exclusao()'] LOOP
    PERFORM pg_temp.confere(pg_temp.barrado(c), _quem || ' conseguiu: ' || c);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.confere_barrado(text) TO anon, authenticated;

SET LOCAL ROLE anon;
SELECT pg_temp.confere_barrado('anônimo');
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000352211","role":"authenticated"}';
SELECT pg_temp.confere_barrado('dona');
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000352212","role":"authenticated"}';
SELECT pg_temp.confere_barrado('administração');
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000352213","role":"authenticated"}';
SELECT pg_temp.confere_barrado('gerência');
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000352214","role":"authenticated"}';
SELECT pg_temp.confere_barrado('recepção');
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000352215","role":"authenticated"}';
SELECT pg_temp.confere_barrado('profissional');
RESET ROLE;
-- o servidor chama as rotinas, mas não lê a tabela
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(pg_temp.barrado('SELECT 1 FROM private.brizu_avisos_de_exclusao'), 'service_role leu a fila');
SELECT public.brizu_avisos_de_exclusao_falhos();
RESET ROLE;

SELECT 'ok: aviso de exclusão com nova tentativa' AS resultado;
ROLLBACK;
