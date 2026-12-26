-- is_super_admin(uuid) só podia ser executada por postgres e service_role, mas
-- 7 políticas de RLS a chamam com auth.uid() (campanhas de ativação, pré-cadastro
-- do catálogo e os pedidos de reivindicação). Para o usuário logado toda leitura
-- ou escrita direta nessas tabelas dava "permission denied for function
-- is_super_admin": falhava FECHADO, e a regra "cada um vê o próprio pedido"
-- (requesters read own catalog claims) nunca funcionava via RLS.
--
-- Libera só para authenticated. Não expõe nada novo: has_role(uuid, app_role),
-- que a função apenas embrulha, já é executável por authenticated para qualquer
-- usuário. anon e PUBLIC continuam sem acesso.
REVOKE ALL ON FUNCTION public.is_super_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_super_admin(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin(uuid) TO authenticated;
