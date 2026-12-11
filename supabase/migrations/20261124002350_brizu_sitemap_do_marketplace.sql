-- R22 (pendências do TEC-16): o sitemap do marketplace sai de UMA consulta,
-- num retrato só do banco.
--
-- Antes, o app lia as lojas elegíveis em até 200 páginas de 500 (por id) para
-- contar as cidades, e os perfis do catálogo com um limite fixo de 5000:
--   a) sem retrato fixo: o que mudava durante as leituras só entrava na geração
--      seguinte, e um slug podia ser contado num estado e publicado noutro;
--   c) acima de 100 mil lojas o sitemap respondia 503, e acima de 5000 perfis
--      cortava em silêncio.
--
-- public.brizu_sitemap_do_marketplace(_tipos, _maximo_de_perfis, _maximo_de_lugares,
-- _slugs_reservados) devolve um
-- jsonb só (o max-rows do PostgREST não corta um valor único), numa consulta só:
--   perfis: os perfis do catálogo com página, na MESMA regra da página /<slug>
--     (barber-catalog.server.ts): publicado, slug no formato que a rota aceita
--     ([a-z0-9-], até 160) e o ÚNICO perfil publicado com aquele slug (com dois,
--     a página responde 404); dentre esses, só os indexáveis. No máximo
--     _maximo_de_perfis + 1 linhas: a linha a mais diz ao app que passou do teto.
--   lugares: os pares (UF, cidade) da vitrine elegível com o número de lojas e a
--     última atualização, nas condições da listagem (tipo de negócio do
--     produto, slug, nome e id presentes e não vazios, UF gravada com duas
--     letras). A cidade vem nula quando o slug dela não está no formato canônico
--     de brizu_slug_cidade: a loja ainda conta para a página da UF, não para a
--     da cidade. No máximo _maximo_de_lugares + 1 pares (o mesmo aviso de teto):
--     o JSON nunca cresce além do que cabe num arquivo de sitemap.
--
-- SECURITY INVOKER: lê as visões públicas com os direitos de quem chama; nada
-- roda com privilégio de dono. As duas aplicam a elegibilidade numa visão que
-- roda com os direitos do dono (marketplace_shops com security_invoker=false;
-- barber_catalog_profiles_scoped sobre a projeção dz23_public_projection), então
-- o resultado é o mesmo para anon e para o servidor (a prova confere). EXECUTE só para service_role: o sitemap é montado no servidor. Aberta a
-- anon, qualquer um repetiria a consulta inteira (custo) e escolheria tipos de
-- negócio fora do produto.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_sitemap_do_marketplace(
  _tipos text[],
  _maximo_de_perfis integer,
  _maximo_de_lugares integer,
  _slugs_reservados text[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
  WITH publicados AS (
    SELECT p.slug, p.seo_indexable, p.updated_at,
           count(*) OVER (PARTITION BY p.slug) AS com_o_slug
      FROM public.barber_catalog_profiles_scoped p
     WHERE p.published = true
       AND p.slug IS NOT NULL
  ),
  perfis AS (
    SELECT u.slug, u.updated_at
      FROM publicados u
     WHERE u.com_o_slug = 1
       AND u.seo_indexable = true
       AND u.slug ~ '^[a-z0-9-]{1,160}$'
       -- nome reservado (cadastro antigo) cai numa página fixa do site: fora, antes
       -- do teto (a lista vem do app, src/lib/slugs-reservados.ts, fonte única)
       AND NOT (u.slug = ANY (coalesce(_slugs_reservados, '{}'::text[])))
     ORDER BY u.slug
     LIMIT greatest(coalesce(_maximo_de_perfis, 0), 0) + 1
  ),
  lugares AS (
    -- a loja conta para a UF mesmo sem cidade válida (a página da UF a lista);
    -- para a cidade, só com o slug canônico (cidade nula = só a UF)
    SELECT lower(m.state) AS uf,
           CASE WHEN m.city_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN m.city_slug END AS cidade,
           count(*)::integer AS lojas,
           max(m.updated_at) AS atualizado
      FROM public.marketplace_shops m
     WHERE m.business_type = ANY (_tipos)
       -- as mesmas condições da listagem (isComplete em marketplace.functions.ts:
       -- slug, nome e id presentes e não vazios)
       AND m.slug IS NOT NULL AND m.slug <> ''
       AND m.name IS NOT NULL AND m.name <> ''
       AND m.id IS NOT NULL
       AND m.state ~ '^[A-Za-z]{2}$'
     GROUP BY 1, 2
     ORDER BY 1, 2 NULLS FIRST
     -- teto também nas cidades: o JSON nunca passa do que cabe num arquivo
     LIMIT greatest(coalesce(_maximo_de_lugares, 0), 0) + 1
  )
  SELECT jsonb_build_object(
    'perfis', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('slug', f.slug, 'atualizado', f.updated_at) ORDER BY f.slug)
         FROM perfis f),
      '[]'::jsonb),
    'lugares', coalesce(
      (SELECT jsonb_agg(
                jsonb_build_object('uf', g.uf, 'cidade', g.cidade, 'lojas', g.lojas, 'atualizado', g.atualizado)
                ORDER BY g.uf, g.cidade NULLS FIRST)
         FROM lugares g),
      '[]'::jsonb)
  );
$$;

COMMENT ON FUNCTION public.brizu_sitemap_do_marketplace(text[], integer, integer, text[]) IS
  'Brizu: perfis com página (únicos, publicados, indexáveis) e pares (UF, cidade) da vitrine elegível, num retrato só, para o sitemap (R22, pendências do TEC-16).';

-- os privilégios padrão do Supabase dão EXECUTE a anon, authenticated e
-- service_role em toda função nova de public: tira de todos e devolve só o mínimo
REVOKE ALL ON FUNCTION public.brizu_sitemap_do_marketplace(text[], integer, integer, text[]) FROM PUBLIC, anon, authenticated, service_role;
-- mínimo: só o servidor (a rota do sitemap) chama
GRANT EXECUTE ON FUNCTION public.brizu_sitemap_do_marketplace(text[], integer, integer, text[]) TO service_role;

COMMIT;
