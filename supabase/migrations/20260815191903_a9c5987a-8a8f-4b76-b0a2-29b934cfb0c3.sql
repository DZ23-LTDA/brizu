CREATE INDEX IF NOT EXISTS idx_no_show_rules_shop_id ON public.no_show_rules(shop_id);
CREATE INDEX IF NOT EXISTS idx_barber_cancellation_policies_shop_id ON public.barber_cancellation_policies(shop_id);
CREATE INDEX IF NOT EXISTS idx_finance_categories_shop_id ON public.finance_categories(shop_id);
CREATE INDEX IF NOT EXISTS idx_finance_entries_category_id ON public.finance_entries(category_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_rewards_shop_id ON public.loyalty_rewards(shop_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_lookup ON public.loyalty_accounts(shop_id, client_id);
CREATE INDEX IF NOT EXISTS idx_comanda_items_shop_id ON public.comanda_items(shop_id);
CREATE INDEX IF NOT EXISTS idx_comandas_lookup ON public.comandas(client_id, professional_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_campaigns_shop_id ON public.whatsapp_campaigns(shop_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_client_id ON public.whatsapp_conversations(client_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_message_logs_shop_id ON public.whatsapp_message_logs(shop_id);
CREATE INDEX IF NOT EXISTS idx_client_photos_shop_id ON public.client_photos(shop_id);
CREATE INDEX IF NOT EXISTS idx_appointment_holds_shop_id ON public.appointment_holds(shop_id);
CREATE INDEX IF NOT EXISTS idx_shop_secrets_shop_id ON public.shop_secrets(shop_id);
CREATE INDEX IF NOT EXISTS idx_appointments_service_id ON public.appointments(service_id);
CREATE INDEX IF NOT EXISTS idx_shop_reviews_user_id ON public.shop_reviews(user_id);
CREATE INDEX IF NOT EXISTS idx_blog_post_tags_post_id ON public.blog_post_tags(post_id);

-- Aproveitando para adicionar colunas de cota de IA se não existirem
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shops' AND column_name = 'ai_plan') THEN
        ALTER TABLE public.shops ADD COLUMN ai_plan TEXT DEFAULT 'free';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shops' AND column_name = 'ai_monthly_limit') THEN
        ALTER TABLE public.shops ADD COLUMN ai_monthly_limit INTEGER DEFAULT 100;
    END IF;
END $$;
