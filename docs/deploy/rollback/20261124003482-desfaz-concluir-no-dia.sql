-- Desfaz 20261124003482. Primeiro o app. O profissional volta a concluir antes do dia, o histórico volta a dizer "pelo
-- sistema" e a lista de comissões deixa de dizer quem concluiu. Nenhum dado se perde.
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

SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid,uuid,text,timestamptz,uuid,integer)',
  $para$      LEFT JOIN public.service_packages sp ON sp.id = cp.package_id
      LEFT JOIN public.appointments ap ON ap.id = p.appointment_id
      LEFT JOIN public.appointment_consumption_runs run ON run.appointment_id = p.appointment_id
      LEFT JOIN public.profiles quem ON quem.id = run.recorded_by
$para$,
  $de$      LEFT JOIN public.service_packages sp ON sp.id = cp.package_id
$de$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid,uuid,text,timestamptz,uuid,integer)',
  $para$               ) || CASE WHEN _professional_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
                 'concluido_por', CASE WHEN run.recorded_by IS NOT NULL
                   THEN coalesce(nullif(btrim(quem.full_name), ''), 'Equipe') END,
                 'concluido_em', to_char(run.completed_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'sem_chegada', ap.id IS NOT NULL AND ap.checked_in_at IS NULL) END
               ORDER BY p.n)$para$,
  $de$               ) ORDER BY p.n)$de$);

SELECT pg_temp.trocar(
  'public.brizu_historico_do_atendimento(uuid)',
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
$para$,
  $de$        JOIN public.appointment_status_history h ON h.appointment_id = a.id
$de$);

SELECT pg_temp.trocar(
  'public.complete_appointment_with_consumption(uuid,uuid)',
  $para$    RAISE EXCEPTION 'invalid_appointment_state';
  END IF;
  -- 20261124003482: só quem opera a agenda conclui antes do dia do atendimento, no relógio do estabelecimento
  IF public.brizu_operador_da_agenda(v_appointment.shop_id, _recorded_by) IS NOT TRUE
     AND (private.brizu_dia_da_loja(v_appointment.shop_id, now())
          >= private.brizu_dia_da_loja(v_appointment.shop_id, v_appointment.starts_at)) IS NOT TRUE THEN
    RAISE EXCEPTION 'appointment_day_not_reached';
  END IF;
$para$,
  $de$    RAISE EXCEPTION 'invalid_appointment_state';
  END IF;
$de$);

SELECT pg_temp.trocar(
  'public.complete_appointment_with_consumption(uuid,uuid)',
  'SELECT a.id, a.shop_id, a.service_id, a.status::text AS status, a.starts_at',
  'SELECT a.id, a.shop_id, a.service_id, a.status::text AS status');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
