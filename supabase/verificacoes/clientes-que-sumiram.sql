-- Verificação da lista "Clientes que sumiram" (migração 20261124002490).
-- Roda numa transação e DESFAZ tudo. Só em banco local: npm run test:db-local
--
-- Prova: ciclo próprio (3+ visitas, mínimo 7 dias), padrão da loja (mediana,
-- ou 45), limite exato, dia no fuso da loja, quem fica de fora (horário
-- marcado, arquivado, marketing revogado, pedido de exclusão), paginação sem
-- repetir nem pular, e que só a gerência da PRÓPRIA loja lê.
BEGIN;

-- Nada daqui pode segurar o banco: consulta ou laço preso é erro, não espera.
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS
  $f$ SELECT ('00000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int) TO authenticated, anon, service_role;

CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql AS
  $f$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $f$;

CREATE FUNCTION pg_temp.deve_recusar(_loja uuid, quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    PERFORM * FROM public.brizu_clientes_que_sumiram(_loja);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION 'FALHOU: % leu a lista da loja', quem;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.deve_recusar(uuid, text) TO authenticated, anon;

-- contas: 1 dona A, 2 gerente A, 3 recepção A, 4 profissional A, 5 super_admin,
-- 6 dona B, 10 a 13 contas de cliente
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'sumidos-' || n || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15]) AS n;

INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id(5), 'super_admin');

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Sumidos A', 'verif-sumidos-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(6), 'Sumidos B', 'verif-sumidos-b', 'active', 'America/Sao_Paulo');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id(100), pg_temp.id(2), 'manager'),
  (pg_temp.id(100), pg_temp.id(3), 'reception'),
  (pg_temp.id(100), pg_temp.id(4), 'professional');

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'),
  (pg_temp.id(102), pg_temp.id(100), 'Rafa'),
  (pg_temp.id(201), pg_temp.id(200), 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30),
  (pg_temp.id(104), pg_temp.id(100), 'Barba', 40, 30),
  (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30);

-- fichas: n = número do caso; a da loja B começa em 2000
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(1000 + n), pg_temp.id(100), 'Cliente ' || n, '+55119000' || lpad(n::text, 5, '0')
  FROM generate_series(1, 20) AS n;
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(2000 + n), pg_temp.id(200), 'Cliente B ' || n, '+55119100' || lpad(n::text, 5, '0')
  FROM generate_series(1, 2) AS n;

-- visita há _dias, no horário local _hora (cada ficha usa um minuto próprio,
-- para não sobrepor horários do mesmo profissional)
CREATE FUNCTION pg_temp.visita(
  _ficha int, _dias int, _hora time DEFAULT '10:00',
  _status public.appointment_status DEFAULT 'completed',
  _servico int DEFAULT 103, _prof int DEFAULT 101, _loja int DEFAULT 100
) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE _ini timestamptz;
BEGIN
  _ini := ((pg_temp.hoje() - _dias) + _hora + make_interval(secs => (_ficha % 50) * 60))
          AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments
    (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status)
  VALUES (pg_temp.id(_loja), pg_temp.id(_prof), pg_temp.id(_servico), pg_temp.id(_ficha),
          _ini, _ini + interval '20 seconds', _status);
END $f$;

-- ciclos próprios: 30 (atrasada), 20 (em dia), 60 (atrasada), 7 (mínimo)
SELECT pg_temp.visita(1001, d, '10:00') FROM unnest(ARRAY[120, 90]) AS d;
SELECT pg_temp.visita(1001, 60, '10:00', 'completed', 104, 102);
-- dois atendimentos no mesmo dia, num ciclo próprio: continua 3 visitas e 30 dias
SELECT pg_temp.visita(1001, 90, '10:05');
SELECT pg_temp.visita(1002, d, '11:00') FROM unnest(ARRAY[50, 30, 10]) AS d;
SELECT pg_temp.visita(1016, d, '12:00') FROM unnest(ARRAY[300, 240, 180]) AS d;
SELECT pg_temp.visita(1019, d, '13:00') FROM unnest(ARRAY[30, 29, 28]) AS d;
-- mediana de {7, 20, 30, 60} = 25: o padrão da loja A
-- uma visita às 23h (dia seguinte em UTC)
SELECT pg_temp.visita(1003, 100, '23:00');
-- duas visitas: padrão da loja
SELECT pg_temp.visita(1004, d, '14:00') FROM unnest(ARRAY[200, 190]) AS d;
SELECT pg_temp.visita(1005, 10, '15:00');
-- limite exato: 26 entra, 25 não
SELECT pg_temp.visita(1017, 26, '16:00');
SELECT pg_temp.visita(1018, 25, '16:00');
-- atrasada com horário marcado para a frente; e com horário ainda hoje
SELECT pg_temp.visita(1006, 100, '17:00');
SELECT pg_temp.visita(1006, -3, '17:00', 'confirmed');
SELECT pg_temp.visita(1020, 100, '17:30');
SELECT pg_temp.visita(1020, 0, '00:01', 'pending');
-- arquivada, revogou, revogou e voltou a aceitar, pedidos de exclusão
SELECT pg_temp.visita(n, 100, '18:00') FROM unnest(ARRAY[1007, 1008, 1009, 1010, 1011, 1012]) AS n;
-- três serviços no mesmo dia contam uma visita só
SELECT pg_temp.visita(1013, 100, h) FROM unnest(ARRAY['08:00', '08:10', '08:20']::time[]) AS h;
-- só falta e cancelamento: nunca veio
SELECT pg_temp.visita(1014, 100, '09:00', 'no_show');
SELECT pg_temp.visita(1014, 101, '09:00', 'canceled');
-- loja B, sem ninguém com 3 visitas: padrão 45
SELECT pg_temp.visita(2001, 46, '10:00', 'completed', 203, 201, 200);
SELECT pg_temp.visita(2002, 45, '11:00', 'completed', 203, 201, 200);

UPDATE public.clients SET archived_at = now() WHERE id = pg_temp.id(1007);
UPDATE public.clients SET auth_user_id = pg_temp.id(10) WHERE id = pg_temp.id(1010);
UPDATE public.clients SET auth_user_id = pg_temp.id(11) WHERE id = pg_temp.id(1011);
UPDATE public.clients SET user_id = pg_temp.id(12) WHERE id = pg_temp.id(1012);

INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, revoked_at, created_at)
VALUES
  (pg_temp.id(100), pg_temp.id(1008), 'marketing', 'termo', '1', 'accepted', now() - interval '9 days', NULL, now() - interval '9 days'),
  (pg_temp.id(100), pg_temp.id(1008), 'marketing', 'termo', '1', 'revoked', now() - interval '9 days', now() - interval '8 days', now() - interval '8 days'),
  (pg_temp.id(100), pg_temp.id(1009), 'marketing', 'termo', '1', 'revoked', NULL, now() - interval '8 days', now() - interval '8 days'),
  (pg_temp.id(100), pg_temp.id(1009), 'marketing', 'termo', '1', 'accepted', now() - interval '7 days', NULL, now() - interval '7 days'),
  -- revogação de OUTRO consentimento não tira da lista
  (pg_temp.id(100), pg_temp.id(1003), 'internal_photo', 'termo', '1', 'revoked', NULL, now(), now());

INSERT INTO public.whatsapp_conversations (id, shop_id, client_id, phone) VALUES
  (pg_temp.id(301), pg_temp.id(100), pg_temp.id(1001), '+5511999999901'),
  (pg_temp.id(302), pg_temp.id(100), NULL, '+5511900000003'),
  -- mesmo telefone em OUTRA loja: não pode aparecer
  (pg_temp.id(303), pg_temp.id(200), NULL, '+5511900000004'),
  -- conversa de OUTRA ficha que hoje tem o telefone da ficha 17
  (pg_temp.id(304), pg_temp.id(100), pg_temp.id(1002), '+5511900000017');
SET LOCAL session_replication_role = origin;

-- pedidos de exclusão como o servidor faz (service_role)
SET LOCAL ROLE service_role;
INSERT INTO public.account_deletion_requests (id, user_id, tipo) VALUES
  (pg_temp.id(401), pg_temp.id(10), 'pendente'),
  (pg_temp.id(402), pg_temp.id(11), 'pendente'),
  (pg_temp.id(403), pg_temp.id(12), 'imediata');
UPDATE public.account_deletion_requests SET status = 'cancelada', desistencia = 'por escrito'
 WHERE id = pg_temp.id(402);
RESET ROLE;
-- exclusão imediata concluída: a conta sai e a ficha perde o vínculo
DELETE FROM auth.users WHERE id = pg_temp.id(12);
UPDATE public.account_deletion_requests SET status = 'concluida', completed_at = now()
 WHERE id = pg_temp.id(403);
-- apagar o registro do pedido concluído não devolve a pessoa à lista
DELETE FROM public.account_deletion_requests WHERE id = pg_temp.id(403);
-- ficha ligada à conta DEPOIS do pedido ainda aberto
INSERT INTO public.account_deletion_requests (user_id, tipo) VALUES (pg_temp.id(13), 'pendente');
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(1021), pg_temp.id(100), 'Cliente 21', '+5511900000021', pg_temp.id(13));
SELECT pg_temp.visita(1021, 100, '19:00');
-- outra ficha ligada depois do pedido; desta vez a conta é apagada em seguida
INSERT INTO public.account_deletion_requests (id, user_id, tipo)
VALUES (pg_temp.id(404), pg_temp.id(14), 'imediata');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(1022), pg_temp.id(100), 'Cliente 22', '+5511900000022', pg_temp.id(14));
SELECT pg_temp.visita(1022, 100, '20:00');
SET LOCAL session_replication_role = origin;
DELETE FROM auth.users WHERE id = pg_temp.id(14);
UPDATE public.account_deletion_requests SET status = 'concluida', completed_at = now()
 WHERE id = pg_temp.id(404);
-- dois pedidos da mesma conta: cancelar o segundo não desfaz o primeiro
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(1023), pg_temp.id(100), 'Cliente 23', '+5511900000023', pg_temp.id(15));
SELECT pg_temp.visita(1023, 100, '21:00');
SET LOCAL session_replication_role = origin;
INSERT INTO public.account_deletion_requests (id, user_id, tipo)
VALUES (pg_temp.id(405), pg_temp.id(15), 'pendente');
UPDATE public.account_deletion_requests SET status = 'concluida', completed_at = now()
 WHERE id = pg_temp.id(405);
INSERT INTO public.account_deletion_requests (id, user_id, tipo)
VALUES (pg_temp.id(406), pg_temp.id(15), 'pendente');
UPDATE public.account_deletion_requests SET status = 'cancelada', desistencia = 'por escrito'
 WHERE id = pg_temp.id(406);

-- ---------------------------------------------------------------------------
-- a dona da loja A
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);

DO $lista$
DECLARE
  obtido int[];
  r record;
BEGIN
  SELECT array_agg(right(client_id::text, 4)::int ORDER BY right(client_id::text, 4)::int)
    INTO obtido FROM public.brizu_clientes_que_sumiram(pg_temp.id(100));
  IF obtido IS DISTINCT FROM ARRAY[1001, 1003, 1004, 1009, 1011, 1013, 1016, 1017, 1019] THEN
    RAISE EXCEPTION 'FALHOU: lista da loja A = %', obtido;
  END IF;

  SELECT * INTO r FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
   WHERE client_id = pg_temp.id(1001);
  IF (r.nome, r.telefone, r.visitas, r.dias_desde_ultima, r.dias_desde_primeira, r.ciclo_dias,
      r.ciclo_proprio, r.ultimo_servico, r.ultimo_profissional, r.conversa_id)
     IS DISTINCT FROM ('Cliente 1'::text, '+5511900000001'::text, 3, 60, 120, 30,
      true, 'Barba'::text, 'Rafa'::text, pg_temp.id(301)) THEN
    RAISE EXCEPTION 'FALHOU: ciclo próprio e último atendimento: %', row_to_json(r);
  END IF;

  SELECT * INTO r FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
   WHERE client_id = pg_temp.id(1003);
  IF (r.visitas, r.dias_desde_ultima, r.ciclo_dias, r.ciclo_proprio, r.conversa_id)
     IS DISTINCT FROM (1, 100, 25, false, pg_temp.id(302)) THEN
    RAISE EXCEPTION 'FALHOU: uma visita, padrão da loja, fuso e conversa pelo telefone: %', row_to_json(r);
  END IF;

  SELECT * INTO r FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
   WHERE client_id = pg_temp.id(1004);
  IF (r.visitas, r.ciclo_dias, r.ciclo_proprio, r.conversa_id)
     IS DISTINCT FROM (2, 25, false, NULL::uuid) THEN
    RAISE EXCEPTION 'FALHOU: duas visitas e conversa de outra loja: %', row_to_json(r);
  END IF;

  SELECT * INTO r FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
   WHERE client_id = pg_temp.id(1019);
  IF (r.ciclo_dias, r.ciclo_proprio) IS DISTINCT FROM (7, true) THEN
    RAISE EXCEPTION 'FALHOU: ciclo mínimo de 7 dias: %', row_to_json(r);
  END IF;

  IF (SELECT conversa_id FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
       WHERE client_id = pg_temp.id(1017)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: abriu a conversa de outra ficha pelo telefone';
  END IF;

  IF (SELECT visitas FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
       WHERE client_id = pg_temp.id(1013)) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: serviços do mesmo dia contaram como visitas separadas';
  END IF;
END $lista$;

-- paginação: de 2 em 2, mesma ordem da lista inteira, sem repetir nem pular
DO $paginas$
DECLARE
  inteira uuid[];
  em_paginas uuid[] := '{}';
  pagina record;
  _ultima date;
  _id uuid;
  n int;
  voltas int := 0;
BEGIN
  SELECT array_agg(client_id ORDER BY ultima_visita DESC, client_id)
    INTO inteira FROM public.brizu_clientes_que_sumiram(pg_temp.id(100));
  IF inteira IS DISTINCT FROM (
    SELECT array_agg(t.client_id) FROM public.brizu_clientes_que_sumiram(pg_temp.id(100)) t
  ) THEN
    RAISE EXCEPTION 'FALHOU: a função não devolve na ordem (última visita, ficha)';
  END IF;
  LOOP
    -- teto: cursor que não avança falha aqui em vez de girar para sempre
    voltas := voltas + 1;
    IF voltas > cardinality(inteira) + 1 THEN
      RAISE EXCEPTION 'FALHOU: a paginação não termina';
    END IF;
    n := 0;
    FOR pagina IN
      SELECT * FROM public.brizu_clientes_que_sumiram(pg_temp.id(100), _ultima, _id, 2)
    LOOP
      IF pagina.client_id = ANY (em_paginas) THEN
        RAISE EXCEPTION 'FALHOU: a paginação repetiu uma ficha';
      END IF;
      em_paginas := em_paginas || pagina.client_id;
      _ultima := pagina.ultima_visita;
      _id := pagina.client_id;
      n := n + 1;
    END LOOP;
    IF n > 2 THEN RAISE EXCEPTION 'FALHOU: página com % linhas', n; END IF;
    EXIT WHEN n = 0;
  END LOOP;
  IF em_paginas IS DISTINCT FROM inteira THEN
    RAISE EXCEPTION 'FALHOU: paginação % difere da lista %', em_paginas, inteira;
  END IF;
  IF (SELECT count(*) FROM public.brizu_clientes_que_sumiram(pg_temp.id(100), NULL, NULL, 0)) <> 1 THEN
    RAISE EXCEPTION 'FALHOU: limite abaixo de 1 não virou 1';
  END IF;
  BEGIN
    PERFORM * FROM public.brizu_clientes_que_sumiram(pg_temp.id(100), pg_temp.hoje(), NULL, 2);
    RAISE EXCEPTION 'FALHOU: cursor pela metade foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END $paginas$;

-- a gerente também lê
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(2))::text, true);
DO $gerente$
BEGIN
  IF (SELECT count(*) FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))) <> 9 THEN
    RAISE EXCEPTION 'FALHOU: a gerente não lê a lista';
  END IF;
END $gerente$;

-- quem não gerencia a loja
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(3))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'a recepção');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(4))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o profissional');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(5))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o super_admin da plataforma');
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'a sessão sem usuário');

-- a dona B: não lê a loja A; na dela vale o padrão de 45 dias
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(6))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'a dona de outra loja');
SELECT pg_temp.deve_recusar(NULL, 'quem não informou a loja');
DO $loja_b$
DECLARE obtido text;
BEGIN
  SELECT string_agg(right(client_id::text, 4) || ':' || ciclo_dias, ',')
    INTO obtido FROM public.brizu_clientes_que_sumiram(pg_temp.id(200));
  IF obtido IS DISTINCT FROM '2001:45' THEN
    RAISE EXCEPTION 'FALHOU: padrão de 45 dias na loja sem ciclo próprio: %', obtido;
  END IF;
END $loja_b$;

-- "não chamar mais": outra loja, recepção e ficha alheia não gravam
CREATE FUNCTION pg_temp.nao_grava(_loja uuid, _ficha uuid, quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    PERFORM public.brizu_nao_chamar_mais(_loja, _ficha);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION 'FALHOU: % gravou a revogação', quem;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.nao_grava(uuid, uuid, text) TO authenticated, anon;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(6))::text, true);
SELECT pg_temp.nao_grava(pg_temp.id(100), pg_temp.id(1001), 'a dona de outra loja');
SELECT pg_temp.nao_grava(pg_temp.id(200), pg_temp.id(1001), 'a dona de outra loja, pela loja dela,');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(3))::text, true);
SELECT pg_temp.nao_grava(pg_temp.id(100), pg_temp.id(1001), 'a recepção');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(5))::text, true);
SELECT pg_temp.nao_grava(pg_temp.id(100), pg_temp.id(1001), 'o super_admin da plataforma');
RESET ROLE;
DO $nada$
BEGIN
  IF EXISTS (SELECT 1 FROM public.client_consents WHERE client_id = pg_temp.id(1001)) THEN
    RAISE EXCEPTION 'FALHOU: sobrou registro de quem foi recusado';
  END IF;
END $nada$;

-- a gerente marca (duas vezes): um registro, com autor e data, e a pessoa sai
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(2))::text, true);
SELECT public.brizu_nao_chamar_mais(pg_temp.id(100), pg_temp.id(1001));
SELECT public.brizu_nao_chamar_mais(pg_temp.id(100), pg_temp.id(1001));
DO $saiu$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brizu_clientes_que_sumiram(pg_temp.id(100))
              WHERE client_id = pg_temp.id(1001)) THEN
    RAISE EXCEPTION 'FALHOU: quem pediu para não ser chamado continua na lista';
  END IF;
END $saiu$;
RESET ROLE;
DO $registro$
BEGIN
  IF (SELECT count(*) FROM public.client_consents
       WHERE client_id = pg_temp.id(1001) AND shop_id = pg_temp.id(100)
         AND consent_type = 'marketing' AND status = 'revoked'
         AND actor_user_id = pg_temp.id(2) AND revoked_at IS NOT NULL) <> 1
     OR (SELECT count(*) FROM public.client_consents WHERE client_id = pg_temp.id(1001)) <> 1 THEN
    RAISE EXCEPTION 'FALHOU: a revogação não ficou registrada uma vez, com autor e data';
  END IF;
  -- as campanhas leem o mesmo registro
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), now()) THEN
    RAISE EXCEPTION 'FALHOU: as campanhas ainda enxergam consentimento';
  END IF;
END $registro$;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o visitante sem conta');
SELECT pg_temp.nao_grava(pg_temp.id(100), pg_temp.id(1003), 'o visitante sem conta');
RESET ROLE;

DO $fechada$
BEGIN
  IF has_table_privilege('authenticated', 'private.brizu_fichas_com_pedido_de_exclusao', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'private.brizu_fichas_com_pedido_de_exclusao', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'FALHOU: a API alcança a marca de pedido de exclusão';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_clientes_que_sumiram(uuid,date,uuid,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_nao_chamar_mais(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: anon executa a lista ou a revogação';
  END IF;
END $fechada$;

SELECT 'OK: clientes que sumiram' AS resultado;
ROLLBACK;
