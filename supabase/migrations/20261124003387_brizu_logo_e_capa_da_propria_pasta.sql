-- R64-F: logo e capa só aceitam arquivo do próprio estabelecimento.
--
-- shops.logo_url e shops.cover_url guardam o caminho do arquivo no balde privado shop-assets. A conferência de
-- dono só valia para a pasta do assistente (20261124001200): com o caminho em mãos, a dona de um estabelecimento
-- punha como logo a foto de outro, inclusive de um oculto, e o servidor assinava o link público.
--
-- O gatilho novo confere toda referência NOVA (inclusão ou mudança):
--   * link externo (http ou https) segue aceito: não passa pelo balde;
--   * arquivo na pasta do estabelecimento (<id>/... ou gallery/<id>/..., a mesma régua das políticas do balde);
--   * imports/appbarber/<slug>/...: a foto que o servidor traz na importação, só com o slug do próprio.
-- O valor que já estava gravado não é tocado: salvar outro campo não trava quem tem foto fora do padrão. Só que o
-- servidor deixa de assinar essa foto (shop-asset-url.server.ts): o passo 87 do pré-voo lista esses casos ANTES.
-- Roteiro: item 1.87. Rollback: docs/deploy/rollback/20261124003387-desfaz-logo-e-capa-da-propria-pasta.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.brizu_arquivo_da_loja(_shop_id uuid, _slug text, _caminho text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(
    _caminho ~* '^https?://'
    OR private.storage_shop_id('shop-assets', _caminho) = _shop_id
    OR (_slug <> '' AND pg_catalog.starts_with(_caminho, 'imports/appbarber/' || _slug || '/')),
    false)
$$;
REVOKE ALL ON FUNCTION private.brizu_arquivo_da_loja(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_logo_e_capa_da_propria_loja()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caminho text;
BEGIN
  FOREACH v_caminho IN ARRAY ARRAY[NEW.logo_url, NEW.cover_url] LOOP
    CONTINUE WHEN v_caminho IS NULL OR v_caminho = '';
    CONTINUE WHEN TG_OP = 'UPDATE' AND NEW.id = OLD.id
              AND (v_caminho IS NOT DISTINCT FROM OLD.logo_url OR v_caminho IS NOT DISTINCT FROM OLD.cover_url);
    IF NOT private.brizu_arquivo_da_loja(NEW.id, NEW.slug, v_caminho) THEN
      RAISE EXCEPTION 'foto_de_outra_loja' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.brizu_logo_e_capa_da_propria_loja() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_logo_e_capa_da_propria_loja
  BEFORE INSERT OR UPDATE OF logo_url, cover_url ON public.shops
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_logo_e_capa_da_propria_loja();

-- prova: a régua aceita o próprio e recusa o alheio, e o gatilho está ligado
DO $$
DECLARE
  a uuid := '3a674076-695b-4c1c-8350-96920ad25824';
  b text := '5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb';
BEGIN
  IF NOT (private.brizu_arquivo_da_loja(a, 'loja-a', a::text || '/logo-1.webp')
          AND private.brizu_arquivo_da_loja(a, 'loja-a', 'gallery/' || a::text || '/1.webp')
          AND private.brizu_arquivo_da_loja(a, 'loja-a', 'imports/appbarber/loja-a/0.webp')
          AND private.brizu_arquivo_da_loja(a, 'loja-a', 'https://exemplo.invalid/logo.png'))
     OR private.brizu_arquivo_da_loja(a, 'loja-a', b || '/logo-1.webp')
     OR private.brizu_arquivo_da_loja(a, 'loja-a', 'gallery/' || b || '/1.webp')
     OR private.brizu_arquivo_da_loja(a, 'loja-a', 'imports/appbarber/loja-b/0.webp')
     OR private.brizu_arquivo_da_loja(a, NULL, 'imports/appbarber/loja-b/0.webp')
     OR private.brizu_arquivo_da_loja(a, 'loja-a', 'solto.webp') THEN
    RAISE EXCEPTION 'R64-F: a régua do arquivo próprio não é a esperada';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.shops'::regclass
                    AND tgname = 'brizu_logo_e_capa_da_propria_loja' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'R64-F: o gatilho de logo e capa não está ligado';
  END IF;
END
$$;

COMMIT;
