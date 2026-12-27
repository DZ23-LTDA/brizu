-- Verificação do SAIR no WhatsApp (F27-9, migração 20261124002860).
-- Roda numa transação e DESFAZ tudo. Só em banco local, como supabase_admin.
--
-- Prova: todas as fichas do número NA loja são revogadas, as de outra loja e as
-- de outro número não; repetir não duplica; a campanha deixa de enviar; só o
-- servidor chama; e o "1" do lembrete continua valendo depois do SAIR.
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS
  $f$ SELECT ('00000000-0000-4000-9860-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.sair(_loja int, _fone text) RETURNS text LANGUAGE sql AS
  $f$ SELECT public.brizu_sair_das_ofertas(pg_temp.id(_loja), _fone) ->> 'resultado' $f$;
CREATE FUNCTION pg_temp.situacao(_ficha int) RETURNS text LANGUAGE sql AS
  $f$ SELECT string_agg(status || '/' || coalesce(origem, '-'), ' ' ORDER BY created_at, id)
        FROM public.client_consents WHERE client_id = pg_temp.id(_ficha) $f$;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'sair-' || n || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[1, 2, 10]) AS n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Sair A', 'verif-sair-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Sair B', 'verif-sair-b', 'active', 'America/Sao_Paulo');

-- cliente 10 com conta e telefone confirmado, com aceite pelo app na loja A
UPDATE auth.users SET phone = '5561990000010', phone_confirmed_at = now() WHERE id = pg_temp.id(10);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
VALUES (pg_temp.id(10), 'phone', '61990000010');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(1001), pg_temp.id(100), 'Dez', '(61) 99000-0010', pg_temp.id(10)),
  (pg_temp.id(1002), pg_temp.id(100), 'Outro número', '61990000022', NULL),
  (pg_temp.id(1003), pg_temp.id(100), 'Com nono', '61990000033', NULL),
  (pg_temp.id(2001), pg_temp.id(200), 'Dez na B', '61990000010', NULL);
-- ficha antiga com o celular sem o nono dígito: hoje o banco não aceita gravar
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(1004), pg_temp.id(100), 'Sem nono', '6190000044');
SET LOCAL session_replication_role = origin;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(10))::text, true);
SET LOCAL ROLE authenticated;
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true);

DO $sair$
BEGIN
  IF NOT private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: o cenário não começou aceito';
  END IF;
  IF pg_temp.sair(100, '5561990000010') <> 'registrado' THEN
    RAISE EXCEPTION 'FALHOU: o pedido não foi registrado';
  END IF;
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: a campanha ainda envia para quem pediu para sair';
  END IF;
  IF pg_temp.situacao(1001) <> 'accepted/app revoked/whatsapp' THEN
    RAISE EXCEPTION 'FALHOU: histórico: %', pg_temp.situacao(1001);
  END IF;
  -- repetir não duplica
  IF pg_temp.sair(100, '5561990000010') <> 'ja_fora' OR pg_temp.situacao(1001) <> 'accepted/app revoked/whatsapp' THEN
    RAISE EXCEPTION 'FALHOU: repetir duplicou';
  END IF;
  -- outra loja e outro número intocados
  IF pg_temp.situacao(2001) IS NOT NULL OR pg_temp.situacao(1002) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: revogou fora da loja ou do número';
  END IF;
  -- ficha sem consentimento anterior também fica marcada (sai de "Clientes que sumiram")
  IF pg_temp.sair(100, '5561990000022') <> 'registrado' OR pg_temp.situacao(1002) <> 'revoked/whatsapp' THEN
    RAISE EXCEPTION 'FALHOU: ficha sem aceite anterior';
  END IF;
  -- o número chega sem o nono dígito e a ficha o tem (e o contrário)
  IF pg_temp.sair(100, '556190000033') <> 'registrado' OR pg_temp.situacao(1003) <> 'revoked/whatsapp' THEN
    RAISE EXCEPTION 'FALHOU: número sem o nono dígito não casou';
  END IF;
  IF pg_temp.sair(100, '5561990000044') <> 'registrado' OR pg_temp.situacao(1004) <> 'revoked/whatsapp' THEN
    RAISE EXCEPTION 'FALHOU: ficha sem o nono dígito não casou';
  END IF;
  IF pg_temp.sair(100, '5561911112222') <> 'sem_ficha' THEN
    RAISE EXCEPTION 'FALHOU: número sem ficha';
  END IF;
END $sair$;

DO $fechada$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_sair_das_ofertas(uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_sair_das_ofertas(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: a API alcança o SAIR';
  END IF;
END $fechada$;

-- o "1" depois do SAIR: lembrete, SAIR respondido e o "1" ainda confirma
SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES (pg_temp.id(101), pg_temp.id(100), 'Mateo');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes)
VALUES (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30);
INSERT INTO public.appointments
  (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, reminder_24h_sent_at)
VALUES (pg_temp.id(300), pg_temp.id(100), pg_temp.id(101), pg_temp.id(103), pg_temp.id(1001),
        now() + interval '20 hours', now() + interval '20 hours 30 minutes', 'confirmed',
        now() - interval '2 hours');
INSERT INTO public.whatsapp_conversations (id, shop_id, phone)
VALUES (pg_temp.id(400), pg_temp.id(100), '5561990000010');
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
VALUES (pg_temp.id(400), pg_temp.id(100), 'outbound',
        'Pronto. Sair A não vai mais te mandar ofertas. Os avisos dos seus horários continuam.',
        'sent', now() - interval '1 hour');
SET LOCAL session_replication_role = origin;
DO $um$
BEGIN
  IF public.brizu_confirmar_presenca(pg_temp.id(100), '5561990000010') ->> 'resultado' <> 'confirmado' THEN
    RAISE EXCEPTION 'FALHOU: a confirmação do SAIR engoliu o "1" do lembrete';
  END IF;
END $um$;

SELECT 'OK: sair no whatsapp' AS resultado;
ROLLBACK;
