-- Rollback da 20261124003144: devolve o EXECUTE de authenticated às duas rotinas e os privilégios de
-- authenticated nas cinco tabelas (o que tinham). ATENÇÃO: reabre dado de cliente (cupom usado, lead, indicação,
-- assinatura) à API direta; só se uma tela depender disso.
-- Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) e volte as duas entradas do registro
-- tests/unit/rotinas-expostas.json (o teste exige chamador para toda rotina exposta).
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT EXECUTE ON FUNCTION public.complete_barber_onboarding(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.beauty_team_has_dependencies(uuid, uuid[]) TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.coupon_redemptions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_leads TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recovery_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.referrals TO authenticated;
GRANT SELECT ON TABLE public.subscriptions TO authenticated;

COMMIT;
