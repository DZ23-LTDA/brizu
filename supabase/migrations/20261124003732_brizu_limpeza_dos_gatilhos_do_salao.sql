-- 1.288 (2 de 2): saem os gatilhos do motor de salão e estética que rodavam a cada escrita de estabelecimento, serviço,
-- profissional e horário sem efeito algum para barbearia; as funções e as 3 tabelas de guarda deles; e a coluna
-- shop_onboarding_state.business_segments, que nada lê nem grava (só o gatilho dela a citava).
-- ENTRA POR ÚLTIMO, depois de todas as pilhas: refazer a busca de quem usa antes de publicar.
-- Desfazer: docs/deploy/rollback/20261124003732-desfaz-limpeza-dos-gatilhos.sql (a coluna volta vazia)

BEGIN;
SET LOCAL lock_timeout = '10s';

-- a coluna business_segments só sai sem área escolhida (NULL ou lista vazia): com alguma, nada muda e alguém decide o que fazer com ele
DO $guarda$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shop_onboarding_state WHERE cardinality(business_segments) > 0) THEN
    RAISE EXCEPTION 'shop_onboarding_state.business_segments tem valor gravado; a 003732 não apaga dado';
  END IF;
END
$guarda$;

DROP TRIGGER beauty_schedule_10_lock ON public.business_hours;
DROP TRIGGER beauty_schedule_10_lock ON public.shops;
DROP TRIGGER beauty_schedule_20_snapshot ON public.business_hours;
DROP TRIGGER beauty_schedule_20_snapshot ON public.shops;
DROP TRIGGER beauty_schedule_30_mark ON public.business_hours;
DROP TRIGGER beauty_schedule_30_mark ON public.shops;
DROP TRIGGER beauty_services_10_lock ON public.services;
DROP TRIGGER beauty_services_20_snapshot ON public.services;
DROP TRIGGER beauty_services_30_mark ON public.services;
DROP TRIGGER beauty_team_10_lock ON public.professional_services;
DROP TRIGGER beauty_team_10_lock ON public.professionals;
DROP TRIGGER beauty_team_20_snapshot ON public.professional_services;
DROP TRIGGER beauty_team_20_snapshot ON public.professionals;
DROP TRIGGER beauty_team_30_mark ON public.professional_services;
DROP TRIGGER beauty_team_30_mark ON public.professionals;
DROP TRIGGER protect_beauty_onboarding_completion ON public.shops;
DROP TRIGGER validate_beauty_business_segments ON public.shop_onboarding_state;

DROP FUNCTION public.guard_beauty_schedule_write();
DROP FUNCTION public.lock_beauty_services_write();
DROP FUNCTION public.lock_beauty_team_write();
DROP FUNCTION public.mark_beauty_services_write();
DROP FUNCTION public.mark_beauty_team_write();
DROP FUNCTION public.validate_beauty_schedule_snapshot();
DROP FUNCTION public.validate_beauty_services_snapshot();
DROP FUNCTION public.validate_beauty_team_snapshot();
DROP FUNCTION private.protect_beauty_onboarding_completion();
DROP FUNCTION public.validate_beauty_business_segments();
DROP FUNCTION public.latest_beauty_schedule_writer(uuid);
DROP FUNCTION public.latest_beauty_services_writer(uuid);
DROP FUNCTION public.latest_beauty_team_writer(uuid);

DROP TABLE public.beauty_schedule_write_guard;
DROP TABLE public.beauty_services_write_guard;
DROP TABLE public.beauty_team_write_guard;

ALTER TABLE public.shop_onboarding_state DROP COLUMN business_segments;

NOTIFY pgrst, 'reload schema';
COMMIT;
