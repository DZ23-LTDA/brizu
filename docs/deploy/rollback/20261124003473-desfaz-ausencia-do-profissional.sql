-- Desfaz 20261124003473. Primeiro volte o app, que chama as rotinas; depois este SQL, e regere a ACL do corte. Os bloqueios "Ausente"
-- continuam na agenda, como bloqueios comuns. Os pedidos e o histórico das ausências são apagados.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3473: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_mudar_status_atendimento(uuid,text)',
  $de$  IF _status = 'no_show' AND private.brizu_de_ausente(_appointment_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_AUSENTE', 'status', _atual::text);
  END IF;
$de$, '');

DROP FUNCTION public.brizu_ausencia_para_avisar(uuid);
DROP FUNCTION public.brizu_horarios_de_ausentes(uuid[]);
DROP FUNCTION public.brizu_ausencias_do_estabelecimento(uuid);
DROP FUNCTION public.brizu_desfazer_ausencia(uuid);
DROP FUNCTION public.brizu_decidir_folga(uuid, boolean);
DROP FUNCTION public.brizu_pedir_folga(uuid, timestamptz, timestamptz, text);
DROP FUNCTION public.brizu_nao_vou_hoje(uuid, text);
DROP FUNCTION private.brizu_marcados_na_ausencia(uuid, timestamptz, timestamptz);
DROP FUNCTION private.brizu_fechar_por_ausencia(uuid, uuid, timestamptz, timestamptz);
DROP FUNCTION private.brizu_quem_na_ausencia(uuid);
DROP FUNCTION private.brizu_de_ausente(uuid);
DROP TABLE private.brizu_ausencias;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
