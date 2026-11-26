-- Reserva os endereços /conta (área da conta, /conta/excluir) e /excluir-conta
-- (página pública de exclusão de conta exigida pelas lojas).
--
-- Mesma lista de src/lib/slugs-reservados.ts; o teste tests/unit/link-curto.test.ts
-- confere que a migração MAIS RECENTE que recria a constraint bate com o código.
--
-- Sem renomear ninguém em silêncio: se alguma loja ou pré-cadastro já usa um
-- desses nomes, a migração PARA com erro claro. Hoje nenhuma usa.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shops WHERE lower(btrim(slug)) IN ('conta', 'excluir-conta')) THEN
    RAISE EXCEPTION 'brizu_slug_conta: há loja com o link "conta" ou "excluir-conta"; renomeie com a dona antes desta migração';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pre_registered_businesses
    WHERE lower(btrim(slug)) IN ('conta', 'excluir-conta')
  ) THEN
    RAISE EXCEPTION 'brizu_slug_conta: há pré-cadastro com o link "conta" ou "excluir-conta"; renomeie antes desta migração';
  END IF;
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
-- NOT VALID + VALIDATE: confere as lojas existentes sem trava forte na tabela
-- (os nomes antigos já eram recusados pela regra anterior; os novos, conferidos acima)
ALTER TABLE public.shops VALIDATE CONSTRAINT shops_slug_nao_reservado;

-- Pré-cadastros também aparecem em brizu.com.br/<slug>: mesma lista, copiada da
-- constraint acima (uma lista só). NOT VALID: vale para todo cadastro novo ou
-- alterado; um antigo que porventura use nome reservado não trava o deploy (a
-- página e o llms-full.txt já ignoram nome reservado).
DO $$
DECLARE
  v_regra text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_regra
  FROM pg_constraint
  WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_slug_nao_reservado';
  ALTER TABLE public.pre_registered_businesses
    DROP CONSTRAINT IF EXISTS pre_registered_slug_nao_reservado;
  EXECUTE format(
    'ALTER TABLE public.pre_registered_businesses ADD CONSTRAINT pre_registered_slug_nao_reservado %s NOT VALID',
    v_regra
  );
END $$;
