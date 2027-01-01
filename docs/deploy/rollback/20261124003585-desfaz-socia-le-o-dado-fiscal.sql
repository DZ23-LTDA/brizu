-- Rollback da 20261124003585 (item 1.315): o dado fiscal volta a abrir só para a dona principal, com os sete campos de antes.
-- VOLTE O APP ANTES: o de agora libera a edição por pode_editar, que esta versão não devolve, e a dona ficaria sem editar.
-- Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.get_shop_sensitive_settings(uuid);
CREATE FUNCTION public.get_shop_sensitive_settings(_shop_id uuid)
 RETURNS TABLE(id uuid, email text, cnpj text, legal_name text, whatsapp_instance text, whatsapp_instance_name text, mp_preapproval_id text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_shop_primary_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id, s.email, s.cnpj, s.legal_name,
         s.whatsapp_instance, s.whatsapp_instance_name, s.mp_preapproval_id
    FROM public.shops s
   WHERE s.id = _shop_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_sensitive_settings(uuid) TO authenticated, service_role;

COMMIT;
