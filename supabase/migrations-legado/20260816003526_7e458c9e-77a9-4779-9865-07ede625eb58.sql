-- Migration para adicionar controle de provedor ativo de WhatsApp
-- Alinhado com a arquitetura unificada DZ23 Barber

DO $$ 
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shops' AND column_name = 'active_whatsapp_provider') THEN
        ALTER TABLE public.shops ADD COLUMN active_whatsapp_provider TEXT CHECK (active_whatsapp_provider IN ('meta', 'evolution')) DEFAULT 'evolution';
    END IF;
END $$;

-- Tabela para auditoria de trocas de provedor e eventos críticos de WhatsApp
CREATE TABLE IF NOT EXISTS public.whatsapp_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    provider TEXT NOT NULL,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- RLS e Grants para Auditoria
ALTER TABLE public.whatsapp_audit_logs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON public.whatsapp_audit_logs TO authenticated;
GRANT ALL ON public.whatsapp_audit_logs TO service_role;

-- Verifica se a função is_shop_member existe, caso contrário usa uma política básica baseada em shop_id (se disponível)
DO $$ 
BEGIN
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_shop_member') THEN
        CREATE POLICY "whatsapp_audit_members_select" ON public.whatsapp_audit_logs
            FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
    ELSE
        -- Fallback simples se a função não existir (ajuste conforme necessário para a estrutura do projeto)
        CREATE POLICY "whatsapp_audit_owner_select" ON public.whatsapp_audit_logs
            FOR SELECT TO authenticated USING (auth.uid() IN (SELECT owner_id FROM public.shops WHERE id = shop_id));
    END IF;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Index para performance multitenant
CREATE INDEX IF NOT EXISTS idx_wa_audit_shop ON public.whatsapp_audit_logs(shop_id, created_at DESC);
