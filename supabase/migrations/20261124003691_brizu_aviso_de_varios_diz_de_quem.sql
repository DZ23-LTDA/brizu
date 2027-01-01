-- Item 1.199: o aviso único de vários horários cancelados (brizu_cancelar_do_numero) passa a levar o id de cada um, na mesma
-- ordem das datas, para a mensagem dizer de quem é cada horário. As datas continuam em "horarios", que a troca de fuso ajusta
-- (20261124003548); os ids não mudam com o fuso. Só troca de trecho; nenhum dado muda.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3691: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text)',
$de$'horarios', (SELECT jsonb_agg(b.starts_at ORDER BY b.starts_at)$de$,
$para$'horarios_ids', (SELECT jsonb_agg(b.id ORDER BY b.starts_at, b.id)
                                             FROM public.appointments b WHERE b.id = ANY (v_agora)),
                              'horarios', (SELECT jsonb_agg(b.starts_at ORDER BY b.starts_at, b.id)$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
