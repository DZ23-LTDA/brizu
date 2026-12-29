-- 3482 (item 1.223): o profissional só conclui o atendimento no dia dele ou depois, e a dona vê quem concluiu.
-- Antes, complete_appointment_with_consumption não olhava a data: concluir hoje o horário da semana que vem lançava a
-- comissão na hora, pronta para pagar. O dia é o do estabelecimento. Quem opera a agenda (dona, sócia, administração,
-- gerência e recepção) pode adiantar; a tela avisa antes.
--   * Histórico: a conclusão roda com a chave do servidor e aparecia "pelo sistema". Passa a mostrar quem está em
--     appointment_consumption_runs.recorded_by, inclusive no que já foi concluído. Sem esse registro, continua "pelo sistema".
--     Conclusão desfeita (20261124003540, item 1.279) apaga esse registro: vale quem ficou guardado na linha que a desfez.
--   * Comissões: a dona e a sócia veem quem concluiu, quando, e se houve chegada registrada. O profissional não recebe esses
--     campos.
-- Nenhum dado, assinatura ou permissão muda. As três funções são trocadas por trecho, sobre a versão que estiver no banco.
-- Desfazer: docs/deploy/rollback/20261124003482-desfaz-concluir-no-dia.sql
-- Prova: tests/sql/concluir-no-dia.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3482: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 1. O dia --------------------------------------------------------------------
SELECT pg_temp.trocar(
  'public.complete_appointment_with_consumption(uuid,uuid)',
  'SELECT a.id, a.shop_id, a.service_id, a.status::text AS status',
  'SELECT a.id, a.shop_id, a.service_id, a.status::text AS status, a.starts_at');

-- depois da repetição e da situação, antes do primeiro lançamento. IS NOT TRUE: dia desconhecido também recusa
SELECT pg_temp.trocar(
  'public.complete_appointment_with_consumption(uuid,uuid)',
  $de$    RAISE EXCEPTION 'invalid_appointment_state';
  END IF;
$de$,
  $para$    RAISE EXCEPTION 'invalid_appointment_state';
  END IF;
  -- 20261124003482: só quem opera a agenda conclui antes do dia do atendimento, no relógio do estabelecimento
  IF public.brizu_operador_da_agenda(v_appointment.shop_id, _recorded_by) IS NOT TRUE
     AND (private.brizu_dia_da_loja(v_appointment.shop_id, now())
          >= private.brizu_dia_da_loja(v_appointment.shop_id, v_appointment.starts_at)) IS NOT TRUE THEN
    RAISE EXCEPTION 'appointment_day_not_reached';
  END IF;
$para$);

-- 2. Quem concluiu, no histórico ----------------------------------------------
-- só na linha que a própria conclusão gravou: a primeira passagem para concluído a partir do registro
SELECT pg_temp.trocar(
  'public.brizu_historico_do_atendimento(uuid)',
  $de$        JOIN public.appointment_status_history h ON h.appointment_id = a.id
$de$,
  $para$        JOIN LATERAL (
          SELECT s.id, s.criado_em, s.evento, s.de, s.para, s.origem, s.motivo, s.detalhes,
                 coalesce(s.feito_por,
                   CASE WHEN s.evento = 'status' AND s.para = 'completed' THEN
                     coalesce(
                       (SELECT r.recorded_by FROM public.appointment_consumption_runs r
                         WHERE r.appointment_id = a.id AND r.completed_at <= s.criado_em
                           AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history x
                                            WHERE x.appointment_id = a.id AND x.evento = 'status' AND x.para = 'completed'
                                              AND x.criado_em >= r.completed_at AND (x.criado_em, x.id) < (s.criado_em, s.id))),
                       -- conclusão desfeita: o registro saiu, e quem concluiu ficou na linha que a desfez
                       (SELECT (d.detalhes ->> 'concluido_por')::uuid FROM public.appointment_status_history d
                         WHERE d.appointment_id = a.id AND d.origem = 'desfazer_conclusao'
                           AND (d.criado_em, d.id) > (s.criado_em, s.id)
                           AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history x
                                            WHERE x.appointment_id = a.id AND x.evento = 'status' AND x.para = 'completed'
                                              AND (x.criado_em, x.id) > (s.criado_em, s.id) AND (x.criado_em, x.id) < (d.criado_em, d.id))
                         ORDER BY d.criado_em, d.id LIMIT 1))
                   END) AS feito_por
            FROM public.appointment_status_history s
           WHERE s.appointment_id = a.id
        ) h ON true
$para$);

-- 3. Quem concluiu, na conferência da comissão ----------------------------------
-- _professional_id preenchido = quem pede é a dona ou a sócia (conferido acima, na própria função)
-- só o fecho: a 20261124003474 e a 20261124003532 acrescentam campos logo antes dele
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid,uuid,text,timestamptz,uuid,integer)',
  $de$               ) ORDER BY p.n)$de$,
  $para$               ) || CASE WHEN _professional_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
                 'concluido_por', CASE WHEN run.recorded_by IS NOT NULL
                   THEN coalesce(nullif(btrim(quem.full_name), ''), 'Equipe') END,
                 'concluido_em', to_char(run.completed_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'sem_chegada', ap.id IS NOT NULL AND ap.checked_in_at IS NULL) END
               ORDER BY p.n)$para$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid,uuid,text,timestamptz,uuid,integer)',
  $de$      LEFT JOIN public.service_packages sp ON sp.id = cp.package_id
$de$,
  $para$      LEFT JOIN public.service_packages sp ON sp.id = cp.package_id
      LEFT JOIN public.appointments ap ON ap.id = p.appointment_id
      LEFT JOIN public.appointment_consumption_runs run ON run.appointment_id = p.appointment_id
      LEFT JOIN public.profiles quem ON quem.id = run.recorded_by
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
