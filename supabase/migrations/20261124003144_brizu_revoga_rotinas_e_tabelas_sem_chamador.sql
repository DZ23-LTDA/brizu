-- Mais duas rotinas e seis tabelas expostas ao navegador sem chamador (continuação da 20261124003140 e da
-- 20261124003142, levantamento M10).
--
--   public.complete_barber_onboarding(uuid)             só é chamada por public.brizu_assistente_publicar, que é
--                                                       SECURITY DEFINER (executa como dono): o EXECUTE de
--                                                       authenticated é desnecessário.
--   public.beauty_team_has_dependencies(uuid, uuid[])   nenhuma função, política, view, gatilho ou código do app a
--                                                       usa (só quem a chamava, sync_beauty_onboarding_team, já foi
--                                                       apagada na 20261124003050).
--
-- Só REVOKE de PUBLIC, anon e authenticated; nada é apagado, o service_role mantém o que tinha. Junto, o registro
-- tests/unit/rotinas-expostas.json passa a exigir, no chamador "sql", um OBJETO de banco de verdade (função,
-- política, gatilho ou view que chama a rotina) em vez do nome solto no texto da migração.
--
-- Cinco tabelas com dado de cliente, sem NENHUM uso no app (nem em src, server, services ou scripts) e sem leitor
-- que dependa do privilégio de quem chama (conferido no banco: funções INVOKER, views com security_invoker,
-- políticas de outras tabelas e gatilhos; as funções que as leem são SECURITY DEFINER do dono):
--   coupon_redemptions, marketplace_leads, recovery_log, referrals (authenticated tinha SELECT, INSERT, UPDATE e
--   DELETE) e subscriptions (authenticated só tinha SELECT, por RLS). clientes_telefone_conciliacao FICA: a gestão a
--   lê de propósito pela API (política "Conciliação: gestão da loja lê", afirmada em tests/sql/telefone-canonico.sql e
--   conciliacao-das-fichas.sql); fechá-la é decisão do orquestrador.
-- REVOKE ALL de PUBLIC, anon e authenticated; o service_role e o dono ficam. O selo de assinante da agenda
-- continua: ele vem de public.brizu_clientes_com_clube, SECURITY DEFINER, que lê subscriptions como dono.
-- Desfazer: docs/deploy/rollback/20261124003144-desfaz-revoga-rotinas-e-tabelas-sem-chamador.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON FUNCTION public.complete_barber_onboarding(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.beauty_team_has_dependencies(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.coupon_redemptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_leads FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.recovery_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.referrals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.subscriptions FROM PUBLIC, anon, authenticated;

DO $prova$
DECLARE
  _f regprocedure;
  _achadas integer := 0;
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('complete_barber_onboarding', 'beauty_team_has_dependencies')
  LOOP
    _achadas := _achadas + 1;
    IF has_function_privilege('authenticated', _f, 'EXECUTE') OR has_function_privilege('anon', _f, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   WHERE p.oid = _f AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'ainda executável pelo navegador: %', _f;
    END IF;
  END LOOP;
  IF _achadas <> 2 THEN
    RAISE EXCEPTION 'esperadas 2 rotinas, achadas %', _achadas;
  END IF;
END $prova$;

DO $prova_tabelas$
DECLARE
  _t text;
  _ainda text := '';
BEGIN
  FOREACH _t IN ARRAY ARRAY['coupon_redemptions', 'marketplace_leads', 'recovery_log', 'referrals', 'subscriptions'] LOOP
    IF to_regclass('public.' || _t) IS NULL THEN
      RAISE EXCEPTION 'tabela public.% não existe', _t;
    END IF;
    IF has_any_column_privilege('authenticated', 'public.' || _t, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('authenticated', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER')
       OR has_any_column_privilege('anon', 'public.' || _t, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('anon', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER') THEN
      _ainda := _ainda || ' ' || _t;
    END IF;
    IF NOT (has_table_privilege('service_role', 'public.' || _t, 'SELECT')
            AND has_table_privilege('service_role', 'public.' || _t, 'INSERT')
            AND has_table_privilege('service_role', 'public.' || _t, 'UPDATE')
            AND has_table_privilege('service_role', 'public.' || _t, 'DELETE')) THEN
      RAISE EXCEPTION 'o service_role perdeu acesso a public.%', _t;
    END IF;
  END LOOP;
  IF _ainda <> '' THEN
    RAISE EXCEPTION 'tabelas ainda abertas ao navegador:%', _ainda;
  END IF;
END $prova_tabelas$;

COMMIT;
