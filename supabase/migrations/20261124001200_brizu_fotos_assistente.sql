-- Fotos do assistente "Configure sua loja" (shop-assets/<loja>/assistente/).
--
-- 1) Só o DONO grava/troca/apaga nessa pasta. As políticas gerais do bucket
--    deixam qualquer membro da loja enviar; aqui uma política RESTRITIVA
--    (soma-se às outras com E) fecha a pasta do assistente para o dono.
-- 2) Faxina: a rotina diária lista o que está nessa pasta há mais de 24 h e
--    NÃO é logo/capa de nenhuma loja; a rota /api/public/hooks/faxina-fotos
--    apaga pelo Storage (relendo a loja antes de apagar). O assistente não apaga
--    nada pelo navegador.
--
-- Atenção: dentro do EXISTS sobre public.shops, "name" sem prefixo seria o
-- nome da LOJA (shops.name). Por isso as colunas do arquivo vão como
-- objects.bucket_id / objects.name.

DROP POLICY IF EXISTS "Brizu assistente: so o dono escreve" ON storage.objects;
CREATE POLICY "Brizu assistente: so o dono escreve"
  ON storage.objects
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    objects.bucket_id <> 'shop-assets'
    OR (storage.foldername(objects.name))[2] IS DISTINCT FROM 'assistente'
    OR EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.id = private.storage_shop_id(objects.bucket_id, objects.name)
        AND s.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Brizu assistente: so o dono altera" ON storage.objects;
CREATE POLICY "Brizu assistente: so o dono altera"
  ON storage.objects
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (
    objects.bucket_id <> 'shop-assets'
    OR (storage.foldername(objects.name))[2] IS DISTINCT FROM 'assistente'
    OR EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.id = private.storage_shop_id(objects.bucket_id, objects.name)
        AND s.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Brizu assistente: so o dono apaga" ON storage.objects;
CREATE POLICY "Brizu assistente: so o dono apaga"
  ON storage.objects
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (
    objects.bucket_id <> 'shop-assets'
    OR (storage.foldername(objects.name))[2] IS DISTINCT FROM 'assistente'
    OR EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.id = private.storage_shop_id(objects.bucket_id, objects.name)
        AND s.owner_id = auth.uid()
    )
  );

-- Lista (não apaga) fotos órfãs do assistente: mais velhas que _horas e que
-- não são logo nem capa de nenhuma loja NO MOMENTO da consulta.
CREATE OR REPLACE FUNCTION public.brizu_fotos_assistente_orfas(_horas integer, _limite integer)
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, storage
AS $$
  SELECT o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'shop-assets'
    AND (storage.foldername(o.name))[2] = 'assistente'
    AND o.created_at < now() - make_interval(hours => greatest(_horas, 1))
    AND NOT EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.logo_url = o.name OR s.cover_url = o.name
    )
    -- Galeria também é referência (mesma regra de storage_asset_is_public).
    AND NOT EXISTS (
      SELECT 1 FROM public.shop_photos ph WHERE ph.storage_path = o.name
    )
  ORDER BY o.created_at
  LIMIT least(greatest(_limite, 1), 1000);
$$;

REVOKE ALL ON FUNCTION public.brizu_fotos_assistente_orfas(integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_fotos_assistente_orfas(integer, integer) TO service_role;

COMMENT ON FUNCTION public.brizu_fotos_assistente_orfas(integer, integer) IS
  'Faxina: fotos do assistente (shop-assets/<loja>/assistente/) antigas e sem uso. Só service_role.';

-- Foto do assistente como logo/capa: só da PRÓPRIA loja (sem referência cruzada
-- entre lojas) e só recente. Sem corrida entre "salvar como logo/capa" e a faxina: foto do assistente
-- enviada há mais de 12 h NÃO pode passar a ser logo/capa (o dono reenvia).
-- A faxina só mexe no que tem mais de 24 h; logo, nada que ela possa apagar
-- ganha uma referência nova no meio do caminho.
CREATE OR REPLACE FUNCTION private.brizu_foto_assistente_recente()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_caminho text;
BEGIN
  FOREACH v_caminho IN ARRAY ARRAY[NEW.logo_url, NEW.cover_url] LOOP
    CONTINUE WHEN v_caminho IS NULL;
    CONTINUE WHEN (storage.foldername(v_caminho))[2] IS DISTINCT FROM 'assistente';
    -- A foto tem de ser DESTA loja (nunca o caminho de outra loja).
    IF private.storage_shop_id('shop-assets', v_caminho) IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION 'foto_de_outra_loja' USING ERRCODE = '42501';
    END IF;
    -- Só referência NOVA (o valor antigo já era da loja).
    CONTINUE WHEN v_caminho IS NOT DISTINCT FROM OLD.logo_url
               OR v_caminho IS NOT DISTINCT FROM OLD.cover_url;
    IF NOT EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'shop-assets'
        AND o.name = v_caminho
        -- Relógio real (não o início da transação). Pedidos do app são curtos:
        -- statement_timeout de 8 s para authenticated e uma transação por pedido.
        AND o.created_at >= clock_timestamp() - interval '12 hours'
    ) THEN
      RAISE EXCEPTION 'foto_do_assistente_expirada: envie a foto de novo'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brizu_foto_assistente_recente ON public.shops;
CREATE TRIGGER brizu_foto_assistente_recente
  BEFORE UPDATE OF logo_url, cover_url ON public.shops
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_foto_assistente_recente();

-- A MESMA regra para a galeria (shop_photos.storage_path): foto do assistente
-- só entra na galeria se for da própria loja e tiver menos de 12 h. Assim a
-- faxina (acima de 24 h) nunca apaga algo que acabou de entrar na galeria.
CREATE OR REPLACE FUNCTION private.brizu_galeria_foto_assistente_recente()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
BEGIN
  IF NEW.storage_path IS NULL
     OR (storage.foldername(NEW.storage_path))[2] IS DISTINCT FROM 'assistente' THEN
    RETURN NEW;
  END IF;
  -- Loja do caminho tem de ser a loja da linha SEMPRE (inclusive quando só o
  -- shop_id muda): nada de foto de uma loja aparecer na galeria de outra.
  IF private.storage_shop_id('shop-assets', NEW.storage_path) IS DISTINCT FROM NEW.shop_id THEN
    RAISE EXCEPTION 'foto_de_outra_loja' USING ERRCODE = '42501';
  END IF;
  -- Mesma foto, mesma loja: nada novo a conferir na idade.
  IF TG_OP = 'UPDATE'
     AND NEW.storage_path IS NOT DISTINCT FROM OLD.storage_path
     AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'shop-assets'
      AND o.name = NEW.storage_path
      AND o.created_at >= clock_timestamp() - interval '12 hours'
  ) THEN
    RAISE EXCEPTION 'foto_do_assistente_expirada: envie a foto de novo'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brizu_galeria_foto_assistente_recente ON public.shop_photos;
CREATE TRIGGER brizu_galeria_foto_assistente_recente
  BEFORE INSERT OR UPDATE OF storage_path, shop_id ON public.shop_photos
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_galeria_foto_assistente_recente();

-- Agendamento repetível: pode ser chamado de novo depois que pg_cron, pg_net
-- e os segredos do Vault existirem (passo do checklist de deploy). Devolve
-- true quando a rotina ficou agendada.
CREATE OR REPLACE FUNCTION public.brizu_agendar_faxina_fotos()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_faxina_fotos: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-faxina-fotos-assistente') THEN
    PERFORM cron.unschedule('brizu-faxina-fotos-assistente');
  END IF;

  PERFORM cron.schedule(
    'brizu-faxina-fotos-assistente',
    '30 4 * * *',
    $job$
      SELECT net.http_post(
        -- rtrim: "https://site/" e "https://site" geram a mesma URL (sem "//"),
        -- igual à normalização do scripts/verificar-faxina-deploy.mjs.
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/faxina-fotos',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb
      );
    $job$
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_faxina_fotos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_faxina_fotos() TO service_role;

-- Banco novo ainda não tem os segredos do Vault: aqui só tenta e avisa. O
-- agendamento é passo OBRIGATÓRIO do checklist de deploy (BRIZU-PLANO-10-10.md):
-- configurar o Vault, chamar esta função (tem de devolver true) e conferir o
-- job em cron.job. Falhar a migração travaria a ordem normal do deploy.
DO $$
BEGIN
  IF NOT public.brizu_agendar_faxina_fotos() THEN
    RAISE WARNING 'brizu_fotos_assistente: faxina NAO agendada ainda; passo obrigatorio do deploy';
  END IF;
END $$;
