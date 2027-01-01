-- Sai has_active_plan_any: lê public.asaas_subscriptions, tabela que nunca existiu aqui, e não tem chamador no app.
-- Para sem mudar nada se algum corpo de função ou política do banco ainda citar o nome.
-- Desfazer: docs/deploy/rollback/20261124003733-desfaz-sai-has-active-plan-any.sql
BEGIN;

DO $guarda$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE prosrc ~ '\mhas_active_plan_any\M')
     OR EXISTS (SELECT 1 FROM pg_policies WHERE coalesce(qual, '') || coalesce(with_check, '') ~ '\mhas_active_plan_any\M') THEN
    RAISE EXCEPTION 'has_active_plan_any ainda é citada no banco; nada mudou';
  END IF;
END
$guarda$;

DROP FUNCTION public.has_active_plan_any(uuid, text);

COMMIT;
