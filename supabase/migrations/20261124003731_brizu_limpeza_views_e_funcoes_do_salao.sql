-- 1.288 (1 de 2): sai o que sobrou do motor de salão e estética, que o CHECK shops_motor_brizu (000400) deixa sem efeito:
-- 4 views sempre vazias e 7 funções (8 objetos) já fora da API (003140, 003144) e sem chamador.
-- ENTRA POR ÚLTIMO, depois de todas as pilhas: refazer a busca de quem usa antes de publicar.
-- Desfazer: docs/deploy/rollback/20261124003731-desfaz-limpeza-views-e-funcoes.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

DROP VIEW public.beauty_marketplace_shop_stats;
DROP VIEW public.beauty_marketplace_shops;
DROP VIEW public.beauty_public_professionals;
DROP VIEW public.beauty_public_services;

DROP FUNCTION public.beauty_onboarding_readiness(uuid);
DROP FUNCTION public.complete_beauty_onboarding(uuid);
DROP FUNCTION public.beauty_team_has_dependencies(uuid, uuid[]);
DROP FUNCTION public.create_beauty_shop_with_owner(text, text, text);
DROP FUNCTION private.create_beauty_shop_with_owner(text, text, text);
DROP FUNCTION public.dz23_save_beauty_professional_profile(uuid, uuid, boolean, text, boolean, text, boolean, text, boolean, boolean, uuid[]);
DROP FUNCTION public.dz23_replace_professional_schedule(uuid, uuid, jsonb);
DROP FUNCTION public.dz23_can_manage_beauty_schedule(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
