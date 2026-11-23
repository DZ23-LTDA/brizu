-- P1 de DR (recuperação de desastre): duas funções existem SÓ no banco vivo.
-- Nenhuma migration cria `public.is_super_admin(uuid)` nem `public.get_vault_secret(text)`
-- (conferido: `grep -rl` sobre supabase/migrations/ devolve 0 arquivos), mas as migrations
-- 20260825233000_prereg_activation.sql e 20260826170000_barber-public-catalog.sql DEPENDEM
-- de is_super_admin em CREATE POLICY. Consequência: um replay limpo (banco novo, cleanroom,
-- restauração de desastre) aborta com "function public.is_super_admin(uuid) does not exist".
--
-- Esta migration reproduz as definições EXATAS que estão em produção, com CREATE OR REPLACE
-- (no banco atual é no-op; num banco novo é o que faltava). Precisa vir ANTES das duas
-- migrations acima num replay — por isso o ideal é que o runbook de DR aplique este arquivo
-- primeiro; o número alto aqui serve para o ledger da produção.
-- Reversível: DROP FUNCTION (não recomendado — quebraria policies existentes).

CREATE OR REPLACE FUNCTION public.is_super_admin(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.has_role(_user_id, 'super_admin'::public.app_role)
$function$

;

ALTER FUNCTION public.is_super_admin(uuid) OWNER TO supabase_admin;
-- ATENÇÃO: NÃO revogar de PUBLIC/anon/authenticated. Esta função é usada DENTRO de
-- policies de RLS, e a expressão da policy roda como o CHAMADOR. Sem EXECUTE, a policy
-- não "nega em silêncio": ela levanta erro de permissão e a requisição vira 500.
-- Os grants abaixo reproduzem exatamente o estado de produção.
GRANT EXECUTE ON FUNCTION public.is_super_admin(uuid) TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_vault_secret(p_name text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'vault', 'public'
AS $function$
DECLARE v text;
BEGIN
  IF coalesce(auth.role(),'') IN ('anon','authenticated') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT decrypted_secret INTO v FROM vault.decrypted_secrets WHERE name = p_name LIMIT 1;
  RETURN v;
END;
$function$

;

ALTER FUNCTION public.get_vault_secret(text) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.get_vault_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_vault_secret(text) TO service_role;
