-- Rollback da 20261124003416 (o profissional bloqueia a própria agenda).
-- Ordem OBRIGATÓRIA: primeiro volte o app, que chama as quatro rotinas; só então rode este SQL. Depois, regere a ACL do
-- corte (scripts/cutover/gerar-reconciliar-acl-funcoes.sql).
-- Os bloqueios já lançados FICAM, como lançamento da gestão: ninguém recebe cliente no horário que fechou por causa da
-- volta. O profissional deixa de removê-los; quem remove é a gestão.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_bloqueios_da_equipe_a_ver(uuid);
DROP FUNCTION public.brizu_desbloquear_minha_agenda(uuid);
DROP FUNCTION public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text);
DROP FUNCTION public.brizu_meus_marcados_no_periodo(uuid, timestamptz, timestamptz);

CREATE OR REPLACE FUNCTION private.brizu_bloqueio_pela_api()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN coalesce(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.reason ~* '^\s*gcal\s*:' THEN
      RAISE EXCEPTION 'bloqueio_do_google' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:'
     OR (TG_OP = 'UPDATE' AND OLD.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:') THEN
    RAISE EXCEPTION 'motivo_reservado' USING ERRCODE = '42501';
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.serie_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND (NEW.serie_id IS NOT NULL OR OLD.serie_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'ocorrencia_de_serie' USING ERRCODE = '42501';
  END IF;
  IF NEW.professional_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.professionals AS p
     WHERE p.id = NEW.professional_id AND p.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'profissional_de_outra_loja' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE public.barber_schedule_blocks DROP COLUMN pelo_profissional;

COMMIT;

NOTIFY pgrst, 'reload schema';
