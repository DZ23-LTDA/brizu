-- Rotinas expostas ao navegador que nenhum código chama (levantamento M10 de 24/12).
--
-- 18 rotinas de public tinham EXECUTE para `authenticated` (e as com recurso de
-- servidor, também para `service_role`) sem NENHUM chamador: nem o app (src,
-- server, services, scripts, tools, .github; nem por nome em variável, mapa ou
-- string), nem outra função, política ou gatilho das migrações. Quem tivesse o
-- token de uma conta podia chamá-las direto pela API REST. São, quase todas,
-- SECURITY DEFINER de recursos que ainda não têm tela (clube, fichas técnicas de
-- beleza, onboarding antigo, atendimento antigo do WhatsApp):
--
--   beauty_onboarding_readiness(uuid)            complete_beauty_onboarding(uuid)
--   dz23_beauty_record_eye_service(...)          dz23_beauty_record_nail_extension(...)
--   dz23_beauty_record_nail_service(...)         dz23_beauty_record_procedure(...)
--   dz23_queue_whatsapp_message(uuid,uuid,text,uuid)
--   dz23_reconcile_whatsapp_campaign_delivery(uuid,text,text,text)
--   dz23_record_cash_entry(...)                  dz23_replace_professional_schedule(uuid,uuid,jsonb)
--   dz23_save_beauty_professional_profile(...)   dz23_set_client_archived(uuid,uuid,boolean)
--   dz23_set_club_subscription_status(uuid,text) dz23_start_club_subscription(uuid,uuid,uuid)
--   dz23_whatsapp_conversation_action(uuid,uuid,text)
--   check_slot_conflict(uuid,uuid,timestamptz,timestamptz,uuid)   request_refund(uuid,uuid,integer,text,text)
--   create_shop_with_owner(text,text,text)
--
-- Esta migração SÓ TIRA a exposição: REVOKE EXECUTE de PUBLIC, anon e
-- authenticated. Nada é apagado (função apagada é a remoção mais cara de desfazer,
-- e algumas podem ganhar tela; apagar é decisão da dona depois da homologação).
-- O service_role mantém o que tinha. Quando uma tela voltar a usar uma delas, o
-- GRANT volta numa migração própria, com o chamador registrado em
-- tests/unit/rotinas-expostas.json (o teste tests/unit/rotinas-expostas.test.ts
-- reprova rotina exposta sem chamador).
--
-- Ficam de fora, de propósito: public.save_professional_with_services (tem o
-- REVOKE no lote do gatilho de professionals.user_id) e
-- public.brizu_definir_feriados_fechados (invoker; os testes de paridade com
-- brizu_definir_dias_fechados precisam executá-la como authenticated, com RLS).
--
-- Desfazer: docs/deploy/rollback/20261124003140-desfaz-revoga-rotinas-sem-chamador.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON FUNCTION public.beauty_onboarding_readiness(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_beauty_onboarding(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_beauty_record_eye_service(uuid, uuid, uuid, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_beauty_record_nail_extension(uuid, uuid, uuid, text, timestamp with time zone, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_beauty_record_nail_service(uuid, uuid, uuid, jsonb, timestamp with time zone, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_beauty_record_procedure(uuid, uuid, uuid, integer, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_queue_whatsapp_message(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_reconcile_whatsapp_campaign_delivery(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_record_cash_entry(uuid, uuid, text, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_replace_professional_schedule(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_save_beauty_professional_profile(uuid, uuid, boolean, text, boolean, text, boolean, text, boolean, boolean, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_set_client_archived(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_set_club_subscription_status(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_start_club_subscription(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_whatsapp_conversation_action(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamp with time zone, timestamp with time zone, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_refund(uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_shop_with_owner(text, text, text) FROM PUBLIC, anon, authenticated;

-- Falha fechada: se qualquer uma ainda executável por authenticated, anon ou PUBLIC,
-- a transação volta inteira.
DO $prova$
DECLARE
  _f regprocedure;
  _ainda text := '';
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'beauty_onboarding_readiness', 'complete_beauty_onboarding',
         'dz23_beauty_record_eye_service', 'dz23_beauty_record_nail_extension',
         'dz23_beauty_record_nail_service', 'dz23_beauty_record_procedure',
         'dz23_queue_whatsapp_message', 'dz23_reconcile_whatsapp_campaign_delivery',
         'dz23_record_cash_entry', 'dz23_replace_professional_schedule',
         'dz23_save_beauty_professional_profile', 'dz23_set_client_archived',
         'dz23_set_club_subscription_status', 'dz23_start_club_subscription',
         'dz23_whatsapp_conversation_action',
         'check_slot_conflict', 'request_refund', 'create_shop_with_owner')
  LOOP
    IF has_function_privilege('authenticated', _f, 'EXECUTE')
       OR has_function_privilege('anon', _f, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   WHERE p.oid = _f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      _ainda := _ainda || ' ' || _f::text;
    END IF;
  END LOOP;
  IF _ainda <> '' THEN
    RAISE EXCEPTION 'rotinas ainda executáveis por authenticated, anon ou PUBLIC:%', _ainda;
  END IF;
END $prova$;

COMMIT;
