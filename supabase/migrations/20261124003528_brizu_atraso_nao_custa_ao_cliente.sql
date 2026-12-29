-- 3528 (item 1.267): o cliente movido pelo atraso do profissional não perde nada por isso.
--
-- Enquanto a hora é a que o atraso pôs (private.brizu_atrasos_do_horario, 20261124003527):
--  * a política de cancelamento responde 0%. É a mesma conta para a conta do cliente, o link e a Sofia;
--  * remarcar não olha a janela nem o limite do link. Vale uma vez: remarcado, a hora é outra e a regra normal volta;
--  * se a equipe marcar falta, o registro existe, mas a cobrança nasce dispensada e com valor zero.
-- Não muda: horário pago online continua sem cancelar pelo link, porque quem devolve o dinheiro é o estabelecimento.
-- Desfazer: docs/deploy/rollback/20261124003528-desfaz-atraso-nao-custa-ao-cliente.sql
-- Provas: tests/sql/estou-atrasado.sql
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

CREATE FUNCTION private.brizu_movido_pelo_atraso(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$ SELECT EXISTS (SELECT 1 FROM private.brizu_atrasos_do_horario AS t WHERE t.appointment_id = _appointment_id) $$;
COMMENT ON FUNCTION private.brizu_movido_pelo_atraso(uuid) IS
  'A hora do atendimento é a que o atraso do profissional pôs. Verdadeiro ou falso, nunca vazio.';
REVOKE ALL ON FUNCTION private.brizu_movido_pelo_atraso(uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.politica_de_cancelamento_do_agendamento(uuid)',
  $de$  IF _horas >= coalesce(_p.free_window_hours, 0) THEN$de$,
  $para$  -- quem mudou a hora foi o atraso do profissional: desistir por causa dele não custa (20261124003528)
  IF private.brizu_movido_pelo_atraso(_appointment_id) OR _horas >= coalesce(_p.free_window_hours, 0) THEN$para$);

SELECT pg_temp.trocar('private.brizu_motivo_para_nao_remarcar(uuid)',
  $de$  -- a janela da remarcação vale mesmo quando a loja não cobra taxa (é a do app)
$de$,
  $para$  -- o atraso do profissional abre a janela e não gasta o limite do link (20261124003528)
  IF private.brizu_movido_pelo_atraso(_appointment_id) THEN
    RETURN NULL;
  END IF;
  -- a janela da remarcação vale mesmo quando a loja não cobra taxa (é a do app)
$para$);

SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  $de$     AND _horas < coalesce(_p.free_window_hours, 0) THEN$de$,
  $para$     AND _horas < coalesce(_p.free_window_hours, 0)
     -- a janela não vale contra quem foi movido pelo atraso do profissional (20261124003528)
     AND NOT private.brizu_movido_pelo_atraso(_appointment_id) THEN$para$);

SELECT pg_temp.trocar('public.brizu_gravar_evento_de_falta(uuid,numeric,integer,numeric,text)',
  $de$  _charge_amount := round(greatest(round(_charge_amount * 100) - _retido, 0) / 100, 2);
$de$,
  $para$  _charge_amount := round(greatest(round(_charge_amount * 100) - _retido, 0) / 100, 2);
  -- o profissional atrasou e a hora mudou: a falta fica registrada, sem cobrança (20261124003528)
  IF private.brizu_movido_pelo_atraso(_apt.id) THEN
    _situacao := 'waived';
    _charge_amount := 0;
  END IF;
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
