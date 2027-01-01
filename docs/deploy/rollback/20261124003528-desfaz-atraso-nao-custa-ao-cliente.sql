-- Desfaz 20261124003528, ANTES da 20261124003527. As quatro funções voltam ao texto anterior: quem estiver com a hora mudada pelo
-- atraso volta à janela e à taxa normais. As faltas já dispensadas continuam dispensadas.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3528: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_gravar_evento_de_falta(uuid,numeric,integer,numeric,text)',
  $de$  -- o profissional atrasou e a hora mudou: a falta fica registrada, sem cobrança (20261124003528)
  IF private.brizu_movido_pelo_atraso(_apt.id) THEN
    _situacao := 'waived';
    _charge_amount := 0;
  END IF;
$de$, '');

SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  $de$     AND _horas < coalesce(_p.free_window_hours, 0)
     -- a janela não vale contra quem foi movido pelo atraso do profissional (20261124003528)
     AND NOT private.brizu_movido_pelo_atraso(_appointment_id) THEN$de$,
  $para$     AND _horas < coalesce(_p.free_window_hours, 0) THEN$para$);

SELECT pg_temp.trocar('private.brizu_motivo_para_nao_remarcar(uuid)',
  $de$  -- o atraso do profissional abre a janela e não gasta o limite do link (20261124003528)
  IF private.brizu_movido_pelo_atraso(_appointment_id) THEN
    RETURN NULL;
  END IF;
$de$, '');

SELECT pg_temp.trocar('public.politica_de_cancelamento_do_agendamento(uuid)',
  $de$  -- quem mudou a hora foi o atraso do profissional: desistir por causa dele não custa (20261124003528)
  IF private.brizu_movido_pelo_atraso(_appointment_id) OR _horas >= coalesce(_p.free_window_hours, 0) THEN$de$,
  $para$  IF _horas >= coalesce(_p.free_window_hours, 0) THEN$para$);

DROP FUNCTION private.brizu_movido_pelo_atraso(uuid);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
