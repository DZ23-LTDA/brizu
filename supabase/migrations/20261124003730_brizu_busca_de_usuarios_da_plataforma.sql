-- A tela de usuários da plataforma filtrava só a página de contas já lida: quem estava na página 2
-- aparecia como "nenhum resultado". A busca, o filtro por função, a página e o total passam para o banco.
-- Só o servidor (service_role) executa: devolve e-mail e telefone de qualquer conta, e quem confere o
-- super_admin com o segundo fator é a função de servidor que a chama.
CREATE FUNCTION public.brizu_usuarios_da_plataforma(
  _busca text DEFAULT NULL,
  _papel text DEFAULT NULL,
  _limite integer DEFAULT 50,
  _deslocamento integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  email text,
  full_name text,
  phone text,
  avatar_url text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  banned_until timestamptz,
  total bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  WITH filtradas AS (
    SELECT u.id,
           u.email::text AS email,
           coalesce(p.full_name, u.raw_user_meta_data ->> 'full_name') AS full_name,
           p.phone,
           p.avatar_url,
           u.created_at,
           u.last_sign_in_at,
           u.banned_until
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
     WHERE u.deleted_at IS NULL
       -- strpos, e não LIKE: "%" e "_" digitados na busca são texto
       AND (coalesce(_busca, '') = ''
            OR strpos(lower(coalesce(u.email, '')), lower(_busca)) > 0
            OR strpos(lower(coalesce(p.full_name, u.raw_user_meta_data ->> 'full_name', '')), lower(_busca)) > 0
            OR strpos(lower(coalesce(p.phone, '')), lower(_busca)) > 0)
       AND (_papel IS NULL
            OR EXISTS (SELECT 1 FROM public.user_roles r
                        WHERE r.user_id = u.id AND r.role::text = _papel))
  )
  SELECT f.id, f.email, f.full_name, f.phone, f.avatar_url, f.created_at, f.last_sign_in_at,
         f.banned_until, count(*) OVER () AS total
    FROM filtradas f
   ORDER BY f.created_at DESC, f.id
   LIMIT least(greatest(coalesce(_limite, 50), 1), 200)
  OFFSET greatest(coalesce(_deslocamento, 0), 0);
$fn$;

REVOKE ALL ON FUNCTION public.brizu_usuarios_da_plataforma(text, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_usuarios_da_plataforma(text, text, integer, integer)
  TO service_role;

COMMENT ON FUNCTION public.brizu_usuarios_da_plataforma(text, text, integer, integer) IS
  'Busca de contas da plataforma, com página e total. Só o servidor.';
