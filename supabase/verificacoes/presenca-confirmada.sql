-- F27-2 (20261124002530): confirmar presença respondendo ao lembrete.
BEGIN;
-- nada daqui pode segurar o banco
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'só roda no banco local';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $f$ SELECT ('00000000-0000-4000-b000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.fone(n int) RETURNS text LANGUAGE sql IMMUTABLE AS
  $f$ SELECT '55619' || lpad((80000000 + n)::text, 8, '0') $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.fone(int) TO authenticated, anon, service_role;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'presenca-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 2) n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Presença A', 'verif-presenca-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Presença B', 'verif-presenca-b', 'active', 'America/Sao_Paulo');

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'), (pg_temp.id(201), pg_temp.id(200), 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30), (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30);
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(1000 + n), pg_temp.id(100), 'Cliente ' || n, substr(pg_temp.fone(n), 3)
  FROM generate_series(1, 12) n;
-- o mesmo telefone da ficha 1 também é cliente da loja B
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(2001), pg_temp.id(200), 'Cliente B', substr(pg_temp.fone(1), 3));

-- horário daqui a _horas, com lembrete enviado há _lembrete horas (null = sem)
CREATE FUNCTION pg_temp.horario(
  _n int, _ficha int, _horas numeric, _lembrete numeric,
  _status public.appointment_status DEFAULT 'confirmed', _loja int DEFAULT 100
) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
     reminder_24h_sent_at)
  SELECT pg_temp.id(_n), pg_temp.id(_loja), pg_temp.id(_loja + 1), pg_temp.id(_loja + 3),
         pg_temp.id(_ficha), t, t + interval '20 seconds', _status,
         now() - make_interval(secs => (_lembrete * 3600)::double precision)
    FROM (SELECT now() + make_interval(secs => (_horas * 3600)::double precision
                                        + (_n % 1000) * 60) AS t) x;
$f$;

CREATE FUNCTION pg_temp.mensagem(_ficha int, _texto text, _horas_atras numeric,
  _direcao text DEFAULT 'outbound') RETURNS void LANGUAGE sql AS $f$
  WITH k AS (
    INSERT INTO public.whatsapp_conversations (shop_id, phone)
    VALUES (pg_temp.id(100), pg_temp.fone(_ficha - 1000))
    ON CONFLICT (shop_id, phone) DO UPDATE SET phone = EXCLUDED.phone
    RETURNING id
  )
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  SELECT k.id, pg_temp.id(100), _direcao, _texto,
         now() - make_interval(secs => (_horas_atras * 3600)::double precision)
    FROM k;
$f$;

-- 1: caso feliz (com o mesmo telefone na loja B)
SELECT pg_temp.horario(3001, 1001, 20, 4), pg_temp.horario(4001, 2001, 20, 4, 'confirmed', 200);
SELECT pg_temp.mensagem(1001, 'Olá! Lembrete: você tem horário na Presença A amanhã. Responda 1', 3.9);
-- 2: sem lembrete
SELECT pg_temp.horario(3002, 1002, 20, NULL);
-- 3: lembrete velho (49 h)
SELECT pg_temp.horario(3003, 1003, 20, 49);
-- 4: a loja falou de outra coisa depois do lembrete
SELECT pg_temp.horario(3004, 1004, 20, 4);
SELECT pg_temp.mensagem(1004, 'Temos promoção, quer saber? 1 sim 2 não', 1);
-- 5: a outra mensagem veio ANTES do lembrete, e o cliente escreveu depois: vale
SELECT pg_temp.horario(3005, 1005, 20, 4, 'pending');
SELECT pg_temp.mensagem(1005, 'Menu antigo', 6), pg_temp.mensagem(1005, 'oi', 1, 'inbound');
-- 6: dois horários lembrados: o mais próximo primeiro
SELECT pg_temp.horario(3006, 1006, 30, 4), pg_temp.horario(3007, 1006, 3, 2);
-- 7: cancelado e já passado não se confirmam
SELECT pg_temp.horario(3008, 1007, 20, 4, 'canceled'), pg_temp.horario(3009, 1007, -1, 4);
-- 8: telefone de ficha que não existe é o caso "nada"
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $confirma$
DECLARE r jsonb;
  alvo text;
BEGIN
  r := public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(1));
  IF r->>'resultado' <> 'confirmado' OR r->>'fuso' <> 'America/Sao_Paulo' OR r->>'inicio' IS NULL THEN
    RAISE EXCEPTION 'FALHOU: caso feliz = %', r;
  END IF;
  r := public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(1));
  IF r->>'resultado' <> 'ja_confirmado' THEN
    RAISE EXCEPTION 'FALHOU: repetir = %', r;
  END IF;
  FOR i IN 2..4 LOOP
    r := public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(i));
    IF r->>'resultado' <> 'nada' THEN
      RAISE EXCEPTION 'FALHOU: caso % deveria ser nada = %', i, r;
    END IF;
  END LOOP;
  IF public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(5))->>'resultado' <> 'confirmado' THEN
    RAISE EXCEPTION 'FALHOU: mensagem anterior ao lembrete bloqueou';
  END IF;
  FOREACH alvo IN ARRAY ARRAY[pg_temp.fone(7), pg_temp.fone(99), '123', '']
  LOOP
    r := public.brizu_confirmar_presenca(pg_temp.id(100), alvo);
    IF r->>'resultado' <> 'nada' THEN
      RAISE EXCEPTION 'FALHOU: % deveria ser nada = %', alvo, r;
    END IF;
  END LOOP;
  -- dois horários: confirma o mais próximo, e repetir não alcança o outro
  PERFORM public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(6));
  IF public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(6))->>'resultado' <> 'ja_confirmado' THEN
    RAISE EXCEPTION 'FALHOU: segunda resposta confirmou outro horário';
  END IF;
END $confirma$;
RESET ROLE;

DO $gravado$
DECLARE obtido int[];
BEGIN
  SELECT array_agg(right(id::text, 4)::int ORDER BY right(id::text, 4)::int) INTO obtido
    FROM public.appointments
   WHERE shop_id IN (pg_temp.id(100), pg_temp.id(200)) AND client_confirmed_at IS NOT NULL;
  IF obtido IS DISTINCT FROM ARRAY[3001, 3005, 3007] THEN
    RAISE EXCEPTION 'FALHOU: confirmados = %', obtido;
  END IF;
  IF (SELECT status FROM public.appointments WHERE id = pg_temp.id(3005)) <> 'pending' THEN
    RAISE EXCEPTION 'FALHOU: confirmar presença mudou o status da loja';
  END IF;
END $gravado$;

-- um lembrete novo (o de 2 h do outro horário) reabre para o segundo
UPDATE public.appointments SET client_confirmed_at = now() - interval '1 hour'
 WHERE id = pg_temp.id(3007);
UPDATE public.appointments SET reminder_2h_sent_at = now() WHERE id = pg_temp.id(3006);
SET LOCAL ROLE service_role;
DO $segundo$
BEGIN
  IF public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(6))->>'resultado' <> 'confirmado' THEN
    RAISE EXCEPTION 'FALHOU: o lembrete novo não reabriu';
  END IF;
END $segundo$;
RESET ROLE;

-- o lembrete novo do horário JÁ confirmado não autoriza confirmar o outro, mais
-- próximo, cujo lembrete é anterior à confirmação
SET LOCAL session_replication_role = replica;
SELECT pg_temp.horario(3010, 1008, 30, 2), pg_temp.horario(3011, 1008, 10, 3);
UPDATE public.appointments SET client_confirmed_at = now() - interval '1 hour',
       reminder_2h_sent_at = now() WHERE id = pg_temp.id(3010);
SET LOCAL session_replication_role = origin;
-- o aviso da confirmação saiu
SELECT pg_temp.mensagem(1008, 'Presença confirmada para sex, 18/12 às 13:00, obrigado!', 0.9);
-- confirmada há 2 min e o envio do aviso falhou
SET LOCAL session_replication_role = replica;
SELECT pg_temp.horario(3012, 1009, 20, 3);
UPDATE public.appointments SET client_confirmed_at = now() - interval '2 minutes'
 WHERE id = pg_temp.id(3012);
SET LOCAL session_replication_role = origin;
INSERT INTO public.whatsapp_conversations (shop_id, phone)
VALUES (pg_temp.id(100), pg_temp.fone(9)) ON CONFLICT DO NOTHING;
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
SELECT k.id, k.shop_id, 'outbound', 'Presença confirmada para x, obrigado!', 'failed',
       now() - interval '1 minute'
  FROM public.whatsapp_conversations k
 WHERE k.shop_id = pg_temp.id(100) AND k.phone = pg_temp.fone(9);
SET LOCAL ROLE service_role;
DO $reenvio$
DECLARE r jsonb;
BEGIN
  r := public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(8));
  IF r->>'resultado' <> 'ja_confirmado' THEN
    RAISE EXCEPTION 'FALHOU: lembrete de outro horário confirmou o mais próximo = %', r;
  END IF;
  r := public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(9));
  IF r->>'resultado' <> 'confirmado' OR r->>'inicio' IS NULL THEN
    RAISE EXCEPTION 'FALHOU: aviso perdido não foi reenviado = %', r;
  END IF;
END $reenvio$;
RESET ROLE;
SELECT pg_temp.mensagem(1009, 'Presença confirmada para x, obrigado!', 0);
SET LOCAL ROLE service_role;
DO $enviado$
BEGIN
  IF public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(9))->>'resultado' <> 'ja_confirmado' THEN
    RAISE EXCEPTION 'FALHOU: aviso já enviado saiu de novo';
  END IF;
END $enviado$;
RESET ROLE;

-- remarcar zera a presença
UPDATE public.appointments SET starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day'
 WHERE id = pg_temp.id(3001);
DO $remarcado$
BEGIN
  IF (SELECT client_confirmed_at FROM public.appointments WHERE id = pg_temp.id(3001)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: remarcar manteve a presença';
  END IF;
END $remarcado$;

-- a equipe não grava a presença pelo cliente, nem chama a função. Hoje ela nem
-- tem UPDATE na tabela; a permissão é dada aqui (desfeita no fim) para provar
-- que o gatilho segura sozinho se um dia ela voltar
GRANT UPDATE ON public.appointments TO authenticated;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $equipe$
BEGIN
  BEGIN
    UPDATE public.appointments SET client_confirmed_at = now() WHERE id = pg_temp.id(3002);
    RAISE EXCEPTION 'FALHOU: a equipe gravou a presença';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(2));
    RAISE EXCEPTION 'FALHOU: authenticated chamou a confirmação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $equipe$;
SET LOCAL ROLE anon;
DO $anonimo$
BEGIN
  BEGIN
    PERFORM public.brizu_confirmar_presenca(pg_temp.id(100), pg_temp.fone(2));
    RAISE EXCEPTION 'FALHOU: anônimo chamou a confirmação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonimo$;
RESET ROLE;

SELECT 'OK: presença confirmada';
ROLLBACK;
