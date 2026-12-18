-- Duas decisões do orquestrador (G0 da varredura do banco, 15/12):
--
-- 1) A política de cancelamento nasce DESLIGADA. O padrão de
--    barber_cancellation_policies.enabled era true: uma linha criada sem dizer
--    enabled (a tela de Proteção de receita criava a política ao ser aberta)
--    ligava a taxa de 100% por falta e a janela de 24 h para remarcar sem a
--    dona escolher. Nenhuma taxa vale sem a dona escolher: o padrão passa a
--    false. Os outros padrões (24 h, 2 h, 50%, 100%) continuam como sugestão.
--    Só o DEFAULT muda: as linhas que já existem ficam como estão (nada foi ao
--    ar; no banco local não dá para separar as criadas pela visita das salvas).
--
-- 2) A recepção LÊ os lembretes e só a gestão edita (decisão de 02/12: a
--    recepção mantém os lembretes; rbac-matrix.ts libera /admin/lembretes).
--    A RLS só deixava a gestão ler, e a recepção via a tela vazia. A política de
--    leitura passa a ser a da equipe da loja (is_shop_staff: dona, membro
--    owner, admin, gerente e recepção); o profissional e o cliente continuam
--    sem ler. "gerencia le lembretes" (20261124002690) sai: a nova a contém,
--    inclusive no modo de leitura (sem a trava de plano). A escrita continua só
--    na política FOR ALL "managers manage reminders" (gestão e loja que aceita
--    escrita): a recepção não cria, não muda e não apaga.
--
-- Rollback: docs/deploy/rollback/20261124002710-desfaz-politica-desligada-e-recepcao-le-lembretes.sql
-- Prova: tests/sql/politica-desligada-e-recepcao-le-lembretes.sql (pela API) e a
-- matriz supabase/verificacoes/gerencia-sem-super-admin.sql.

ALTER TABLE public.barber_cancellation_policies ALTER COLUMN enabled SET DEFAULT false;

DROP POLICY IF EXISTS "gerencia le lembretes" ON public.appointment_reminders;
DROP POLICY IF EXISTS "equipe le lembretes" ON public.appointment_reminders;
CREATE POLICY "equipe le lembretes" ON public.appointment_reminders
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()));
