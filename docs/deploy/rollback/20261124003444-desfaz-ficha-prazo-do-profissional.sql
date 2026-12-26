-- Volta a regra da 3176: qualquer atendimento passado dá acesso à ficha.
BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_ficha_papel(_shop_id uuid, _client_id uuid, _user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _user_id IS NULL OR _shop_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.is_shop_manager(_shop_id, _user_id) THEN
    RETURN 'gestao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'reception') THEN
    IF EXISTS (SELECT 1 FROM public.ficha_config_loja AS f WHERE f.shop_id = _shop_id AND f.recepcao_le) THEN
      RETURN 'recepcao_liberada';
    END IF;
    RETURN 'recepcao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'professional')
     AND EXISTS (
       SELECT 1
         FROM public.appointments AS a
         JOIN public.professionals AS p ON p.id = a.professional_id AND p.shop_id = a.shop_id
        WHERE a.shop_id = _shop_id
          AND a.client_id = _client_id
          -- horário marcado para OUTRA pessoa (003165) não dá acesso à ficha de quem marcou
          AND a.atendido_nome IS NULL
          AND p.user_id = _user_id
          AND p.active
          AND a.status <> 'canceled'
          AND a.starts_at <= pg_catalog.now() + pg_catalog.make_interval(days => 7)) THEN
    RETURN 'profissional';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
