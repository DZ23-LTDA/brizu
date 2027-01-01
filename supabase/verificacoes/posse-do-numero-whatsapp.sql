-- 20261124003122 (B2): posse do phone_number_id do WhatsApp da Meta.
-- Roda numa transação e DESFAZ tudo. Só em banco local (npm run test:db-local), como supabase_admin,
-- para fazer SET SESSION AUTHORIZATION authenticator como a API: com session_user = postgres o gatilho
-- libera (sessão direta do servidor) e a prova da dona não valeria.
--
-- Prova:
--   * a dona logada (API) não põe nem troca o phone_number_id, não grava as colunas de posse e não cria
--     linha já com número: só o servidor, que confere na Meta antes. A tabela não recebe gravação da API desde a
--     20261124003371; o gatilho é a segunda barreira, provada reabrindo a gravação só nesta transação;
--   * o servidor: número novo com prova nova fica provado; número trocado sem prova nova perde a posse;
--     gravar outra coluna mantém a posse; remover o número apaga a posse;
--   * um phone_number_id não-vazio cabe em uma linha só de WhatsApp (índice único); vazio e outro tipo
--     de integração não contam;
--   * a função do gatilho é SECURITY DEFINER e ninguém a executa direto.
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'só roda no banco local';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $f$ SELECT ('00000000-0000-4000-b110-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.deve_falhar(q text, codigo text, trecho text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE q;
  EXCEPTION WHEN OTHERS THEN
    -- 42501 também vem de RLS: exige a recusa DO GATILHO (ou do índice) pela mensagem
    IF SQLSTATE = codigo AND SQLERRM LIKE '%' || trecho || '%' THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: esperado SQLSTATE % em: %', codigo, q;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.deve_falhar(text, text, text) TO authenticated;

-- privilégios da função do gatilho
DO $acl$
BEGIN
  IF has_function_privilege('anon', 'private.brizu_guarda_posse_do_numero_whatsapp()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_guarda_posse_do_numero_whatsapp()', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_guarda_posse_do_numero_whatsapp()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: a função do gatilho da posse pode ser executada direto';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc
           WHERE oid = 'private.brizu_guarda_posse_do_numero_whatsapp()'::regprocedure) THEN
    RAISE EXCEPTION 'FALHOU: a função do gatilho da posse não é SECURITY DEFINER';
  END IF;
END $acl$;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'posse-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 2) n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Posse A', 'verif-posse-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Posse B', 'verif-posse-b', 'active', 'America/Sao_Paulo');

-- a linha da loja A, como o servidor a grava: número provado
INSERT INTO public.integration_providers
  (id, shop_id, kind, provider, enabled, config,
   phone_ownership_verified_at, phone_ownership_waba_id, phone_ownership_verified_by)
VALUES (pg_temp.id(1000), pg_temp.id(100), 'whatsapp', 'cloud_api', true,
        '{"phone_number_id": "1110001110001", "waba_id": "2220002220002"}',
        now(), '2220002220002', pg_temp.id(1));

-- 1) a dona da loja A pela API: a tabela não aceita gravação (e, desde a 20261124003386, config nem é lida)
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', pg_temp.id(1), 'role', 'authenticated')::text, true);
SELECT pg_temp.deve_falhar('UPDATE public.integration_providers SET last_status = ''x''', '42501', 'permission denied for table');
SELECT pg_temp.deve_falhar('DELETE FROM public.integration_providers', '42501', 'permission denied for table');
RESET ROLE;
RESET SESSION AUTHORIZATION;
-- e, se um dia a gravação voltar, o gatilho ainda guarda a posse
GRANT INSERT, UPDATE ON public.integration_providers TO authenticated;
CREATE POLICY prova_gravacao_da_dona ON public.integration_providers TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.deve_falhar(
  format($$UPDATE public.integration_providers
            SET config = '{"phone_number_id": "9990009990009", "waba_id": "2220002220002"}' WHERE id = %L$$, pg_temp.id(1000)),
  '42501', 'só são gravados pelo servidor');
SELECT pg_temp.deve_falhar(
  format($$UPDATE public.integration_providers SET phone_ownership_verified_at = now() + interval '1 day'
            WHERE id = %L$$, pg_temp.id(1000)),
  '42501', 'só são gravados pelo servidor');
SELECT pg_temp.deve_falhar(
  format($$UPDATE public.integration_providers SET phone_ownership_waba_id = 'outro' WHERE id = %L$$,
         pg_temp.id(1000)),
  '42501', 'só são gravados pelo servidor');
SELECT pg_temp.deve_falhar(
  format($$UPDATE public.integration_providers SET kind = 'email' WHERE id = %L$$, pg_temp.id(1000)),
  '42501', 'só são gravados pelo servidor');
SELECT pg_temp.deve_falhar(
  format($$INSERT INTO public.integration_providers (shop_id, kind, provider, config)
            VALUES (%L, 'whatsapp', 'outro', '{"phone_number_id": "9990009990009"}')$$, pg_temp.id(100)),
  '42501', 'só são gravados pelo servidor');
-- o resto da linha segue da dona (a posse não muda)
UPDATE public.integration_providers SET last_status = 'dona mexeu' WHERE id = pg_temp.id(1000);
DO $dona$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.integration_providers
                  WHERE id = pg_temp.id(1000) AND last_status = 'dona mexeu'
                    AND phone_ownership_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'FALHOU: a dona não gravou uma coluna comum, ou a posse mudou';
  END IF;
END $dona$;
-- a dona troca o WABA direto pela API: pode, mas a posse cai (trio novo exige prova nova)
UPDATE public.integration_providers SET config = '{"phone_number_id": "1110001110001", "waba_id": "7770007770007"}'
 WHERE id = pg_temp.id(1000);
DO $dona_waba$
BEGIN
  IF EXISTS (SELECT 1 FROM public.integration_providers
              WHERE id = pg_temp.id(1000)
                AND (phone_ownership_verified_at IS NOT NULL OR phone_ownership_waba_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FALHOU: a dona trocou o WABA e a posse ficou';
  END IF;
END $dona_waba$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 2) o servidor
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $servidor$
DECLARE
  r public.integration_providers;
BEGIN
  -- o servidor prova de novo o trio que a dona deixou (WABA novo)
  UPDATE public.integration_providers
     SET phone_ownership_verified_at = now(), phone_ownership_waba_id = '7770007770007',
         phone_ownership_verified_by = pg_temp.id(1)
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NULL THEN
    RAISE EXCEPTION 'FALHOU: o servidor não regravou a posse';
  END IF;
  -- token trocado sem prova nova (cifrado ou legado): a posse cai; com prova na mesma gravação, fica
  UPDATE public.integration_providers SET credentials_enc = '{"accessToken": "enc1:outro"}'
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: token cifrado trocado sem prova manteve a posse';
  END IF;
  UPDATE public.integration_providers
     SET secret_refs = '{"access_token": "legado-outro"}',
         phone_ownership_verified_at = now(), phone_ownership_waba_id = '7770007770007',
         phone_ownership_verified_by = pg_temp.id(1)
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NULL THEN
    RAISE EXCEPTION 'FALHOU: token com prova nova na mesma gravação não ficou provado';
  END IF;
  UPDATE public.integration_providers SET secret_refs = '{}'
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: token legado trocado sem prova manteve a posse';
  END IF;
  -- volta provado, com o WABA de antes, para os casos seguintes
  UPDATE public.integration_providers
     SET config = config || '{"waba_id": "2220002220002"}',
         phone_ownership_verified_at = now(), phone_ownership_waba_id = '2220002220002',
         phone_ownership_verified_by = pg_temp.id(1)
   WHERE id = pg_temp.id(1000);
  -- outra coluna: a posse fica
  UPDATE public.integration_providers SET last_status = 'ok' WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NULL THEN
    RAISE EXCEPTION 'FALHOU: gravar outra coluna apagou a posse';
  END IF;
  -- número trocado sem prova nova: a posse cai
  UPDATE public.integration_providers
     SET config = config || '{"phone_number_id": "3330003330003"}'
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NOT NULL OR r.phone_ownership_waba_id IS NOT NULL
     OR r.phone_ownership_verified_by IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: número trocado sem prova manteve a posse: %', row_to_json(r);
  END IF;
  -- número com prova nova na mesma gravação: provado
  UPDATE public.integration_providers
     SET config = config || '{"phone_number_id": "4440004440004"}',
         phone_ownership_verified_at = now(), phone_ownership_waba_id = '2220002220002',
         phone_ownership_verified_by = pg_temp.id(1)
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NULL OR r.phone_ownership_waba_id <> '2220002220002' THEN
    RAISE EXCEPTION 'FALHOU: número com prova nova não ficou provado';
  END IF;
  -- remover o número (como o removeMeta): a posse cai
  UPDATE public.integration_providers SET config = '{"state": "NOT_CONFIGURED"}', enabled = false
   WHERE id = pg_temp.id(1000) RETURNING * INTO r;
  IF r.phone_ownership_verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: remover o número manteve a posse';
  END IF;
  -- e o número volta a ser da loja A, provado
  UPDATE public.integration_providers
     SET config = '{"phone_number_id": "1110001110001", "waba_id": "2220002220002"}', enabled = true,
         phone_ownership_verified_at = now(), phone_ownership_waba_id = '2220002220002',
         phone_ownership_verified_by = pg_temp.id(1)
   WHERE id = pg_temp.id(1000);
END $servidor$;

-- 3) índice único: o mesmo número não entra em outra linha de WhatsApp, nem pelo servidor
SELECT pg_temp.deve_falhar(
  format($$INSERT INTO public.integration_providers (shop_id, kind, provider, config)
            VALUES (%L, 'whatsapp', 'cloud_api', '{"phone_number_id": "1110001110001"}')$$, pg_temp.id(200)),
  '23505', 'integration_providers_whatsapp_phone_number_id_unico');
DO $unico$
BEGIN
  -- vazio e sem número não contam; outro tipo de integração também não
  INSERT INTO public.integration_providers (shop_id, kind, provider, config) VALUES
    (pg_temp.id(200), 'whatsapp', 'cloud_api', '{"phone_number_id": ""}'),
    (pg_temp.id(200), 'whatsapp', 'evolution', '{}'),
    (pg_temp.id(200), 'email', 'qualquer', '{"phone_number_id": "1110001110001"}');
  INSERT INTO public.integration_providers (shop_id, kind, provider, config) VALUES
    (pg_temp.id(100), 'whatsapp', 'outro-vazio', '{"phone_number_id": ""}');
END $unico$;
RESET ROLE;

SELECT 'OK: posse do número do WhatsApp';
ROLLBACK;
