-- R64 (auditoria independente, A1; CRÍTICO): a API só altera em public.shops as colunas que uma tela grava.
--
-- Antes, authenticated tinha UPDATE na tabela inteira e as duas guardas (guard_shop_privileged_columns e
-- enforce_shop_sensitive_update) proibiam por lista. A lista não tinha whatsapp_instance_name, whatsapp_instance nem
-- whatsapp_status: a dona apontava o estabelecimento para a conexão de WhatsApp da plataforma e, como o servidor usa
-- uma chave só na Evolution, sincronizava e lia o código de login de outra pessoa, desconectava ou apagava a conexão;
-- ou gravava o nome em whatsapp_instance e parava o login por WhatsApp de todos.
--
-- Agora a permissão é por coluna: o que não está no GRANT nasce fechado, inclusive coluna futura. As guardas ficam como
-- segunda camada, porque ainda separam a dona principal da gerência em CNPJ, razão social e e-mail. As funções do banco
-- que gravam em shops são SECURITY DEFINER e não dependem deste GRANT. Tela nova que grave outra coluna reprova em
-- tests/unit/colunas-do-estabelecimento.test.ts, que compara esta lista com o código.
--
-- O campo "WhatsApp" de Configurações gravava em whatsapp_instance, que nenhum envio usa: é contato, não conexão. Ele
-- passa a gravar em shops.whatsapp, e o número já digitado é copiado para lá. whatsapp_instance fica como está, sem
-- escrita pela API: nada se perde.
--
-- public_domain também fecha: nada no sistema atende pelo domínio digitado e ele não tem prova de posse nem unicidade.
-- O campo sai de Configurações; o que já foi digitado fica guardado.
--
-- O app desta versão já usa a chave de serviço na importação do marketplace e grava o contato em shops.whatsapp: app
-- antes ou junto. O app antigo com o banco novo não salva Configurações.
-- Rollback: docs/deploy/rollback/20261124003331-desfaz-colunas-do-estabelecimento-pela-api.sql (reabre o furo).
BEGIN;
SET LOCAL lock_timeout = '10s';

UPDATE public.shops
   SET whatsapp = btrim(whatsapp_instance)
 WHERE nullif(btrim(whatsapp), '') IS NULL
   AND whatsapp_instance ~ '^[0-9+(). -]+$'
   AND length(regexp_replace(whatsapp_instance, '[^0-9]', '', 'g')) BETWEEN 10 AND 15;

COMMENT ON COLUMN public.shops.whatsapp IS
  'WhatsApp de contato, digitado em Configurações. Não é a conexão (whatsapp_instance_name).';
COMMENT ON COLUMN public.shops.whatsapp_instance IS
  'Sem uso desde a 20261124003331: guardava o contato digitado em Configurações, copiado para whatsapp.';

REVOKE UPDATE ON TABLE public.shops FROM PUBLIC, anon, authenticated;
GRANT UPDATE (
  name, phone, whatsapp, logo_url, cover_url,
  address, city, state, codigo_ibge, zip, latitude, longitude,
  cnpj, legal_name, ramos,
  instagram_url, facebook_url, tiktok_url, website_url,
  payment_methods, amenities, branding,
  marketplace_visible, bookings_enabled,
  ai_auto_reply_enabled, ai_voice_enabled, ai_voice_mode, ai_voice_profile
) ON TABLE public.shops TO authenticated;

DO $$
DECLARE
  v_abertas text;
BEGIN
  SELECT string_agg(a.attname, ', ' ORDER BY a.attname) INTO v_abertas
    FROM pg_attribute a
   WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND (has_column_privilege('anon', a.attrelid, a.attnum, 'UPDATE')
       OR (has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE')
         AND a.attname <> ALL (ARRAY[
           'name', 'phone', 'whatsapp', 'logo_url', 'cover_url', 'address', 'city', 'state', 'codigo_ibge', 'zip',
           'latitude', 'longitude', 'cnpj', 'legal_name', 'ramos', 'instagram_url', 'facebook_url', 'tiktok_url',
           'website_url', 'payment_methods', 'amenities', 'branding', 'marketplace_visible',
           'bookings_enabled', 'ai_auto_reply_enabled', 'ai_voice_enabled', 'ai_voice_mode', 'ai_voice_profile'])));
  IF v_abertas IS NOT NULL THEN
    RAISE EXCEPTION 'brizu_colunas_do_estabelecimento: a API ainda altera %', v_abertas;
  END IF;
  IF NOT has_table_privilege('service_role', 'public.shops', 'UPDATE') THEN
    RAISE EXCEPTION 'brizu_colunas_do_estabelecimento: o servidor perdeu o UPDATE em public.shops';
  END IF;
END $$;

COMMIT;
