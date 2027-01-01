-- Rollback da 20261124003005: volta a política de leitura por qualquer membro da loja (a de 20261124001920) e
-- remove a função do histórico. Desfaça antes o código da seção "Histórico" do detalhe do atendimento.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_historico_do_atendimento(uuid);

DROP POLICY IF EXISTS "operadores leem historico de status" ON public.appointment_status_history;
DROP POLICY IF EXISTS "equipe le historico de status" ON public.appointment_status_history;
CREATE POLICY "equipe le historico de status" ON public.appointment_status_history
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, (SELECT auth.uid())));

COMMENT ON TABLE public.appointment_status_history IS
  'Histórico de status e check-in dos atendimentos (gatilho brizu_registra_historico_status). feito_por: auth.uid() ou o ator informado pela função; NULL = servidor/sistema. Só leitura para a equipe da loja.';

COMMIT;
