-- Corrige o comentário da view public.marketplace_shops. O comentário dizia
-- "SECURITY INVOKER", mas a view roda com os direitos da dona
-- (security_invoker=false) DE PROPÓSITO: ela só repassa as colunas públicas de
-- dz23_public_projection.marketplace_shops, que já filtra lojas visíveis no
-- marketplace, com plano ativo e prontas para agendar. Quem lê (anon,
-- authenticated) não precisa de acesso à tabela shops. Nada muda no
-- comportamento: só o comentário.

COMMENT ON VIEW public.marketplace_shops IS
  'Projeção pública do marketplace: só colunas públicas de lojas visíveis, com plano ativo e prontas para agendar (filtro em dz23_public_projection.marketplace_shops). Roda com os direitos da dona (security_invoker=false) de propósito; security_barrier=true.';
