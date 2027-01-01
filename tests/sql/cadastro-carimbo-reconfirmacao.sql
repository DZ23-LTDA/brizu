-- R19, itens de código (migração 20261124002150):
--   * o corte "só fichas criadas até a prova" usa o carimbo do banco
--     (private.brizu_ficha_criada), não o created_at que quem cria a ficha
--     controla: a ficha retrodatada não passa; mudar o created_at depois não
--     muda nada; a ficha antiga de verdade passa;
--   * a entrada por código numa conta de telefone já confirmada e sem prova
--     (contas de antes da 002130) grava a prova, desarma a conta com senha e
--     liga — uma vez só; sem o código consumido no mesmo UPDATE, em conta com
--     e-mail, com código enviado antes da última confirmação ou em conta que já
--     tem prova, nada muda;
--   * ninguém além do dono lê a tabela do carimbo nem executa as funções.
-- Roda como supabase_admin (superusuário): as gravações do Auth são simuladas
-- com SET SESSION AUTHORIZATION supabase_auth_admin, a conexão do GoTrue — a
-- reconfirmação só vale vinda dela. Numa transação que DESFAZ tudo (ROLLBACK).
-- Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.ligado(_cliente uuid) RETURNS uuid LANGUAGE sql AS
  'SELECT auth_user_id FROM public.clients WHERE id = _cliente';
CREATE FUNCTION pg_temp.prova(_uid uuid) RETURNS text LANGUAGE sql AS
  'SELECT valor FROM private.brizu_cadastro_prova_canal WHERE user_id = _uid AND canal = ''phone''';
CREATE FUNCTION pg_temp.senha(_uid uuid) RETURNS text LANGUAGE sql AS
  'SELECT coalesce(encrypted_password, '''') FROM auth.users WHERE id = _uid';

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_rot constant uuid := gen_random_uuid();     -- rotina: corte pelo carimbo
  v_antiga constant uuid := gen_random_uuid();  -- conta antiga, entra por código
  v_admin constant uuid := gen_random_uuid();   -- confirmação regravada sem código
  v_email constant uuid := gen_random_uuid();   -- conta com e-mail
  v_velho constant uuid := gen_random_uuid();   -- código enviado antes da última confirmação
  v_provada constant uuid := gen_random_uuid(); -- já tem prova: entrar por código não desarma
  v_rest constant uuid := gen_random_uuid();    -- ficha restaurada sem carimbo
  v_loja uuid; v_loja2 uuid; v_crest uuid;
  v_cretro uuid; v_cvelha uuid; v_cantiga uuid; v_cadmin uuid; v_cemail uuid; v_cvelho uuid;
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_senha constant text := '$2a$10$abcdefghijklmnopqrstuv';
  v_carimbo timestamptz;
  r record;
BEGIN
  -- ── permissões ───────────────────────────────────────────────────────────
  IF has_table_privilege('anon', 'private.brizu_ficha_criada', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_ficha_criada', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_ficha_criada', 'UPDATE')
     OR has_table_privilege('service_role', 'private.brizu_ficha_criada', 'SELECT') THEN
    RAISE EXCEPTION 'a tabela do carimbo é só do dono';
  END IF;
  FOR r IN SELECT * FROM (VALUES ('private.brizu_ficha_carimbar()'),
                                 ('private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)'),
                                 ('public.link_newly_verified_auth_user()')) AS t(f) LOOP
    IF has_function_privilege('anon', r.f, 'EXECUTE') OR has_function_privilege('authenticated', r.f, 'EXECUTE')
       OR has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ninguém além do dono executa %', r.f;
    END IF;
  END LOOP;

  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'carimbo-dona-' || v_tag || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Carimbo 1', 'carimbo-1-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Carimbo 2', 'carimbo-2-' || v_tag) RETURNING id INTO v_loja2;

  -- ── o carimbo é do banco ─────────────────────────────────────────────────
  -- ficha criada AGORA com created_at de dois dias atrás
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'RETRO', '11966661501', now() - interval '2 days') RETURNING id INTO v_cretro;
  SELECT criado_em INTO v_carimbo FROM private.brizu_ficha_criada WHERE client_id = v_cretro;
  IF v_carimbo IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'o carimbo deveria ser o horário da transação do INSERT, não o created_at fornecido (veio %)', v_carimbo;
  END IF;
  UPDATE public.clients SET created_at = now() - interval '3 days' WHERE id = v_cretro;
  IF (SELECT criado_em FROM private.brizu_ficha_criada WHERE client_id = v_cretro) IS DISTINCT FROM v_carimbo THEN
    RAISE EXCEPTION 'mudar o created_at da ficha não pode mexer no carimbo';
  END IF;
  -- ficha antiga de verdade (o carimbo é posto no passado, como o das fichas de antes)
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja2, 'VELHA', '11966661501') RETURNING id INTO v_cvelha;
  UPDATE private.brizu_ficha_criada SET criado_em = now() - interval '2 days' WHERE client_id = v_cvelha;

  -- conta sem senha, com prova do número e pendência aberta há uma hora
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_rot, '5511966661501', now() - interval '1 hour', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_rot, 'phone', '11966661501');
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, valor, criado_em)
  VALUES (v_rot, 'phone', '11966661501', now() - interval '1 hour');
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_cretro) IS NOT NULL THEN
    RAISE EXCEPTION 'a ficha retrodatada (criada depois da pendência) não pode passar no corte';
  END IF;
  IF pg_temp.ligado(v_cvelha) IS DISTINCT FROM v_rot THEN
    RAISE EXCEPTION 'a ficha criada antes da pendência deveria ligar pela rotina';
  END IF;
  -- ficha gravada com os gatilhos desligados e created_at retrodatado: sem
  -- carimbo, a rotina NÃO a liga (falha fechada)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'SEM CARIMBO', '11966661507', now() - interval '2 days') RETURNING id INTO v_crest;
  SET LOCAL session_replication_role = origin;
  IF EXISTS (SELECT 1 FROM private.brizu_ficha_criada WHERE client_id = v_crest) THEN
    RAISE EXCEPTION 'com os gatilhos desligados não há carimbo (premissa do teste)';
  END IF;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_rest, '5511966661507', now() - interval '1 hour', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_rest, 'phone', '11966661507');
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, valor, criado_em)
  VALUES (v_rest, 'phone', '11966661507', now() - interval '1 hour');
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_crest) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha sem carimbo não pode passar no corte da rotina, nem com created_at antigo';
  END IF;

  -- ── a próxima entrada por código libera a conta antiga ───────────────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'ANTIGA', '11966661502') RETURNING id INTO v_cantiga;
  -- conta de antes da 002130: confirmada, com a senha do /otp, sem prova, com a marca
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_antiga, '5511966661502', v_senha, now() - interval '3 hours', now() - interval '2 hours', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_requer_prova_nova(v_antiga, 'phone', 'conta com senha');
  -- /otp: código novo; /verify: confirmação regravada e código consumido no mesmo UPDATE
  UPDATE auth.users SET confirmation_sent_at = now() - interval '1 minute', confirmation_token = 'codigo-' || v_tag
   WHERE id = v_antiga;
  -- o MESMO padrão feito pelo SQL do painel (sessão de superusuário): não vale
  UPDATE auth.users SET phone_confirmed_at = now() - interval '30 seconds', confirmation_token = '' WHERE id = v_antiga;
  IF pg_temp.ligado(v_cantiga) IS NOT NULL OR pg_temp.prova(v_antiga) IS NOT NULL OR pg_temp.senha(v_antiga) <> v_senha THEN
    RAISE EXCEPTION 'o padrão da reconfirmação montado fora do GoTrue não pode valer como prova';
  END IF;
  -- agora pela conexão do GoTrue: código novo e /verify
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET confirmation_sent_at = now() - interval '10 seconds', confirmation_token = 'codigo2-' || v_tag
   WHERE id = v_antiga;
  UPDATE auth.users SET phone_confirmed_at = now(), confirmation_token = '' WHERE id = v_antiga;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cantiga) IS DISTINCT FROM v_antiga OR pg_temp.prova(v_antiga) IS DISTINCT FROM '11966661502'
     OR pg_temp.senha(v_antiga) <> ''
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_antiga) THEN
    RAISE EXCEPTION 'a entrada por código deveria gravar a prova, desarmar e ligar a conta antiga';
  END IF;

  -- confirmação regravada SEM consumir um código (por exemplo pelo painel): nada
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'ADMIN', '11966661503') RETURNING id INTO v_cadmin;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_admin, '5511966661503', v_senha, now() - interval '1 minute', now() - interval '2 hours', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_admin;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cadmin) IS NOT NULL OR pg_temp.prova(v_admin) IS NOT NULL OR pg_temp.senha(v_admin) <> v_senha THEN
    RAISE EXCEPTION 'sem código consumido no mesmo UPDATE, a reconfirmação não vale';
  END IF;

  -- conta com e-mail (confirmation_sent_at pode ser do link do e-mail): nada
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'EMAIL', '11966661504') RETURNING id INTO v_cemail;
  INSERT INTO auth.users (id, email, phone, encrypted_password, confirmation_sent_at, email_confirmed_at,
                          phone_confirmed_at, raw_app_meta_data)
  VALUES (v_email, 'carimbo-email-' || v_tag || '@teste.invalid', '5511966661504', v_senha,
          now() - interval '3 hours', now() - interval '3 hours', now() - interval '2 hours', '{"provider":"email"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET confirmation_sent_at = now() - interval '1 minute', confirmation_token = 'codigo-e-' || v_tag
   WHERE id = v_email;
  UPDATE auth.users SET phone_confirmed_at = now(), confirmation_token = '' WHERE id = v_email;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cemail) IS NOT NULL OR pg_temp.prova(v_email) IS NOT NULL OR pg_temp.senha(v_email) <> v_senha THEN
    RAISE EXCEPTION 'em conta com e-mail a reconfirmação do telefone não vale';
  END IF;

  -- código enviado ANTES da última confirmação: não é um código novo
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'VELHO', '11966661505') RETURNING id INTO v_cvelho;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, confirmation_token,
                          phone_confirmed_at, raw_app_meta_data)
  VALUES (v_velho, '5511966661505', v_senha, now() - interval '3 hours', 'codigo-v-' || v_tag,
          now() - interval '2 hours', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now(), confirmation_token = '' WHERE id = v_velho;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cvelho) IS NOT NULL OR pg_temp.prova(v_velho) IS NOT NULL OR pg_temp.senha(v_velho) <> v_senha THEN
    RAISE EXCEPTION 'código enviado antes da última confirmação não é prova nova';
  END IF;

  -- conta que JÁ tem prova do número: entrar por código não desarma de novo
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_provada, '5511966661506', v_senha, now() - interval '3 hours', now() - interval '2 hours', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_provada, 'phone', '11966661506');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET confirmation_sent_at = now() - interval '1 minute', confirmation_token = 'codigo-p-' || v_tag
   WHERE id = v_provada;
  UPDATE auth.users SET phone_confirmed_at = now(), confirmation_token = '' WHERE id = v_provada;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.senha(v_provada) <> v_senha THEN
    RAISE EXCEPTION 'conta que já tem prova não é desarmada a cada entrada por código';
  END IF;
END;
$$;

ROLLBACK;
