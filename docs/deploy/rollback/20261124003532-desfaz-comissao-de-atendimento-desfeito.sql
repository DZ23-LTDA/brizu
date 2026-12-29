-- Desfaz 20261124003532. Primeiro o app. Rode ANTES dos da 20261124003516 e da 20261124003474.
-- As comissões ficam como estão; some só o motivo escrito nas canceladas. A que estiver cancelada continua cancelada se o
-- atendimento for concluído de novo, como antes. Não muda a ACL do corte.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3532: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$'pendentes_questionadas', r.pendentes_questionadas,
                 'pendentes_com_devolucao', r.pendentes_com_devolucao
$de$,
$para$'pendentes_questionadas', r.pendentes_questionadas
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$AS pendentes_questionadas,
             count(*) FILTER (WHERE CASE WHEN c.status = 'pending'
                                         THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de) > 0 END)
               AS pendentes_com_devolucao
$de$,
$para$AS pendentes_questionadas
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$'desfeita', p.desfeita_em IS NOT NULL,
                 'cancelada_porque', p.motivo_do_cancelamento,
                 -- _professional_id preenchido = quem pede é a dona ou a sócia. O profissional não recebe esta conta
                 'devolvido_centavos', CASE WHEN _professional_id IS NOT NULL
                                            THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de) END,
$de$,
$para$'desfeita', p.desfeita_em IS NOT NULL,
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$c.desfeita_em, c.diferenca_de, c.motivo_do_cancelamento,
$de$,
$para$c.desfeita_em, c.diferenca_de,
$para$);
SELECT pg_temp.trocar('public.on_appointment_completed()',
$de$NEW.id, _commission, 'pending')
        -- concluído de novo: volta a mesma linha, com o valor e a data de agora. A paga e a pendente não são tocadas
        ON CONFLICT (appointment_id) DO UPDATE
          SET professional_id = excluded.professional_id, amount = excluded.amount, status = 'pending', paid_at = NULL,
              desfeita_em = NULL, created_at = now(),
              client_package_id = NULL, sessao_do_pacote = NULL, subscription_id = NULL, base_centavos = NULL, percentual = NULL
          WHERE commissions.status = 'canceled' AND commissions.motivo_do_cancelamento = 'atendimento_desfeito';$de$,
$para$NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;$para$);

DROP TRIGGER zy_comissao_segue_o_atendimento ON public.appointments;
DROP FUNCTION private.brizu_comissao_segue_o_atendimento();
DROP TRIGGER brizu_motivo_do_cancelamento_some ON public.commissions;
DROP FUNCTION private.brizu_motivo_do_cancelamento_some();
DROP FUNCTION private.brizu_devolvido_da_comissao(uuid, uuid);
DROP INDEX public.customer_payments_atendimento_idx;
ALTER TABLE public.commissions DROP COLUMN motivo_do_cancelamento;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
