-- Desfaz 20261124003563. Primeiro volte o app, depois este SQL, e regere a ACL do corte. Desfaça a 20261124003564 antes.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('public.brizu_oferecer_novo_horario(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION '3563: desfaça a 20261124003564 antes';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3563: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.cancel_appointment(uuid,text)',
  $de$  -- durante a ausência, o sinal pago é da dona ou da sócia: a devolução passa por elas (20261124003563)
  if _equipe and private.brizu_de_ausente(_appointment_id)
     and private.brizu_sinal_do_atendimento(_appointment_id) = 'pago'
     and public.brizu_dona_da_loja(_shop, auth.uid()) is not true then
    return query select false, 'signal_owner_only'::text; return;
  end if;

$de$, '');

DROP FUNCTION public.brizu_horarios_da_ausencia(uuid);
DROP FUNCTION private.brizu_sinal_do_atendimento(uuid);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
