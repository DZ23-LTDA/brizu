-- Desfaz 20261124003704: as duas funções voltam a ficar fechadas ao navegador. Volte o app ANTES. Os horários já salvos
-- continuam guardados e valendo.
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION public.brizu_horarios_dos_profissionais(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text) FROM authenticated;

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para, em vez de apagar outra entrega
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.brizu_salvar_horario_do_profissional(uuid,jsonb,integer,text)',
  $de$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
    -- 3704: de trás para frente, ou com o intervalo fora do horário da pessoa
    SELECT jsonb_build_object('ok', false, 'code', t.motivo, 'weekday', (d ->> 'weekday')::int)
      INTO v_recusa
      FROM jsonb_array_elements(_dias) AS d
     CROSS JOIN LATERAL private.brizu_recusa_do_turno(v_loja, d) AS t(motivo)
     WHERE t.motivo IS NOT NULL
     ORDER BY d ->> 'weekday'
     LIMIT 1;
    IF v_recusa IS NOT NULL THEN
      RETURN v_recusa;
    END IF;
$de$,
  $para$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_horarios_dos_profissionais(uuid)',
  $de$jsonb_build_object('professional_id', p.id, 'nome', p.name, 'ativo', p.active, 'eu', coalesce(p.user_id = auth.uid(), false), 'proprio',$de$,
  $para$jsonb_build_object('professional_id', p.id, 'proprio',$para$);
COMMENT ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text) IS
  'Salva o horário próprio do profissional (sete dias) ou, com _dias nulo, volta ao do estabelecimento: dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, HORARIO, MUDOU, FICAM_DE_FORA.';
DROP FUNCTION private.brizu_recusa_do_turno(uuid, jsonb);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
