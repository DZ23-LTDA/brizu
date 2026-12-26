-- Rollback da 20261124003360: devolve a leitura das conversas a qualquer membro da loja (profissional inclusive) e devolve as
-- políticas e os privilégios de platform_notifications (leitura e ALTERAÇÃO de qualquer coluna por membro). ATENÇÃO: reabre
-- telefone, nome e texto de mensagem ao profissional pela API; só se uma tela depender disso.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "whatsapp conversations staff read" ON public.whatsapp_conversations;
CREATE POLICY "whatsapp conversations members read" ON public.whatsapp_conversations
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, (SELECT auth.uid())));

DROP POLICY "whatsapp messages staff read" ON public.whatsapp_messages;
CREATE POLICY "whatsapp messages members read" ON public.whatsapp_messages
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, (SELECT auth.uid())));

DROP POLICY "super_admin read platform notifications" ON public.platform_notifications;
CREATE POLICY "shop members read source platform notifications" ON public.platform_notifications
  FOR SELECT TO authenticated
  USING (((source_shop_id IS NOT NULL) AND public.is_shop_member(source_shop_id, auth.uid())));
CREATE POLICY "shop members update source platform notifications" ON public.platform_notifications
  FOR UPDATE TO authenticated
  USING (((source_shop_id IS NOT NULL) AND public.is_shop_member(source_shop_id, auth.uid())))
  WITH CHECK (((source_shop_id IS NOT NULL) AND public.is_shop_member(source_shop_id, auth.uid())));
CREATE POLICY "super_admin manage platform notifications" ON public.platform_notifications
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.platform_notifications TO authenticated;

COMMIT;
