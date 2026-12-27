-- F27-2 B1 (20261124002540): ver, confirmar e cancelar o horário pelo link.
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
  $f$ SELECT ('00000000-0000-4000-c000-' || lpad(n::text, 12, '0'))::uuid $f$;
-- o "token" do caso n, já em SHA-256
CREATE FUNCTION pg_temp.h(n int) RETURNS text LANGUAGE sql IMMUTABLE AS
  $f$ SELECT encode(sha256(convert_to('token-' || n, 'UTF8')), 'hex') $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.h(int) TO authenticated, anon, service_role;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'link-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 2) n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone, phone, address, city, state) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Link A', 'verif-link-a', 'active', 'America/Sao_Paulo',
   '61999990000', 'Rua 1', 'Brasília', 'DF'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Link B', 'verif-link-b', 'canceled', 'America/Sao_Paulo',
   NULL, NULL, NULL, NULL);
-- suspensa pela plataforma: só vencida, ela encerraria o que existe (20261124003389)
UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id(200);
INSERT INTO public.barber_cancellation_policies
  (shop_id, free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled)
VALUES (pg_temp.id(100), 24, 2, 50, 100, true);

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'), (pg_temp.id(201), pg_temp.id(200), 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30), (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30);
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(1000 + n), pg_temp.id(100), 'Segredo ' || n, '619700000' || lpad(n::text, 2, '0')
  FROM generate_series(1, 12) n;
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(2001), pg_temp.id(200), 'Segredo B', '61970009999');

-- horário n começa em _horas (dura 30 min)
CREATE FUNCTION pg_temp.horario(_n int, _horas numeric,
  _status public.appointment_status DEFAULT 'confirmed', _loja int DEFAULT 100,
  _ficha int DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(3000 + _n), pg_temp.id(_loja), pg_temp.id(_loja + 1), pg_temp.id(_loja + 3),
         pg_temp.id(coalesce(_ficha, 1000 + _n)), t, t + interval '30 minutes', _status, 50
    FROM (SELECT now() + make_interval(secs => (_horas * 3600 + _n * 3600)::double precision) AS t) x;
$f$;
-- horas somadas com o número do caso, para não sobrepor o mesmo profissional
SELECT pg_temp.horario(1, 72);            -- cancela
SELECT pg_temp.horario(2, 5);             -- dentro da janela com taxa
SELECT pg_temp.horario(3, 72);            -- pago online
SELECT pg_temp.horario(4, -4.2);          -- em andamento (começou há 12 min)
SELECT pg_temp.horario(5, -30);           -- já acabou
SELECT pg_temp.horario(6, 72, 'canceled');
SELECT pg_temp.horario(7, 72);            -- token revogado
SELECT pg_temp.horario(8, 72);            -- pago no balcão: cancela
SELECT pg_temp.horario(9, 72, 'pending');
SELECT pg_temp.horario(10, 72);           -- vence depois de o link existir
SELECT pg_temp.horario(11, 80);           -- cancelado pela loja depois do link
SELECT pg_temp.horario(12, 96);           -- recebe um pagamento (trava da linha)
SELECT pg_temp.horario(20, 90, 'confirmed', 200, 2001);
SET LOCAL session_replication_role = origin;

INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
VALUES (pg_temp.id(100), pg_temp.id(3003), 1000, 'PIX', 'WOOVI', 'PAID'),
       (pg_temp.id(100), pg_temp.id(3008), 1000, 'LOCAL', 'LOCAL', 'PAID'),
       (pg_temp.id(100), pg_temp.id(3001), 1000, 'PIX', 'WOOVI', 'EXPIRED'),
       -- devolvido por inteiro não prende o horário: o caso 1 segue cancelando
       (pg_temp.id(100), pg_temp.id(3001), 500, 'PIX', 'WOOVI', 'REFUNDED'),
       (pg_temp.id(100), pg_temp.id(3009), 700, 'PIX', 'WOOVI', 'CHARGEBACK');

-- pagamento novo prende o horário (é o que o faz esperar um cancelamento)
DO $pagamento$
DECLARE antes text := (SELECT xmax::text FROM public.appointments WHERE id = pg_temp.id(3012));
BEGIN
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
  VALUES (pg_temp.id(100), pg_temp.id(3012), 1000, 'PIX', 'WOOVI', 'PENDING');
  IF (SELECT xmax::text FROM public.appointments WHERE id = pg_temp.id(3012)) = antes THEN
    RAISE EXCEPTION 'FALHOU: o pagamento não prendeu o horário';
  END IF;
END $pagamento$;

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $criar$
BEGIN
  FOR i IN 1..11 LOOP
    PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3000 + i), pg_temp.h(i));
  END LOOP;
  -- segundo link do mesmo horário e o da loja suspensa
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3001), pg_temp.h(111));
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3020), pg_temp.h(20));
  IF public.brizu_criar_link_do_horario(pg_temp.id(3005), pg_temp.h(55))
     OR public.brizu_criar_link_do_horario(pg_temp.id(3006), pg_temp.h(66)) THEN
    RAISE EXCEPTION 'FALHOU: criou link de horário encerrado';
  END IF;
  BEGIN
    PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3001), 'token-em-texto');
    RAISE EXCEPTION 'FALHOU: aceitou hash que não é SHA-256';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $criar$;
RESET ROLE;
UPDATE private.brizu_links_do_horario SET revogado_em = now() WHERE token_hash = decode(pg_temp.h(7), 'hex');
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET starts_at = now() - interval '2 days',
       ends_at = now() - interval '2 days' + interval '30 minutes' WHERE id = pg_temp.id(3010);
UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id(3011);
SET LOCAL session_replication_role = origin;

UPDATE public.shops SET whatsapp = '61988880000' WHERE id = pg_temp.id(100);

SET LOCAL ROLE service_role;
DO $ver$
DECLARE r jsonb;
BEGIN
  r := public.brizu_horario_pelo_link(pg_temp.h(1));
  IF (r->>'loja', r->>'servico', r->>'profissional', r->>'telefone', r->>'whatsapp', r->>'nao_cancela', r->>'pode_confirmar')
     IS DISTINCT FROM ('Link A'::text, 'Corte'::text, 'Mateo'::text, '61999990000'::text, '61988880000'::text, NULL::text, 'true'::text) THEN
    RAISE EXCEPTION 'FALHOU: ver = %', r;
  END IF;
  IF r::text ~* 'segredo|6197000' THEN
    RAISE EXCEPTION 'FALHOU: a página recebeu dado da pessoa: %', r;
  END IF;
  -- errado, vencido, cancelado, revogado, lixo: a mesma resposta vazia
  IF public.brizu_horario_pelo_link(pg_temp.h(99)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(5)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(6)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(7)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(10)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(11)) IS NOT NULL
     OR public.brizu_horario_pelo_link('nada') IS NOT NULL
     OR public.brizu_horario_pelo_link(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: link inválido mostrou horário';
  END IF;
  IF public.brizu_horario_pelo_link(pg_temp.h(2))->>'nao_cancela' <> 'janela'
     OR public.brizu_horario_pelo_link(pg_temp.h(3))->>'nao_cancela' <> 'pago_online'
     OR public.brizu_horario_pelo_link(pg_temp.h(4))->>'nao_cancela' <> 'iniciado'
     OR public.brizu_horario_pelo_link(pg_temp.h(8))->>'nao_cancela' IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: motivos = %, %, %, %',
      public.brizu_horario_pelo_link(pg_temp.h(2))->>'nao_cancela',
      public.brizu_horario_pelo_link(pg_temp.h(3))->>'nao_cancela',
      public.brizu_horario_pelo_link(pg_temp.h(4))->>'nao_cancela',
      public.brizu_horario_pelo_link(pg_temp.h(8))->>'nao_cancela';
  END IF;
  -- o valor é o pago on-line que ainda vale: balcão não conta, contestado vale zero e tem aviso próprio
  IF (public.brizu_horario_pelo_link(pg_temp.h(3))->>'pago_online_centavos',
      public.brizu_horario_pelo_link(pg_temp.h(3))->>'em_contestacao',
      public.brizu_horario_pelo_link(pg_temp.h(8))->>'pago_online_centavos',
      public.brizu_horario_pelo_link(pg_temp.h(9))->>'pago_online_centavos',
      public.brizu_horario_pelo_link(pg_temp.h(9))->>'em_contestacao',
      public.brizu_horario_pelo_link(pg_temp.h(9))->>'nao_cancela',
      public.brizu_horario_pelo_link(pg_temp.h(9))->>'nao_remarca')
     IS DISTINCT FROM ('1000'::text, 'false'::text, '0'::text, '0'::text, 'true'::text,
                       'pago_online'::text, 'pago_online'::text) THEN
    RAISE EXCEPTION 'FALHOU: valor pago ou contestação = %, %',
      public.brizu_horario_pelo_link(pg_temp.h(3)), public.brizu_horario_pelo_link(pg_temp.h(9));
  END IF;
  IF public.brizu_link_cancelar(pg_temp.h(9)) <> 'pago_online' THEN
    RAISE EXCEPTION 'FALHOU: cancelou com pagamento contestado';
  END IF;
END $ver$;

DO $agir$
BEGIN
  IF NOT public.brizu_link_confirmar_presenca(pg_temp.h(9)) THEN
    RAISE EXCEPTION 'FALHOU: não confirmou';
  END IF;
  IF public.brizu_link_confirmar_presenca(pg_temp.h(4))
     OR public.brizu_link_confirmar_presenca(pg_temp.h(7)) THEN
    RAISE EXCEPTION 'FALHOU: confirmou o que não podia';
  END IF;
  IF public.brizu_link_cancelar(pg_temp.h(2)) <> 'janela'
     OR public.brizu_link_cancelar(pg_temp.h(3)) <> 'pago_online'
     OR public.brizu_link_cancelar(pg_temp.h(4)) <> 'iniciado'
     OR public.brizu_link_cancelar(pg_temp.h(7)) <> 'invalido'
     OR public.brizu_link_cancelar(pg_temp.h(99)) <> 'invalido' THEN
    RAISE EXCEPTION 'FALHOU: cancelou (ou respondeu errado) o que não podia';
  END IF;
  IF public.brizu_link_cancelar(pg_temp.h(1)) <> 'cancelado' THEN
    RAISE EXCEPTION 'FALHOU: não cancelou';
  END IF;
  -- usado: o mesmo link e o outro link do horário morrem
  IF public.brizu_link_cancelar(pg_temp.h(1)) <> 'invalido'
     OR public.brizu_horario_pelo_link(pg_temp.h(111)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o link sobreviveu ao uso';
  END IF;
END $agir$;
RESET ROLE;

DO $gravado$
BEGIN
  IF (SELECT (status::text, cancellation_reason, cancelled_at IS NOT NULL)
        FROM public.appointments WHERE id = pg_temp.id(3001))
     IS DISTINCT FROM ('canceled'::text, 'cliente_link'::text, true) THEN
    RAISE EXCEPTION 'FALHOU: cancelamento sem registro de quem';
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointments
              WHERE id IN (pg_temp.id(3002), pg_temp.id(3003), pg_temp.id(3004))
                AND status <> 'confirmed') THEN
    RAISE EXCEPTION 'FALHOU: horário protegido mudou de status';
  END IF;
  IF (SELECT (status::text, client_confirmed_at IS NOT NULL)
        FROM public.appointments WHERE id = pg_temp.id(3009)) IS DISTINCT FROM ('pending'::text, true) THEN
    RAISE EXCEPTION 'FALHOU: confirmar pelo link';
  END IF;
  -- o token em texto nunca está no banco
  IF EXISTS (SELECT 1 FROM private.brizu_links_do_horario l
              WHERE l.token_hash = convert_to('token-1', 'UTF8')) THEN
    RAISE EXCEPTION 'FALHOU: token guardado em claro';
  END IF;
END $gravado$;

-- a loja reabre o horário cancelado: o link usado continua morto
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id(3001);
SET LOCAL session_replication_role = origin;
DO $reaberto$
BEGIN
  IF public.brizu_horario_pelo_link(pg_temp.h(1)) IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(111)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o link usado voltou a valer';
  END IF;
END $reaberto$;

-- loja suspensa: não cancela pelo link
SET LOCAL ROLE service_role;
DO $recusa_b$
DECLARE r text := public.brizu_link_cancelar(pg_temp.h(20));
BEGIN
  IF r <> 'loja_indisponivel' THEN
    RAISE EXCEPTION 'FALHOU: loja suspensa gravou pelo link = %', r;
  END IF;
END $recusa_b$;
RESET ROLE;

-- pela API, só o servidor: logado e anônimo não chamam nem leem
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $logado$
DECLARE chamada text;
BEGIN
  FOREACH chamada IN ARRAY ARRAY[
    'SELECT public.brizu_criar_link_do_horario(pg_temp.id(3002), pg_temp.h(77))',
    'SELECT public.brizu_horario_pelo_link(pg_temp.h(2))',
    'SELECT public.brizu_link_confirmar_presenca(pg_temp.h(2))',
    'SELECT public.brizu_link_cancelar(pg_temp.h(2))',
    'SELECT count(*) FROM private.brizu_links_do_horario'
  ] LOOP
    BEGIN
      EXECUTE chamada;
      RAISE EXCEPTION 'FALHOU: authenticated executou %', chamada;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $logado$;
SET LOCAL ROLE anon;
DO $anonimo$
BEGIN
  BEGIN
    PERFORM public.brizu_link_cancelar(pg_temp.h(2));
    RAISE EXCEPTION 'FALHOU: anônimo cancelou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonimo$;
RESET ROLE;

-- horário cancelado não recebe cobrança online nova; o balcão continua podendo
DO $cancelado$
BEGIN
  BEGIN
    INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
    VALUES (pg_temp.id(100), pg_temp.id(3006), 1000, 'PIX', 'WOOVI', 'PENDING');
    RAISE EXCEPTION 'FALHOU: cobrou um horário cancelado';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
  VALUES (pg_temp.id(100), pg_temp.id(3006), 1000, 'LOCAL', 'LOCAL', 'PENDING');
END $cancelado$;

-- o código do link não fica guardado nas mensagens, por caminho nenhum
INSERT INTO public.whatsapp_conversations (id, shop_id, phone, last_message_preview)
VALUES (pg_temp.id(400), pg_temp.id(100), '5561900000001',
        'Ver: https://brizu.app/horario#t=SEGREDO_abc-123');
DO $previa$
BEGIN
  IF (SELECT last_message_preview FROM public.whatsapp_conversations WHERE id = pg_temp.id(400))
     <> 'Ver: https://brizu.app/horario#t=…' THEN
    RAISE EXCEPTION 'FALHOU: a prévia guardou o código';
  END IF;
END $previa$;
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
VALUES (pg_temp.id(400), pg_temp.id(100), 'outbound',
        'Ver: https://brizu.app/horario#t=SEGREDO_abc-123 ok e https://brizu.app/horario#t=OUTRO');
DO $entrada$
BEGIN
  IF (SELECT body FROM public.whatsapp_messages WHERE conversation_id = pg_temp.id(400))
     <> 'Ver: https://brizu.app/horario#t=… ok e https://brizu.app/horario#t=…' THEN
    RAISE EXCEPTION 'FALHOU: a mensagem nova guardou o código';
  END IF;
END $entrada$;
UPDATE public.whatsapp_messages SET body = body || ' /horario#t=DEPOIS'
 WHERE conversation_id = pg_temp.id(400);
INSERT INTO public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload)
SELECT m.shop_id, m.conversation_id, m.id, 'verif-link-1',
       jsonb_build_object('data', 'x https://brizu.app/horario#t=SEGREDO_abc-123 "y"')
  FROM public.whatsapp_messages m WHERE m.conversation_id = pg_temp.id(400);
DO $escondido$
BEGIN
  IF (SELECT payload::text FROM public.sofia_dispatch_outbox WHERE idempotency_key = 'verif-link-1') ~ 'SEGREDO' THEN
    RAISE EXCEPTION 'FALHOU: o código ficou na fila da Sofia';
  END IF;
  IF (SELECT body FROM public.whatsapp_messages WHERE conversation_id = pg_temp.id(400))
     <> 'Ver: https://brizu.app/horario#t=… ok e https://brizu.app/horario#t=… /horario#t=…'
     -- a mensagem nova vira a prévia (gatilho que já existia): sem o código
     OR (SELECT last_message_preview FROM public.whatsapp_conversations WHERE id = pg_temp.id(400))
     ~ 'SEGREDO|OUTRO|DEPOIS' THEN
    RAISE EXCEPTION 'FALHOU: o código do link ficou guardado';
  END IF;
END $escondido$;

-- o nome da rota não pode virar link de empresa
DO $reservado$
BEGIN
  BEGIN
    UPDATE public.shops SET slug = 'horario' WHERE id = pg_temp.id(100);
    RAISE EXCEPTION 'FALHOU: empresa pegou o link "horario"';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $reservado$;

-- rota pública: achar o horário não pode varrer a tabela (função VOLATILE solta
-- no WHERE roda uma vez por linha e ignora a chave)
DO $uma_vez$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc
              WHERE oid IN ('public.brizu_horario_pelo_link(text)'::regprocedure,
                            'public.brizu_link_confirmar_presenca(text)'::regprocedure)
                AND prosrc !~ 'a\.id = \(SELECT private\.brizu_horario_do_hash') THEN
    RAISE EXCEPTION 'FALHOU: a busca pelo link varre os horários';
  END IF;
END $uma_vez$;

SELECT 'OK: link do horário';
ROLLBACK;
