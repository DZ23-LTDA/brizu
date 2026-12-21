-- Fixture do axe das páginas do blog (dimensão 6, fatia 5): UM post publicado e público, para a
-- lista (/blog) e o artigo (/blog/post-de-teste-axe) terem conteúdo de verdade. Conteúdo de teste,
-- sem dado pessoal nem segredo; só no banco descartável do e2e. Idempotente: apaga o post pelo slug e
-- o grava de novo.
--
-- Publicar passa pelo gatilho dz23_blog_publication_guard: a gravação direta exige a autorização
-- da transação (dz23.blog_publish_authorized = 1, o que a RPC de publicação faz) e o post tem de
-- cumprir a porta de qualidade (título, slug, resumo de 30+ caracteres, corpo de 400+, categoria,
-- capa, título e descrição de SEO e nenhuma palavra bloqueada). Por isso a transação e a categoria.
--
-- Aplicar com: psql -U postgres -d postgres -f blog-publicado.sql

BEGIN;
SET LOCAL dz23.blog_publish_authorized = '1';

INSERT INTO public.blog_categories (name, slug, description)
VALUES ('Gestão de salão', 'gestao-de-salao', 'Categoria de teste do e2e de acessibilidade.')
ON CONFLICT (slug) DO NOTHING;

DELETE FROM public.blog_posts WHERE slug = 'post-de-teste-axe';

INSERT INTO public.blog_posts (
  title, slug, excerpt, content_md, cover_url, cover_alt, category_id, author_name, status,
  published_at, seo_title, seo_description, reading_minutes, content_origin, brand, vertical
)
SELECT
  'Post de teste do axe',
  'post-de-teste-axe',
  'Um artigo curto, escrito só para a varredura de acessibilidade do blog.',
  E'## Primeiro tópico\n\nEste texto existe apenas para que a página do artigo tenha conteúdo de verdade durante a varredura de acessibilidade. Ele traz um [link para o início](/), um parágrafo de tamanho razoável e uma lista, como um artigo comum do blog.\n\n- primeiro item da lista de teste\n- segundo item da lista de teste\n\n## Segundo tópico\n\nMais um parágrafo de apoio, também sem nenhuma informação real, para que o corpo do artigo passe de quatrocentos caracteres e cumpra a porta de qualidade exigida antes de qualquer publicação no blog.',
  '/og-home.jpg',
  'Imagem de capa do artigo de teste',
  c.id,
  'Equipe Brizu',
  'published',
  now() - interval '1 hour',
  'Post de teste do axe',
  'Artigo de teste para a varredura de acessibilidade das páginas públicas do blog.',
  1,
  'EDITORIAL',
  'DZ23_BARBER',
  'BARBERSHOP'
FROM public.blog_categories c
WHERE c.slug = 'gestao-de-salao';

COMMIT;
