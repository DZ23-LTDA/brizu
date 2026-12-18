-- Rollback da 20261124002540 (F27-2 B1: cancelar pelo link).
-- Voltar o app junto: o lembrete e /api/public/horario chamam estas funções.
-- Cancelamentos já feitos ficam (com cancellation_reason = 'cliente_link').
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_criar_link_do_horario(uuid, text);
DROP FUNCTION IF EXISTS public.brizu_horario_pelo_link(text);
DROP FUNCTION IF EXISTS public.brizu_link_confirmar_presenca(text);
DROP FUNCTION IF EXISTS public.brizu_link_cancelar(text);
DROP FUNCTION IF EXISTS private.brizu_horario_do_hash(text);
DROP FUNCTION IF EXISTS private.brizu_motivo_para_nao_cancelar(uuid);
DROP TABLE IF EXISTS private.brizu_links_do_horario;
DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.whatsapp_messages;
DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.whatsapp_conversations;
DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.sofia_dispatch_outbox;
DROP FUNCTION IF EXISTS private.brizu_esconder_codigo_do_link();
DROP TRIGGER IF EXISTS brizu_pagamento_espera_o_horario ON public.customer_payments;
DROP FUNCTION IF EXISTS private.brizu_pagamento_espera_o_horario();

-- o link "horario" volta a ser livre (lista anterior)
-- Espera curta pela trava; lojas e pré-cadastros presos ANTES da conferência.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.shops, public.pre_registered_businesses IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_slug_nao_reservado;
ALTER TABLE public.shops ADD CONSTRAINT shops_slug_nao_reservado CHECK (
  slug IS NULL OR NOT (lower(btrim(slug)) = ANY (ARRAY[
    'admin',
    'agendar',
    'agendamento',
    'ajuda',
    'api',
    'app',
    'ativar',
    'auth',
    'b',
    'barbearia',
    'blog',
    'buscar',
    'checkin',
    'checkout',
    'comecar',
    'configurar',
    'conta',
    'contato',
    'escolher-contexto',
    'esteticas',
    'excluir-conta',
    'faq',
    'funcionalidades',
    'index',
    'lgpd',
    'login',
    'planos',
    'platform',
    'politica',
    'privacidade',
    'professional',
    'reivindicar',
    'remover',
    'reset-password',
    'saloes',
    'sem-acesso',
    'sitemap',
    'sobre',
    'sou-cliente',
    'termos',
    'webhook',
    'assets',
    'brand',
    'defaults',
    'favicon',
    'fonts',
    'google015c84f9acd7245e',
    'images',
    'llms',
    'llms-full',
    'manifest',
    'manifest-admin',
    'manifest-app',
    'manifest-site',
    'marketing',
    'navigation-handler',
    'push-handler',
    'robots',
    'screenshots',
    'sw',
    'template-marketplace-import',
    'textures',
    'well-known',
    'brizu',
    'cadastro',
    'cliente',
    'dz23',
    'empresa',
    'entrar',
    'painel',
    'sofia',
    'status',
    'suporte',
    'www'
  ]::text[]))
) NOT VALID;
ALTER TABLE public.shops VALIDATE CONSTRAINT shops_slug_nao_reservado;

DO $slug$
DECLARE
  v_regra text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT v_regra
    FROM pg_constraint
   WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_slug_nao_reservado';
  ALTER TABLE public.pre_registered_businesses
    DROP CONSTRAINT IF EXISTS pre_registered_slug_nao_reservado;
  EXECUTE format(
    'ALTER TABLE public.pre_registered_businesses ADD CONSTRAINT pre_registered_slug_nao_reservado %s NOT VALID',
    regexp_replace(v_regra, ' NOT VALID$', '')
  );
END $slug$;

COMMIT;
