-- Desfaz 20261124003527, DEPOIS do desfazer da 20261124003528. Primeiro volte o app, que chama brizu_previa_do_atraso e
-- brizu_avisar_atraso; depois este SQL, e regere a ACL do corte. As horas já mudadas e os bloqueios "Atraso" ficam como estão. O aviso
-- de atraso que ainda não saiu é encerrado: o app antigo não sabe entregá-lo, e o cliente precisa ser avisado pela equipe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_enfileirar_hora_nova()') IS NOT NULL THEN
    RAISE EXCEPTION '3527: desfaça a 20261124003529 antes';
  END IF;
  IF to_regprocedure('private.brizu_movido_pelo_atraso(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION '3527: desfaça a 20261124003528 antes';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3527: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

UPDATE public.outbox_events SET status = 'DEAD_LETTER', last_error = 'desfeita_20261124003527'
 WHERE channel = 'atraso' AND status = 'PENDING';

DROP FUNCTION public.brizu_anotar_aviso_do_atraso(jsonb, text);
DROP FUNCTION public.brizu_aviso_do_atraso(jsonb);
DROP FUNCTION public.brizu_avisar_atraso(uuid, integer, jsonb);
DROP FUNCTION public.brizu_previa_do_atraso(uuid, integer);

SELECT pg_temp.trocar('public.emit_appointment_event()',
  $de$  -- o atraso do profissional (20261124003527) tem o aviso dele, no canal 'atraso'
  IF coalesce(current_setting('brizu.atraso', true), '') <> 'on'
     AND NOT (TG_OP = 'INSERT'
          AND coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') = 'on') THEN$de$,
  $para$  IF NOT (TG_OP = 'INSERT'
          AND coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') = 'on') THEN$para$);

DROP FUNCTION private.brizu_lista_do_atraso(jsonb);
DROP FUNCTION private.brizu_recusa_do_atraso(uuid);
DROP FUNCTION private.brizu_conta_do_atraso(uuid, integer);
DROP FUNCTION private.brizu_tem_como_avisar(uuid);
DROP FUNCTION private.brizu_telefone_do_destinatario(uuid);
DROP TRIGGER brizu_atraso_termina ON public.appointments;
DROP FUNCTION private.brizu_atraso_termina();
DROP TABLE private.brizu_atrasos_do_horario;

DROP FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean, boolean);
CREATE FUNCTION public.brizu_definir_chaves_do_profissional(
  _shop_id uuid, _pausa boolean DEFAULT NULL, _folga boolean DEFAULT NULL, _atende_sem_hora boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_resposta jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  UPDATE public.shops AS s
     SET profissional_pausa = coalesce(_pausa, s.profissional_pausa),
         profissional_folga = coalesce(_folga, s.profissional_folga),
         profissional_atende_sem_hora = coalesce(_atende_sem_hora, s.profissional_atende_sem_hora)
   WHERE s.id = _shop_id
  RETURNING jsonb_build_object('ok', true, 'pausa', s.profissional_pausa, 'folga', s.profissional_folga,
                               'atende_sem_hora', s.profissional_atende_sem_hora) INTO v_resposta;
  RETURN coalesce(v_resposta, jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO'));
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean) IS
  'Liga e desliga o que o profissional faz sozinho. Só dona e sócia; vazio não muda. Código: SEM_PERMISSAO.';
REVOKE ALL ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean) TO authenticated;

SELECT pg_temp.trocar('private.brizu_chaves_do_profissional_pela_api()',
  $de$     AND (NEW.profissional_pausa, NEW.profissional_folga, NEW.profissional_atende_sem_hora, NEW.profissional_atraso)
         IS DISTINCT FROM (OLD.profissional_pausa, OLD.profissional_folga, OLD.profissional_atende_sem_hora, OLD.profissional_atraso) THEN$de$,
  $para$     AND (NEW.profissional_pausa, NEW.profissional_folga, NEW.profissional_atende_sem_hora)
         IS DISTINCT FROM (OLD.profissional_pausa, OLD.profissional_folga, OLD.profissional_atende_sem_hora) THEN$para$);
DROP TRIGGER brizu_chaves_do_profissional_pela_api ON public.shops;
CREATE TRIGGER brizu_chaves_do_profissional_pela_api
  BEFORE UPDATE OF profissional_pausa, profissional_folga, profissional_atende_sem_hora ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_chaves_do_profissional_pela_api();
ALTER TABLE public.shops DROP COLUMN profissional_atraso;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
