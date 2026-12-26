-- Rollback da 20261124003140 (revoga EXECUTE de authenticated em 18 rotinas sem chamador).
-- Devolve o GRANT EXECUTE a authenticated que elas tinham (o service_role não mudou, e anon e
-- PUBLIC já não tinham). Não depende da ordem do app: nenhum código chama estas rotinas.
-- Depois, REGERE a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit: o
-- reconciliar-acl-funcoes.sql desta versão já não concede authenticated a elas. Volte também
-- tests/unit/rotinas-expostas.json (o teste exige chamador para toda rotina exposta).
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT EXECUTE ON FUNCTION public.beauty_onboarding_readiness(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_beauty_onboarding(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_beauty_record_eye_service(uuid, uuid, uuid, text, uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_beauty_record_nail_extension(uuid, uuid, uuid, text, timestamp with time zone, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_beauty_record_nail_service(uuid, uuid, uuid, jsonb, timestamp with time zone, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_beauty_record_procedure(uuid, uuid, uuid, integer, uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_queue_whatsapp_message(uuid, uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_reconcile_whatsapp_campaign_delivery(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_record_cash_entry(uuid, uuid, text, integer, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_replace_professional_schedule(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_save_beauty_professional_profile(uuid, uuid, boolean, text, boolean, text, boolean, text, boolean, boolean, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_set_client_archived(uuid, uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_set_club_subscription_status(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_start_club_subscription(uuid, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_whatsapp_conversation_action(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamp with time zone, timestamp with time zone, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_refund(uuid, uuid, integer, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) TO authenticated;

COMMIT;
