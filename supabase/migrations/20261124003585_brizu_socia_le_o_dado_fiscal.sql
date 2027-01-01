-- Item 1.315: a sócia lê o CNPJ e a razão social do estabelecimento; gravar continua só com a dona principal.
--
-- Antes: get_shop_sensitive_settings só abria para a dona principal, e a tela de Configurações mostrava os dois campos vazios à
-- sócia. A mesma leitura liberava a gravação: quem lesse, editava.
--
-- Agora: a função abre para a dona e a sócia (brizu_dona_da_loja, a régua da tela) e diz em pode_editar se a pessoa grava. Ela
-- devolve só o que a tela usa: e-mail, conexão do WhatsApp e assinatura antiga saem da resposta. Quem recusa a gravação da sócia
-- não muda: o gatilho enforce_shop_sensitive_update.
-- Desfazer: docs/deploy/rollback/20261124003585-desfaz-socia-le-o-dado-fiscal.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.get_shop_sensitive_settings(uuid);
CREATE FUNCTION public.get_shop_sensitive_settings(_shop_id uuid)
RETURNS TABLE(cnpj text, legal_name text, pode_editar boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF public.brizu_dona_da_loja(_shop_id, _uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.cnpj, s.legal_name, public.is_shop_primary_owner(s.id, _uid) IS TRUE
    FROM public.shops s
   WHERE s.id = _shop_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_sensitive_settings(uuid) TO authenticated, service_role;

COMMIT;
