-- Desfaz a 20261124003549 (trocar só o serviço). Primeiro o app volta, depois este arquivo.
-- As trocas já feitas ficam: o atendimento, a comanda e o clube seguem com o serviço novo, e o histórico continua contando.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.brizu_trocar_servico(uuid, uuid, uuid, boolean, boolean, text, jsonb);
DROP FUNCTION private.brizu_dinheiro_em_aberto(uuid);
DROP FUNCTION private.brizu_item_do_atendimento(uuid, uuid, numeric);

LOCK TABLE public.appointment_status_history IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                    WHERE c.conrelid = 'public.appointment_status_history'::regclass AND c.conname = 'appointment_status_history_evento_check');
BEGIN
  IF v_regra IS NULL OR strpos(v_regra, ', ''servico''::text') = 0 THEN
    RAISE EXCEPTION '3549: a regra de eventos do histórico não tem o que a 3549 somou: %', coalesce(v_regra, 'ausente');
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointment_status_history WHERE evento = 'servico') THEN
    RAISE NOTICE '3549: há troca de serviço no histórico; a lista de eventos fica como está';
    RETURN;
  END IF;
  ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
  EXECUTE 'ALTER TABLE public.appointment_status_history ADD CONSTRAINT appointment_status_history_evento_check '
    || replace(v_regra, ', ''servico''::text', '');
END $$;

COMMIT;
