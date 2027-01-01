-- Desfaz 20261124003564. Primeiro volte o app, depois este SQL, e regere a ACL do corte. Os avisos que ainda esperam são apagados.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3564: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('private.brizu_enfileirar_hora_nova()',
  $de$  IF private.brizu_ausencia_na_hora((NEW.detalhes -> 'de' ->> 'professional_id')::uuid, v_sabia) IS NOT NULL THEN
    RETURN NULL;
  END IF;
$de$, '');

CREATE OR REPLACE FUNCTION private.brizu_movido_pelo_atraso(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$ SELECT EXISTS (SELECT 1 FROM private.brizu_atrasos_do_horario AS t WHERE t.appointment_id = _appointment_id) $$;
COMMENT ON FUNCTION private.brizu_movido_pelo_atraso(uuid) IS
  'A hora do atendimento é a que o atraso do profissional pôs. Verdadeiro ou falso, nunca vazio.';

DROP TRIGGER trg_z_brizu_cancelado_da_ausencia ON public.appointments;
DROP TRIGGER brizu_enfileirar_aviso_da_ausencia ON public.appointment_status_history;
DELETE FROM public.outbox_events WHERE channel = 'ausencia' AND status = 'PENDING';
DROP FUNCTION public.brizu_aviso_ao_cliente_da_ausencia(uuid, uuid[]);
DROP FUNCTION public.brizu_oferecer_novo_horario(uuid);
DROP FUNCTION private.brizu_enfileirar_cancelado_da_ausencia();
DROP FUNCTION private.brizu_enfileirar_aviso_da_ausencia();
DROP FUNCTION private.brizu_juntar_ao_aviso_da_ausencia(uuid, uuid, boolean);
DROP FUNCTION private.brizu_ausencia_na_hora(uuid, timestamptz);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
