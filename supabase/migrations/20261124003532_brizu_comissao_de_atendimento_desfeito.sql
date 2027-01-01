-- 1.272: a comissão do atendimento comum acompanha a conclusão desfeita, e a dona vê quando o dinheiro voltou ao cliente.
--  1. Desfeita a conclusão, a pendente é cancelada com o motivo gravado. A paga não muda: fica marcada, e quem decide é a dona.
--     Vale para o atendimento comum e para a sessão de pacote (20261124003179), que já fazia o mesmo sem guardar o motivo.
--  2. Concluído de novo, volta a MESMA linha, com o valor de agora. Antes, a cancelada ficava cancelada: sem comissão nenhuma.
--  3. Devolver dinheiro ao cliente não muda comissão. A lista e a conta de pagar mostram à dona e à sócia o que já voltou.
-- Nenhuma tela desfaz conclusão hoje; quem consegue é o servidor. É a base do botão "Desfazer conclusão" (1.279).
-- Nada é preenchido no passado.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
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

ALTER TABLE public.commissions
  ADD COLUMN motivo_do_cancelamento text CHECK (motivo_do_cancelamento IN ('atendimento_desfeito'));
COMMENT ON COLUMN public.commissions.motivo_do_cancelamento IS
  'Por que a comissão está cancelada. Some quando ela volta a valer.';

-- a conta do que voltou ao cliente procura o pagamento pelo atendimento
CREATE INDEX customer_payments_atendimento_idx ON public.customer_payments (appointment_id) WHERE appointment_id IS NOT NULL;

-- quem reativa uma comissão (concluir de novo, sessão de pacote, pedido aceito) não precisa lembrar do motivo
CREATE FUNCTION private.brizu_motivo_do_cancelamento_some() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  NEW.motivo_do_cancelamento := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_motivo_do_cancelamento_some() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_motivo_do_cancelamento_some
  BEFORE UPDATE OF status ON public.commissions
  FOR EACH ROW WHEN (NEW.status <> 'canceled' AND NEW.motivo_do_cancelamento IS NOT NULL)
  EXECUTE FUNCTION private.brizu_motivo_do_cancelamento_some();

CREATE FUNCTION private.brizu_comissao_segue_o_atendimento() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- a comissão e as diferenças dela, sempre por ordem de id, como quem paga e quem corrige: sem impasse
  PERFORM 1 FROM public.commissions c
    WHERE c.appointment_id = NEW.id
       OR c.diferenca_de = (SELECT o.id FROM public.commissions o WHERE o.appointment_id = NEW.id)
    ORDER BY c.id FOR UPDATE;
  IF NEW.status = 'completed' THEN
    UPDATE public.commissions c SET desfeita_em = NULL WHERE c.appointment_id = NEW.id AND c.desfeita_em IS NOT NULL;
    RETURN NULL;
  END IF;
  UPDATE public.commissions c SET status = 'canceled', motivo_do_cancelamento = 'atendimento_desfeito'
   WHERE c.appointment_id = NEW.id AND c.status = 'pending';
  UPDATE public.commissions c SET desfeita_em = now()
   WHERE c.appointment_id = NEW.id AND c.status = 'paid' AND c.desfeita_em IS NULL;
  -- a diferença por pagar da paga saiu junto (zz_questionamento_segue_a_comissao): o motivo é o mesmo
  UPDATE public.commissions c SET motivo_do_cancelamento = 'atendimento_desfeito'
   WHERE c.diferenca_de = (SELECT o.id FROM public.commissions o WHERE o.appointment_id = NEW.id)
     AND c.status = 'canceled' AND c.desfeita_em IS NOT NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comissao_segue_o_atendimento() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_comissao_segue_o_atendimento() IS
  'Conclusão desfeita: cancela a comissão pendente, com o motivo, e marca a paga. Concluído de novo: tira a marca da paga.';
-- o nome decide a vez: depois de trg_appt_completed, que cria ou reativa, e antes dos zz_, que cuidam do pacote e dos pedidos
CREATE TRIGGER zy_comissao_segue_o_atendimento
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN ((NEW.status = 'completed') IS DISTINCT FROM (OLD.status = 'completed'))
  EXECUTE FUNCTION private.brizu_comissao_segue_o_atendimento();

SELECT pg_temp.trocar('public.on_appointment_completed()',
$de$NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;$de$,
$para$NEW.id, _commission, 'pending')
        -- concluído de novo: volta a mesma linha, com o valor e a data de agora. A paga e a pendente não são tocadas
        ON CONFLICT (appointment_id) DO UPDATE
          SET professional_id = excluded.professional_id, amount = excluded.amount, status = 'pending', paid_at = NULL,
              desfeita_em = NULL, created_at = now(),
              client_package_id = NULL, sessao_do_pacote = NULL, subscription_id = NULL, base_centavos = NULL, percentual = NULL
          WHERE commissions.status = 'canceled' AND commissions.motivo_do_cancelamento = 'atendimento_desfeito';$para$);

-- 3. o que voltou ao cliente ------------------------------------------------------
CREATE FUNCTION private.brizu_devolvido_da_comissao(_appointment_id uuid, _diferenca_de uuid) RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  -- a diferença não tem atendimento: vale o da comissão de origem
  WITH a AS (
    SELECT coalesce(_appointment_id, (SELECT o.appointment_id FROM public.commissions o WHERE o.id = _diferenca_de)) AS id
  )
  SELECT coalesce((SELECT sum(d.valor_cents)
                     FROM a
                     JOIN public.comandas k ON k.appointment_id = a.id AND k.status <> 'canceled'
                     JOIN private.brizu_devolucoes_de_balcao d ON d.comanda_id = k.id AND d.desfeita_em IS NULL), 0)::bigint
       + coalesce((SELECT sum(p.refunded_cents)
                     FROM a JOIN public.customer_payments p ON p.appointment_id = a.id AND p.provider <> 'LOCAL'), 0)::bigint
$$;
REVOKE ALL ON FUNCTION private.brizu_devolvido_da_comissao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_devolvido_da_comissao(uuid, uuid) IS
  'Centavos já devolvidos ao cliente no atendimento da comissão: no balcão, menos o desfeito, e no pagamento online. Só informa.';

SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$c.desfeita_em, c.diferenca_de,
$de$,
$para$c.desfeita_em, c.diferenca_de, c.motivo_do_cancelamento,
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$'desfeita', p.desfeita_em IS NOT NULL,
$de$,
$para$'desfeita', p.desfeita_em IS NOT NULL,
                 'cancelada_porque', p.motivo_do_cancelamento,
                 -- _professional_id preenchido = quem pede é a dona ou a sócia. O profissional não recebe esta conta
                 'devolvido_centavos', CASE WHEN _professional_id IS NOT NULL
                                            THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de) END,
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$AS pendentes_questionadas
$de$,
$para$AS pendentes_questionadas,
             count(*) FILTER (WHERE CASE WHEN c.status = 'pending'
                                         THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de) > 0 END)
               AS pendentes_com_devolucao
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$'pendentes_questionadas', r.pendentes_questionadas
$de$,
$para$'pendentes_questionadas', r.pendentes_questionadas,
                 'pendentes_com_devolucao', r.pendentes_com_devolucao
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
