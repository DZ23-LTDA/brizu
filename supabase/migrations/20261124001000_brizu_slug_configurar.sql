-- Reserva o endereço /configurar (assistente de configuração da loja).
--
-- Mesma lista de src/lib/slugs-reservados.ts; o teste tests/unit/link-curto.test.ts
-- confere que a migração MAIS RECENTE que recria a constraint bate com o código.

-- Empresa que já usa "configurar" como link é renomeada sozinha (o deploy não
-- trava). O novo link é "configurar-<começo do id>"; se esse também estiver em
-- uso na mesma vertical, ganha "-2", "-3"... até ficar livre. O link antigo
-- nunca abriria a página dela mesmo (a rota fixa /configurar ganha).
DO $$
DECLARE
  r record;
  v_base text;
  v_novo text;
  v_n integer;
BEGIN
  FOR r IN
    SELECT id, business_type FROM public.shops WHERE lower(btrim(slug)) = 'configurar'
  LOOP
    v_base := 'configurar-' || substr(replace(r.id::text, '-', ''), 1, 8);
    v_novo := v_base;
    v_n := 1;
    WHILE EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.slug = v_novo
        AND s.id <> r.id
        AND (CASE WHEN s.business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END)
          = (CASE WHEN r.business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END)
    ) LOOP
      v_n := v_n + 1;
      v_novo := v_base || '-' || v_n;
    END LOOP;
    UPDATE public.shops SET slug = v_novo WHERE id = r.id;
    RAISE NOTICE 'brizu_slug_configurar: loja % renomeada para %', r.id, v_novo;
  END LOOP;
END $$;

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_slug_nao_reservado;
ALTER TABLE public.shops ADD CONSTRAINT shops_slug_nao_reservado CHECK (
  slug IS NULL OR NOT (lower(btrim(slug)) = ANY (ARRAY[
    'admin',
    'agendar',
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
    'contato',
    'escolher-contexto',
    'esteticas',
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
);
