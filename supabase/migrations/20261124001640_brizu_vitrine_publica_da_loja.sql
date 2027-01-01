-- =============================================================================
-- Vitrine pública da loja: fidelidade, clubes de assinatura e pacotes na página /<slug>.
--
-- loyalty_rewards, subscription_plans e service_packages só são lidos por membro da loja ou
-- cliente dela (RLS). A página pública precisa mostrar o que a loja OFERECE,
-- sem abrir as tabelas para anon. Por isso uma função própria, SECURITY
-- DEFINER, que devolve só:
--   * recompensas ATIVAS: nome, descrição, custo em pontos/cashback e o nível
--     mínimo para trocar (sem id, sem service_id, sem datas);
--   * planos ATIVOS: nome, descrição, preço e ciclo (sem id e sem datas);
--   * pacotes ATIVOS: nome, descrição, preço, sessões, validade e nomes dos
--     serviços (só se todos forem públicos). Nada de client_packages.
-- Só para loja que aparece na projeção pública publicada
-- (dz23_public_projection.barber_catalog_profiles_scoped, published = true):
-- a mesma regra da página. Loja oculta, não publicada, inexistente ou slug
-- com mais de um perfil publicado devolve NULL. Produtos (estoque) ficam de fora de propósito: não há marca de
-- "mostrar no perfil" em products.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.brizu_vitrine_da_loja(_slug text, _profile_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  -- Falha fechada: o slug precisa casar com EXATAMENTE um perfil publicado.
  -- A projeção junta pré-cadastros e lojas (UNION ALL) e não há unicidade de
  -- slug entre os dois ramos; com colisão, nada sai (nunca a vitrine de uma
  -- loja escolhida ao acaso). A página passa também o profile_id que ela
  -- acabou de ler: se o slug passou a apontar para outro perfil entre as duas
  -- leituras, nada sai (nunca o perfil de uma loja com a vitrine de outra).
  WITH perfis AS (
    SELECT perfil.shop_id, perfil.profile_id
    FROM dz23_public_projection.barber_catalog_profiles_scoped perfil
    WHERE perfil.slug = _slug
      AND perfil.published = true
  ),
  loja AS (
    SELECT perfis.shop_id
    FROM perfis
    WHERE perfis.shop_id IS NOT NULL
      AND (SELECT count(*) FROM perfis) = 1
      AND (_profile_id IS NULL OR perfis.profile_id = _profile_id)
  )
  SELECT jsonb_build_object(
    'recompensas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nome', r.name,
               'descricao', r.description,
               'custo_pontos', r.cost_points,
               'custo_cashback_centavos', r.cost_cashback_cents,
               'nivel_minimo', r.min_tier
             ) ORDER BY r.cost_points NULLS LAST, r.name)
      FROM public.loyalty_rewards r
      WHERE r.shop_id = loja.shop_id AND r.active = true
    ), '[]'::jsonb),
    'planos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nome', p.name,
               'descricao', p.description,
               'preco_centavos', p.price_cents,
               'ciclo', p.billing_cycle
             ) ORDER BY p.price_cents, p.name)
      FROM public.subscription_plans p
      WHERE p.shop_id = loja.shop_id AND p.active = true
    ), '[]'::jsonb),
    -- Pacotes ATIVOS do catálogo (service_packages; nada de client_packages).
    -- Nomes dos serviços só quando TODOS os serviços do pacote são públicos
    -- (ativos e public_visible); senão a lista vem NULL, para não revelar
    -- serviço oculto nem mostrar lista incompleta. (Pacote sem serviço não
    -- existe: o gatilho validate_service_package_service_ids exige pelo menos um.)
    'pacotes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nome', pk.name,
               'descricao', pk.description,
               'preco_centavos', pk.price_cents,
               'sessoes', pk.total_sessions,
               'validade_dias', pk.validity_days,
               'servicos', (
                 SELECT CASE
                          WHEN count(*) = cardinality(pk.service_ids)
                            THEN jsonb_agg(svc.name ORDER BY svc.name)
                        END
                 FROM public.services svc
                 WHERE svc.id = ANY (pk.service_ids)
                   AND svc.shop_id = loja.shop_id
                   AND svc.active = true
                   AND svc.public_visible = true
               )
             ) ORDER BY pk.price_cents, pk.name)
      FROM public.service_packages pk
      WHERE pk.shop_id = loja.shop_id AND pk.active = true
    ), '[]'::jsonb)
  )
  FROM loja;
$$;

REVOKE ALL ON FUNCTION public.brizu_vitrine_da_loja(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.brizu_vitrine_da_loja(text, uuid) TO anon, authenticated;

COMMENT ON FUNCTION public.brizu_vitrine_da_loja(text, uuid) IS
  'Página pública /<slug>: recompensas de fidelidade, planos de assinatura e pacotes ATIVOS da loja publicada. Só campos de vitrine; NULL para loja não publicada.';
