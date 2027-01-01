-- Prova da migração 20261124001890 (dz23_start_whatsapp_campaign pela gestão).
-- A RPC é CHAMADA como recepção, gerente, dona, gerente de outra loja e anon,
-- e a prova confere o que ficou gravado:
--   * recepção: recusada (42501), sem destinatário nem mudança na campanha;
--   * gerente: dispara; entram na fila SÓ os clientes com consentimento de
--     marketing ATIVO (aceito, não revogado, não vencido) e com telefone (não em
--     branco); cada
--     destinatário ganha UM evento no outbox; a campanha fica 'queued' com o
--     total certo;
--   * repetir o disparo não duplica a lista nem o outbox;
--   * a dona também dispara; gerente de OUTRA loja é recusado;
--   * anon não executa a função; a ACL é só authenticated;
--   * RLS: recepção não lê, não cria, não altera e não apaga campanha nem lê
--     destinatário direto pela tabela; a gerente sim;
--   * consentimento revogado DEPOIS de entrar na lista: o destinatário
--     'pending' sem evento vira 'skipped' e não vai para o outbox;
--   * campanha concluída com zero destinatários recalcula quem consente agora;
--   * brizu_campanha_publico (20261124003630) conta o mesmo público do
--     disparo, separa quem recebeu divulgação há menos de 7 dias e é só da
--     gestão da loja.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- Cenário (como postgres): duas lojas criadas pela RPC de cadastro (plano em
-- teste, que libera campanha); na loja A, uma gerente e uma recepcionista; na
-- loja B, um gerente; na loja A, cinco clientes com consentimentos variados.
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-00000000f201', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-a-1890@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f202', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-b-1890@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f203', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-a-1890@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f204', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-a-1890@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f205', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-b-1890@teste.invalid', now(), now(), now());
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f201","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja A 1890', 'loja-a-1890', ARRAY['salao']) AS loja_a \gset
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f202","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja B 1890', 'loja-b-1890', ARRAY['salao']) AS loja_b \gset
RESET ROLE;

SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (:'loja_a', '00000000-0000-4000-8000-00000000f203', 'manager'),
  (:'loja_a', '00000000-0000-4000-8000-00000000f204', 'reception'),
  (:'loja_b', '00000000-0000-4000-8000-00000000f205', 'manager');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-00000000f210', :'loja_a', 'Com consentimento', '5511900001890'),
  ('00000000-0000-4000-8000-00000000f211', :'loja_a', 'Sem consentimento', '5511900001891'),
  ('00000000-0000-4000-8000-00000000f212', :'loja_a', 'Revogou', '5511900001892'),
  ('00000000-0000-4000-8000-00000000f213', :'loja_a', 'Venceu', '5511900001893'),
  ('00000000-0000-4000-8000-00000000f214', :'loja_a', 'Sem telefone', '  ');
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, revoked_at, expires_at, created_at, origem, actor_user_id) VALUES
  (:'loja_a', '00000000-0000-4000-8000-00000000f210', 'marketing', 'termo', '1', 'accepted', now() - interval '10 days', NULL, NULL, now() - interval '10 days', 'app', '00000000-0000-4000-8000-00000000f210'),
  (:'loja_a', '00000000-0000-4000-8000-00000000f212', 'marketing', 'termo', '1', 'accepted', now() - interval '10 days', NULL, NULL, now() - interval '10 days', 'app', '00000000-0000-4000-8000-00000000f212'),
  (:'loja_a', '00000000-0000-4000-8000-00000000f212', 'marketing', 'termo', '1', 'revoked', NULL, now() - interval '1 day', NULL, now() - interval '1 day', 'app', '00000000-0000-4000-8000-00000000f212'),
  (:'loja_a', '00000000-0000-4000-8000-00000000f213', 'marketing', 'termo', '1', 'accepted', now() - interval '40 days', NULL, now() - interval '1 day', now() - interval '40 days', 'app', '00000000-0000-4000-8000-00000000f213'),
  (:'loja_a', '00000000-0000-4000-8000-00000000f214', 'marketing', 'termo', '1', 'accepted', now() - interval '10 days', NULL, NULL, now() - interval '10 days', 'app', '00000000-0000-4000-8000-00000000f214');
-- cada aceite é da conta do próprio cliente, com o telefone da ficha confirmado
-- (a regra de envio confere isso; 20261124002800)
INSERT INTO auth.users (id, instance_id, aud, role, email, phone, phone_confirmed_at, created_at, updated_at)
SELECT c.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'conta-' || c.id || '@teste.invalid', '55' || private.brizu_cadastro_fone_nacional(c.phone),
       now(), now(), now()
  FROM public.clients c
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.id);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
SELECT u.id, 'phone', private.brizu_cadastro_fone_da_conta(u.phone)
  FROM public.clients c JOIN auth.users u ON u.id = c.id
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_da_conta(u.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p
                    WHERE p.user_id = u.id AND p.canal = 'phone');
UPDATE public.clients SET auth_user_id = id
 WHERE auth_user_id IS NULL
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = clients.id)
   AND id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted');
INSERT INTO public.whatsapp_campaigns (id, shop_id, name, message, status, created_by) VALUES
  ('00000000-0000-4000-8000-00000000f220', :'loja_a', 'Promo 1890', 'Oi', 'draft', '00000000-0000-4000-8000-00000000f201'),
  ('00000000-0000-4000-8000-00000000f221', :'loja_a', 'Promo dona 1890', 'Oi', 'draft', '00000000-0000-4000-8000-00000000f201'),
  ('00000000-0000-4000-8000-00000000f222', :'loja_a', 'Rascunho 1890', 'Oi', 'draft', '00000000-0000-4000-8000-00000000f201');
SET LOCAL session_replication_role = origin;

-- 0) ACL: só authenticated executa; anon não
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.dz23_start_whatsapp_campaign(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode executar dz23_start_whatsapp_campaign';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.dz23_start_whatsapp_campaign(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated tem de executar dz23_start_whatsapp_campaign';
  END IF;
END $$;

-- 0b) a contagem da confirmação: o mesmo público do disparo, só para a gestão
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
SELECT vao_receber || '|' || pulados_recentes AS publico FROM public.brizu_campanha_publico(:'loja_a') \gset
SELECT set_config('teste.loja_a', :'loja_a', true);
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f204","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM public.brizu_campanha_publico(current_setting('teste.loja_a')::uuid);
  RAISE EXCEPTION 'a recepção contou o público da campanha';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f205","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM public.brizu_campanha_publico(current_setting('teste.loja_a')::uuid);
  RAISE EXCEPTION 'o gerente de outra loja contou o público';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_campanha_publico(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode contar o público';
  END IF;
END $$;
SELECT CASE WHEN :'publico' = '1|0' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS publico_igual_ao_disparo;

-- 1) recepção: recusada, nada muda
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f204","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f220');
  RAISE EXCEPTION 'a recepção disparou a campanha';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT status FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f220') <> 'draft'
     OR EXISTS (SELECT 1 FROM public.whatsapp_campaign_recipients WHERE campaign_id = '00000000-0000-4000-8000-00000000f220') THEN
    RAISE EXCEPTION 'a recusa da recepção mexeu na campanha';
  END IF;
END $$;

-- 2) gerente de OUTRA loja: recusado
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f205","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f220');
  RAISE EXCEPTION 'o gerente de outra loja disparou a campanha';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
RESET ROLE;

-- 3) gerente da loja: dispara; só o cliente com consentimento ativo e telefone
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
SELECT queued_count AS fila1 FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f220') \gset
-- 4) repetir não duplica (idempotente)
SELECT queued_count AS fila2 FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f220') \gset
RESET ROLE;
SELECT :'fila1' AS fila1, :'fila2' AS fila2 \gset
DO $$
DECLARE v_dest text; v_outbox int; v_camp text;
BEGIN
  SELECT string_agg(client_id::text, ',' ORDER BY client_id) INTO v_dest
    FROM public.whatsapp_campaign_recipients WHERE campaign_id = '00000000-0000-4000-8000-00000000f220';
  IF v_dest IS DISTINCT FROM '00000000-0000-4000-8000-00000000f210' THEN
    RAISE EXCEPTION 'só o cliente com consentimento ativo e telefone entra na fila; entraram %', coalesce(v_dest, 'nenhum');
  END IF;
  SELECT count(*) INTO v_outbox FROM public.outbox_events o
    JOIN public.whatsapp_campaign_recipients r ON r.outbox_event_id = o.id
   WHERE r.campaign_id = '00000000-0000-4000-8000-00000000f220';
  IF v_outbox <> 1 THEN
    RAISE EXCEPTION 'cada destinatário tem UM evento no outbox; há %', v_outbox;
  END IF;
  IF (SELECT count(*) FROM public.domain_events
       WHERE aggregate_type = 'whatsapp_campaign_recipient'
         AND aggregate_id IN (SELECT id FROM public.whatsapp_campaign_recipients
                               WHERE campaign_id = '00000000-0000-4000-8000-00000000f220')) <> 1 THEN
    RAISE EXCEPTION 'repetir o disparo duplicou o evento do destinatário';
  END IF;
  SELECT status || '|' || total_recipients INTO v_camp
    FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f220';
  IF v_camp IS DISTINCT FROM 'queued|1' THEN
    RAISE EXCEPTION 'campanha devia ficar queued com 1 destinatário; ficou %', v_camp;
  END IF;
END $$;
SELECT CASE WHEN :'fila1' = '1' AND :'fila2' = '1' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS filas_iguais;

-- 5) a dona também dispara
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f201","role":"authenticated"}', true);
SELECT queued_count AS fila_dona FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f221') \gset
RESET ROLE;
SELECT CASE WHEN :'fila_dona' = '1' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS dona_dispara;

-- 5b) quem acabou de receber sai da contagem e aparece como pulado
SET LOCAL session_replication_role = replica;
UPDATE public.whatsapp_campaign_recipients SET status = 'sent', sent_at = now()
 WHERE campaign_id = '00000000-0000-4000-8000-00000000f221';
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT vao_receber || '|' || pulados_recentes AS publico_depois FROM public.brizu_campanha_publico(:'loja_a') \gset
RESET ROLE;
SELECT CASE WHEN :'publico_depois' = '0|1' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS recente_fica_fora;
SET LOCAL session_replication_role = replica;
UPDATE public.whatsapp_campaign_recipients SET status = 'pending', sent_at = NULL
 WHERE campaign_id = '00000000-0000-4000-8000-00000000f221';
SET LOCAL session_replication_role = origin;

-- 5c) quem a entrega barra não entra na contagem: número que saiu da conta
INSERT INTO private.brizu_ficha_numero (client_id, saiu_em) VALUES ('00000000-0000-4000-8000-00000000f210', now())
ON CONFLICT (client_id) DO UPDATE SET saiu_em = now(), confirmado_em = NULL;
SET LOCAL ROLE authenticated;
SELECT vao_receber || '|' || pulados_recentes AS publico_saiu FROM public.brizu_campanha_publico(:'loja_a') \gset
RESET ROLE;
SELECT CASE WHEN :'publico_saiu' = '0|0' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS numero_que_saiu_fica_fora;
DELETE FROM private.brizu_ficha_numero WHERE client_id = '00000000-0000-4000-8000-00000000f210';

-- 6) anon: sem privilégio
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
BEGIN
  PERFORM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f221');
  RAISE EXCEPTION 'anon executou dz23_start_whatsapp_campaign';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
RESET ROLE;

-- 7) RLS direto na tabela: recepção não vê nem mexe; gerente sim
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f204","role":"authenticated"}', true);
DO $$
DECLARE v int;
BEGIN
  IF (SELECT count(*) FROM public.whatsapp_campaigns) <> 0
     OR (SELECT count(*) FROM public.whatsapp_campaign_recipients) <> 0 THEN
    RAISE EXCEPTION 'a recepção lê campanha ou destinatário direto';
  END IF;
  UPDATE public.whatsapp_campaigns SET name = 'mexido' WHERE id = '00000000-0000-4000-8000-00000000f222';
  GET DIAGNOSTICS v = ROW_COUNT;
  IF v <> 0 THEN RAISE EXCEPTION 'a recepção alterou rascunho'; END IF;
  DELETE FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f222';
  GET DIAGNOSTICS v = ROW_COUNT;
  IF v <> 0 THEN RAISE EXCEPTION 'a recepção apagou rascunho'; END IF;
  BEGIN
    INSERT INTO public.whatsapp_campaigns (shop_id, name, message, status)
    SELECT shop_id, 'da recepção', 'Oi', 'draft' FROM public.shop_members
     WHERE user_id = '00000000-0000-4000-8000-00000000f204' LIMIT 1;
    RAISE EXCEPTION 'a recepção criou rascunho';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
DO $$
DECLARE v int;
BEGIN
  IF (SELECT count(*) FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f222') <> 1
     OR (SELECT count(*) FROM public.whatsapp_campaign_recipients) = 0 THEN
    RAISE EXCEPTION 'a gerente devia ler campanhas e destinatários da loja';
  END IF;
  UPDATE public.whatsapp_campaigns SET name = 'Rascunho editado' WHERE id = '00000000-0000-4000-8000-00000000f222';
  GET DIAGNOSTICS v = ROW_COUNT;
  IF v <> 1 THEN RAISE EXCEPTION 'a gerente devia editar o rascunho'; END IF;
END $$;
RESET ROLE;

-- 8) consentimento revogado DEPOIS de entrar na lista (destinatário 'pending'
-- ainda sem evento, como o deixaria um disparo interrompido): não vai ao outbox
SET LOCAL session_replication_role = replica;
INSERT INTO public.whatsapp_campaign_recipients (campaign_id, shop_id, client_id, phone, status)
VALUES ('00000000-0000-4000-8000-00000000f220', :'loja_a', '00000000-0000-4000-8000-00000000f212', '5511900001892', 'pending');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
SELECT 1 FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f220') \g /dev/null
RESET ROLE;
DO $$
DECLARE v text;
BEGIN
  SELECT status || '|' || coalesce(error, '') || '|' || (outbox_event_id IS NULL) INTO v
    FROM public.whatsapp_campaign_recipients
   WHERE campaign_id = '00000000-0000-4000-8000-00000000f220'
     AND client_id = '00000000-0000-4000-8000-00000000f212';
  IF v IS DISTINCT FROM 'skipped|sem_consentimento_de_marketing|true' THEN
    RAISE EXCEPTION 'quem revogou devia virar skipped sem evento; ficou %', v;
  END IF;
END $$;

-- 9) concluída com zero destinatários recalcula quando alguém passa a consentir
SET LOCAL session_replication_role = replica;
UPDATE public.client_consents SET status = 'revoked', revoked_at = now(), accepted_at = NULL
 WHERE client_id IN ('00000000-0000-4000-8000-00000000f210', '00000000-0000-4000-8000-00000000f214');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
SELECT queued_count AS fila_vazia FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f222') \gset
RESET ROLE;
SELECT CASE WHEN :'fila_vazia' = '0'
  AND (SELECT status FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f222') = 'completed'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS concluida_vazia;
SET LOCAL session_replication_role = replica;
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, created_at, origem, actor_user_id)
VALUES (:'loja_a', '00000000-0000-4000-8000-00000000f211', 'marketing', 'termo', '1', 'accepted', now(), now(), 'app', '00000000-0000-4000-8000-00000000f211');
-- cada aceite é da conta do próprio cliente, com o telefone da ficha confirmado
-- (a regra de envio confere isso; 20261124002800)
INSERT INTO auth.users (id, instance_id, aud, role, email, phone, phone_confirmed_at, created_at, updated_at)
SELECT c.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'conta-' || c.id || '@teste.invalid', '55' || private.brizu_cadastro_fone_nacional(c.phone),
       now(), now(), now()
  FROM public.clients c
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.id);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
SELECT u.id, 'phone', private.brizu_cadastro_fone_da_conta(u.phone)
  FROM public.clients c JOIN auth.users u ON u.id = c.id
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_da_conta(u.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p
                    WHERE p.user_id = u.id AND p.canal = 'phone');
UPDATE public.clients SET auth_user_id = id
 WHERE auth_user_id IS NULL
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = clients.id)
   AND id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f203","role":"authenticated"}', true);
SELECT queued_count AS fila_nova FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f222') \gset
RESET ROLE;
SELECT CASE WHEN :'fila_nova' = '1'
  AND (SELECT status FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f222') = 'queued'
  AND (SELECT string_agg(client_id::text, ',') FROM public.whatsapp_campaign_recipients
        WHERE campaign_id = '00000000-0000-4000-8000-00000000f222') = '00000000-0000-4000-8000-00000000f211'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS recalculou;

DO $$ BEGIN RAISE NOTICE 'disparo de campanha pela gestão OK'; END $$;
ROLLBACK;
