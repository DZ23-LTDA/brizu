-- Rollback da 20261124003332 (a fila de eventos é só do servidor).
-- ATENÇÃO: REABRE a falha A2 do R64: qualquer membro volta a pôr mensagem na fila do WhatsApp pela API e a ler telefone e
-- texto dos clientes nas três tabelas. Nenhuma versão do app precisa disso. Só em emergência.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE POLICY outbox_insert_tenant ON public.outbox_events FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY outbox_select_tenant ON public.outbox_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY outbox_update_tenant ON public.outbox_events FOR UPDATE TO authenticated USING ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid()))))))) WITH CHECK ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY domain_events_insert_tenant ON public.domain_events FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY domain_events_select_tenant ON public.domain_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY dead_letter_insert_tenant ON public.dead_letter_events FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY dead_letter_select_tenant ON public.dead_letter_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.outbox_events, public.domain_events, public.dead_letter_events
  TO authenticated;

COMMIT;
