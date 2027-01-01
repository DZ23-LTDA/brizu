-- is_shop_manager estrito: dona da loja, ou membro owner/admin/manager DAQUELA
-- loja. Sai o ramo "qualquer super_admin, em qualquer loja".
--
-- Por quê: 19 políticas RLS (13 tabelas) e 4 funções usam is_shop_manager. Com o
-- ramo do super_admin, uma sessão de super_admin pelo PostgREST virava gerente
-- de toda loja (expediente, cupons, preço de pacote e de clube, assinaturas de
-- clientes, avaliações), sem rastro de suporte. Nenhuma rota de /platform usa
-- essas tabelas pela API (levantamento do lote 001730); o suporte da plataforma
-- que precisar mexer numa loja vai pelo servidor (service_role) com auditoria.
--
-- Muda SÓ o miolo. Mantém nome, assinatura, LANGUAGE sql, STABLE, SECURITY
-- DEFINER, search_path = pg_catalog, dono e grants (CREATE OR REPLACE preserva
-- o ACL; a checagem no fim confere). A guarda de quem chama (service_role,
-- sessão postgres/supabase_admin ou o próprio usuário) fica igual.
--
-- Prova por papel: supabase/verificacoes/gerencia-sem-super-admin.sql.

CREATE OR REPLACE FUNCTION public.is_shop_manager(_shop_id uuid, _user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND (
    EXISTS (
      SELECT 1 FROM public.shops shop
       WHERE shop.id = _shop_id
         AND shop.owner_id = _user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.shop_members member
       WHERE member.shop_id = _shop_id
         AND member.user_id = _user_id
         AND member.role IN ('owner', 'admin', 'manager')
    )
  );
$function$;

-- Normaliza o EXECUTE antes de conferir: nada para PUBLIC nem anon (a checagem
-- abaixo prova o estado final, não depende do que havia antes).
REVOKE ALL ON FUNCTION public.is_shop_manager(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_shop_manager(uuid, uuid) TO authenticated, service_role;

-- Falha a migração se a função não ficou como deveria (fail-closed).
DO $confere$
DECLARE
  f record;
  acl text[];
BEGIN
  SELECT p.prosecdef, p.provolatile, p.proconfig, p.prosrc,
         pg_get_userbyid(p.proowner) AS dono, l.lanname
    INTO f
    FROM pg_proc p
    JOIN pg_language l ON l.oid = p.prolang
   WHERE p.oid = 'public.is_shop_manager(uuid,uuid)'::regprocedure;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'is_shop_manager: função não encontrada';
  END IF;

  -- SECURITY DEFINER roda com os privilégios do dono: só o dono aprovado
  IF f.dono IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'is_shop_manager: dono inesperado %', f.dono;
  END IF;

  IF NOT f.prosecdef OR f.provolatile <> 's' OR f.lanname <> 'sql'
     OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] THEN
    RAISE EXCEPTION 'is_shop_manager: atributos mudaram (secdef %, volatilidade %, linguagem %, config %)',
      f.prosecdef, f.provolatile, f.lanname, f.proconfig;
  END IF;

  IF position('super_admin' IN lower(f.prosrc)) > 0 OR position('user_roles' IN lower(f.prosrc)) > 0 THEN
    RAISE EXCEPTION 'is_shop_manager: ainda consulta papel de plataforma';
  END IF;

  -- a guarda de quem chama continua: servidor, sessão do banco ou o próprio usuário
  -- position() e não LIKE: no LIKE o _ é curinga
  IF position('coalesce(auth.role(), '''') = ''service_role''' IN f.prosrc) = 0
     OR position('session_user IN (''postgres'', ''supabase_admin'')' IN f.prosrc) = 0
     OR position('auth.uid() IS NOT NULL' IN f.prosrc) = 0
     OR position('AND _user_id = auth.uid()' IN f.prosrc) = 0 THEN
    RAISE EXCEPTION 'is_shop_manager: guarda de quem chama mudou';
  END IF;

  IF position('member.role IN (''owner'', ''admin'', ''manager'')' IN f.prosrc) = 0 THEN
    RAISE EXCEPTION 'is_shop_manager: lista de papéis da gerência mudou';
  END IF;

  -- EXECUTE: o dono (postgres) pelo privilégio efetivo, que pode ou não aparecer
  -- como entrada explícita no ACL; fora o dono, só authenticated e service_role
  -- (nada de anon nem PUBLIC).
  IF NOT has_function_privilege('postgres', 'public.is_shop_manager(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_shop_manager: o dono perdeu o EXECUTE';
  END IF;

  SELECT array_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                   ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END)
    INTO acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   WHERE p.oid = 'public.is_shop_manager(uuid,uuid)'::regprocedure
     AND a.privilege_type = 'EXECUTE'
     AND a.grantee <> p.proowner;

  IF acl IS DISTINCT FROM ARRAY['authenticated', 'service_role'] THEN
    RAISE EXCEPTION 'is_shop_manager: grants inesperados %', acl;
  END IF;
END $confere$;
