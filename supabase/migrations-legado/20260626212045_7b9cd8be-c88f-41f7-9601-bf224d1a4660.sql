-- Sofia ativada por padrão em novas lojas
ALTER TABLE public.shops ALTER COLUMN ai_auto_reply_enabled SET DEFAULT true;

-- Ativa também nas lojas reais já existentes (exclui QA/teste/FASE)
UPDATE public.shops
SET ai_auto_reply_enabled = true
WHERE ai_auto_reply_enabled = false
  AND whatsapp_status IS NOT NULL
  AND name NOT ILIKE '%QA%'
  AND name NOT ILIKE '%teste%'
  AND name NOT ILIKE '%FASE%';