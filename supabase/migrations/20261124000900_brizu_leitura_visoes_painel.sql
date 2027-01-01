-- Leitura das visões do painel pelo usuário logado.
--
-- O esquema inicial só concedia SELECT nestas duas visões ao service_role,
-- mas o painel as lê com a sessão do usuário (role authenticated):
--   * client_intelligence   -> /admin/clientes (aba Intelligence) e Sofia
--   * business_health_score -> /admin/automacoes (nota de saúde)
-- Resultado: "permission denied for view" e telas vazias para a dona.
--
-- Seguro porque as duas visões são security_invoker: a consulta roda com as
-- permissões de quem chama, então o RLS de clients, appointments, shops,
-- professionals e shop_reviews continua filtrando por loja (dono/membro).
-- anon continua sem acesso.

GRANT SELECT ON TABLE public.client_intelligence TO authenticated;
GRANT SELECT ON TABLE public.business_health_score TO authenticated;
