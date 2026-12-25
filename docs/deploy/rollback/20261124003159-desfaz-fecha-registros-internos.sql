-- Rollback da 20261124003159: devolve as políticas de leitura por qualquer membro, os privilégios que authenticated tinha nas seis
-- tabelas de registro interno e a presença de whatsapp_message_logs na publicação supabase_realtime (o desenho do schema
-- inicial). ATENÇÃO: reabre à API direta o telefone, o nome e o trecho de mensagem do WhatsApp, o plano e os ids da assinatura, as
-- pilhas de erro do servidor e o consumo de IA (inclusive as linhas SEM loja, que qualquer conta autenticada passa a ler de novo);
-- só se uma tela depender disso.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE POLICY "Shop members can read their shop's AI usage" ON public.ai_usage_logs
  FOR SELECT TO authenticated
  USING (((shop_id IS NULL) OR public.is_shop_member(shop_id, auth.uid())));
CREATE POLICY intlogs_member_select ON public.integration_logs
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY intlogs_member_insert ON public.integration_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "audit_logs: members read" ON public.audit_logs
  FOR SELECT
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "error_logs admin read" ON public.error_logs
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role)
         OR ((shop_id IS NOT NULL) AND public.is_shop_member(shop_id, auth.uid())));
CREATE POLICY "shop members read wa logs" ON public.whatsapp_message_logs
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY whatsapp_audit_members_select ON public.whatsapp_audit_logs
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.integration_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.audit_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.error_logs TO authenticated;
GRANT SELECT ON TABLE public.whatsapp_message_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.whatsapp_audit_logs TO authenticated;

DO $realtime$
BEGIN
  -- só se a publicação existe (em ambiente sem realtime ela não existe e o ADD TABLE daria erro)
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'whatsapp_message_logs') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE ONLY public.whatsapp_message_logs;
  END IF;
END $realtime$;

COMMIT;
