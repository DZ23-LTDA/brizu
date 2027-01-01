-- Prova e ligação pelo telefone DA CONTA (migração 20261124002440, R43):
--   estrutura: private.brizu_cadastro_fone_da_conta só do dono; a confirmação
--     do Auth, a ligação e o agendamento usam o telefone da conta pela regra
--     da conta;
--   casos da regra da conta: 55 + DDD + número válido -> forma canônica; o
--     resto (inclusive "79991234567", que no Auth é +7) -> NULL;
--   (b) conta de fora do Brasil cujo número tem cara de DDD brasileiro: no
--     cadastro por código e na troca com código, nenhuma prova é gravada e a
--     ficha brasileira de mesmos dígitos não é ligada; uma ficha nova gravada
--     pela própria conta também não liga (nem com prova antiga gravada);
--   (a) o padrão da troca com código montado por SQL de administrador (fora da
--     conexão do Auth) não grava prova nem liga e deixa "requer prova nova";
--   controle: a conta do Brasil prova e liga como antes (cadastro, troca e
--     ficha nova).
-- Roda como supabase_admin (simula o GoTrue com SET SESSION AUTHORIZATION
-- supabase_auth_admin), numa transação que DESFAZ tudo (ROLLBACK). Só em banco
-- local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.ligado(_ficha uuid) RETURNS uuid LANGUAGE sql AS
  'SELECT auth_user_id FROM public.clients WHERE id = _ficha';
CREATE FUNCTION pg_temp.prova(_uid uuid) RETURNS text LANGUAGE sql AS
  'SELECT valor FROM private.brizu_cadastro_prova_canal WHERE user_id = _uid AND canal = ''phone''';

-- 1. estrutura e casos
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege(p, 'private.brizu_cadastro_fone_da_conta(text)', 'EXECUTE'),
    p || ' executa brizu_cadastro_fone_da_conta')
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS p;
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.link_newly_verified_auth_user()'::regprocedure),
                                         'session_user = ''supabase_auth_admin''', 'g')) >= 3,
    'a confirmação do Auth não exige a conexão do Auth nos dois padrões da troca');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'book_appointment_guest'
                   AND p.prosrc NOT LIKE '%brizu_cadastro_fone_da_conta(u.phone) = _fone%')
    AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'book_appointment_guest'),
    'book_appointment_guest compara o telefone da conta pela canônica da ficha');
  -- nenhuma função de prova/ligação lê o telefone DA CONTA pela canônica da
  -- ficha (que aceita "79991234567" como DDD 79)
  FOR r IN SELECT p.oid::regprocedure AS f
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE (n.nspname, p.proname) IN (
                    ('public', 'link_newly_verified_auth_user'),
                    ('private', 'brizu_cadastro_ligar_canal'), ('private', 'brizu_cadastro_ligar'),
                    ('private', 'brizu_cadastro_ficha_decidir'), ('private', 'brizu_cadastro_ficha_liga_conta'),
                    ('private', 'brizu_cadastro_reprocessar_desarme'), ('private', 'brizu_cadastro_provas_retroativas'),
                    ('public', 'book_appointment_guest'))
  LOOP
    PERFORM pg_temp.confere(
      pg_get_functiondef(r.f) NOT LIKE '%brizu_cadastro_fone_nacional(u.phone)%'
      -- (ficha_liga_conta é gatilho de clients: ali NEW.phone é a ficha, não a conta)
      AND (pg_get_functiondef(r.f) NOT LIKE '%brizu_cadastro_fone_nacional(NEW.phone)%'
           OR r.f::text = 'private.brizu_cadastro_ficha_liga_conta()'),
      r.f::text || ' lê o telefone da conta pela canônica da ficha');
  END LOOP;
  PERFORM pg_temp.confere(
    pg_get_functiondef('private.brizu_cadastro_ficha_liga_conta()'::regprocedure) NOT LIKE '%u.phone IN (''55'' || _fone, _fone)%'
      AND pg_get_functiondef('private.brizu_cadastro_ficha_liga_conta()'::regprocedure) NOT LIKE '%WHERE u.phone = ''55'' || _fone%'
      AND pg_get_functiondef('private.brizu_cadastro_ficha_liga_conta()'::regprocedure)
            LIKE '%u.phone = ANY (private.brizu_fone_na_conta(_fone))%',
    'a ficha nova procura a conta pelo número com o 55, com e sem o nono dígito (R49)');
  FOR r IN SELECT * FROM (VALUES
      ('5511987654321', '11987654321'),
      ('+55 (11) 98765-4321', '11987654321'),
      ('551133334444', '1133334444'),
      ('79991234567', NULL),        -- +7 999 123 4567 no Auth
      ('14155552671', NULL),        -- +1
      ('11987654321', NULL),        -- sem o 55 (o Auth sempre guarda o país)
      ('5500987654321', NULL),      -- DDD 00
      ('', NULL)) AS t(entrada, esperado)
  LOOP
    PERFORM pg_temp.confere(private.brizu_cadastro_fone_da_conta(r.entrada) IS NOT DISTINCT FROM r.esperado,
      format('fone_da_conta(%L) = %L, esperado %L', r.entrada, private.brizu_cadastro_fone_da_conta(r.entrada), r.esperado));
  END LOOP;
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_da_conta(NULL) IS NULL, 'fone_da_conta(NULL)');
END $$;

-- 2. comportamento
DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja uuid;
  v_ru1 uuid := gen_random_uuid();  -- conta +7, cadastro por código
  v_br1 uuid := gen_random_uuid();  -- conta do Brasil, cadastro por código
  v_ru2 uuid := gen_random_uuid();  -- conta que troca para um +7 com código
  v_adm uuid := gen_random_uuid();  -- troca montada por SQL de administrador
  v_br2 uuid := gen_random_uuid();  -- conta do Brasil, troca com código
  v_ru3 uuid := gen_random_uuid();  -- conta +7 com prova antiga, grava ficha
  v_br3 uuid := gen_random_uuid();  -- conta do Brasil com prova, grava ficha
  v_sen uuid := gen_random_uuid();  -- conta com senha, troca com código pelo Auth
  v_ru4 uuid := gen_random_uuid();  -- conta +7 com senha, duas entradas por código
  v_ru5 uuid := gen_random_uuid(); v_br5 uuid := gen_random_uuid();  -- mesmos dígitos, confirmação
  v_ru6 uuid := gen_random_uuid(); v_br6 uuid := gen_random_uuid();  -- mesmos dígitos, ficha nova
  c_ru1 uuid; c_br1 uuid; c_ru2 uuid; c_adm uuid; c_br2 uuid; c_ru3 uuid; c_br3 uuid; c_sen uuid;
  c_conf uuid; c_conf2 uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'r43-dona-' || v_dona || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova R43', 'prova-r43-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  -- fichas brasileiras (DDD 79 e 11), sem conta
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'RU1 alvo DDD 79', '79991234567') RETURNING id INTO c_ru1;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'BR1', '11977774401') RETURNING id INTO c_br1;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'RU2 alvo DDD 79', '79991234500') RETURNING id INTO c_ru2;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'ADM', '11977774402') RETURNING id INTO c_adm;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'BR2', '11977774403') RETURNING id INTO c_br2;

  -- (b) cadastro por código de uma conta +7 cujo número parece DDD 79
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_ru1, '79991234567', now() - interval '1 minute', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_ru1;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.prova(v_ru1) IS NULL AND pg_temp.ligado(c_ru1) IS NULL,
    'conta +7 confirmada por código provou ou ligou a ficha brasileira DDD 79');
  -- controle: a conta do Brasil prova e liga
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_br1, '5511977774401', now() - interval '1 minute', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_br1;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.prova(v_br1) = '11977774401' AND pg_temp.ligado(c_br1) = v_br1,
    'conta do Brasil confirmada por código não provou ou não ligou');

  -- (b) troca com código para um +7 de cara de DDD 79
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_ru2, 'r43-ru2-' || v_ru2 || '@teste.invalid', '{"provider":"email"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_change = '79991234500', phone_change_sent_at = now() WHERE id = v_ru2;
  UPDATE auth.users SET phone = '79991234500', phone_change = '', phone_confirmed_at = now() WHERE id = v_ru2;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.prova(v_ru2) IS NULL AND pg_temp.ligado(c_ru2) IS NULL,
    'troca com código para um +7 provou ou ligou a ficha brasileira DDD 79');

  -- (a) o padrão da troca com código montado por SQL de administrador
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_adm, 'r43-adm-' || v_adm || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET phone_change = '5511977774402', phone_change_sent_at = now() WHERE id = v_adm;
  UPDATE auth.users SET phone = '5511977774402', phone_change = '', phone_confirmed_at = now() WHERE id = v_adm;
  PERFORM pg_temp.confere(pg_temp.prova(v_adm) IS NULL AND pg_temp.ligado(c_adm) IS NULL,
    'o padrão da troca montado fora do Auth provou ou ligou');
  PERFORM pg_temp.confere(
    coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_adm AND canal = 'phone'), '')
      = 'requer prova nova: troca de telefone sem código',
    'o padrão da troca montado fora do Auth não deixou o canal em requer prova nova');
  -- controle: a mesma troca pela conexão do Auth prova e liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_br2, 'r43-br2-' || v_br2 || '@teste.invalid', '{"provider":"email"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_change = '5511977774403', phone_change_sent_at = now() WHERE id = v_br2;
  UPDATE auth.users SET phone = '5511977774403', phone_change = '', phone_confirmed_at = now() WHERE id = v_br2;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.prova(v_br2) = '11977774403' AND pg_temp.ligado(c_br2) = v_br2,
    'troca com código pelo Auth não provou ou não ligou');
  -- controle: conta COM senha, troca com código pelo Auth: liga e não desarma
  -- (a senha fica; decisão da rodada 4 da 20261124002130)
  INSERT INTO auth.users (id, email, encrypted_password, raw_app_meta_data)
  VALUES (v_sen, 'r43-sen-' || v_sen || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv', '{"provider":"email"}');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'SEN', '11977774405') RETURNING id INTO c_sen;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_change = '5511977774405', phone_change_sent_at = now() WHERE id = v_sen;
  UPDATE auth.users SET phone = '5511977774405', phone_change = '', phone_confirmed_at = now() WHERE id = v_sen;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.ligado(c_sen) = v_sen
                          AND (SELECT encrypted_password FROM auth.users WHERE id = v_sen) = '$2a$10$abcdefghijklmnopqrstuv',
    'conta com senha e troca com código pelo Auth não ligou ou teve a senha apagada');

  -- (b) ficha nova gravada pela própria conta +7, mesmo com uma prova antiga do
  -- número lido como DDD 79 (dado de antes da 2440): não liga
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_ru3, '79991234599', now() - interval '1 day', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_ru3, 'phone', '79991234599');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ru3, 'role', 'authenticated')::text, true);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'RU3 ficha nova', '79991234599') RETURNING id INTO c_ru3;
  PERFORM set_config('request.jwt.claims', NULL, true);
  PERFORM pg_temp.confere(pg_temp.ligado(c_ru3) IS NULL,
    'ficha nova gravada pela conta +7 foi ligada pelo telefone');
  -- controle: a conta do Brasil com prova grava a ficha e ela liga
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_br3, '5511977774404', now() - interval '1 day', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_br3, 'phone', '11977774404');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_br3, 'role', 'authenticated')::text, true);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'BR3 ficha nova', '11977774404') RETURNING id INTO c_br3;
  PERFORM set_config('request.jwt.claims', NULL, true);
  PERFORM pg_temp.confere(pg_temp.ligado(c_br3) = v_br3,
    'ficha nova gravada pela conta do Brasil com prova não ligou');

  -- conta +7 COM senha que entra por código duas vezes (cadastro e reentrada):
  -- a senha não é apagada (nem a cada entrada), porque nenhum ramo de telefone
  -- tenta provar um número de fora do Brasil (achado ALTO do Codex, rodada 1)
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_ru4, '79991234588', '$2a$10$abcdefghijklmnopqrstuv', clock_timestamp() - interval '2 minutes', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = clock_timestamp() - interval '1 minute' WHERE id = v_ru4;
  UPDATE auth.users SET confirmation_sent_at = clock_timestamp() - interval '10 seconds', confirmation_token = 'codigo-r43' WHERE id = v_ru4;
  UPDATE auth.users SET phone_confirmed_at = clock_timestamp(), confirmation_token = '' WHERE id = v_ru4;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere((SELECT encrypted_password FROM auth.users WHERE id = v_ru4) = '$2a$10$abcdefghijklmnopqrstuv'
                          AND pg_temp.prova(v_ru4) IS NULL,
    'conta +7 com senha teve a senha apagada ou ganhou prova ao entrar por código');

  -- falso conflito: a conta +7 de mesmos dígitos NÃO é dona do número
  -- brasileiro; a conta do Brasil (55 + o número) confirma e liga a ficha
  -- (achado MÉDIO do Codex e do DeepSeek, rodada 1)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Alvo comum', '79991234577') RETURNING id INTO c_conf;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_ru5, '79991234577', now() - interval '1 day', '{"provider":"phone"}');
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_br5, '5579991234577', now() - interval '1 minute', '{"provider":"phone"}');
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_br5;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.ligado(c_conf) = v_br5,
    'a conta +7 de mesmos dígitos bloqueou a ligação da conta do Brasil dona do número');
  -- o mesmo na ficha nova gravada pela sessão da conta do Brasil
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_ru6, '79991234566', now() - interval '1 day', '{"provider":"phone"}');
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_br6, '5579991234566', now() - interval '1 day', '{"provider":"phone"}');
  PERFORM private.brizu_cadastro_registrar_prova(v_br6, 'phone', '79991234566');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_br6, 'role', 'authenticated')::text, true);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha nova comum', '79991234566') RETURNING id INTO c_conf2;
  PERFORM set_config('request.jwt.claims', NULL, true);
  PERFORM pg_temp.confere(pg_temp.ligado(c_conf2) = v_br6,
    'a conta +7 de mesmos dígitos bloqueou a ficha nova da conta do Brasil');
END $$;

-- 3. dado de antes (decisão do orquestrador, opção A): só sai o vínculo que não
-- pode ter vindo do e-mail; os outros ficam
DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja uuid;
  u1 uuid := gen_random_uuid();  -- +7 com prova do número lido como DDD 79, ficha sem e-mail -> SAI
  u2 uuid := gen_random_uuid();  -- +7 com prova, ficha com o e-mail confirmado da conta -> FICA (e-mail)
  u3 uuid := gen_random_uuid();  -- +7 com prova, ficha de OUTRO número -> FICA
  u4 uuid := gen_random_uuid();  -- conta do Brasil com prova, ficha do número dela -> FICA
  u5 uuid := gen_random_uuid();  -- +7 sem prova, ficha do número lido como DDD 79 -> FICA
  u6 uuid := gen_random_uuid();  -- +7 com prova de OUTRO número (não o lido), ficha desse número -> FICA
  u7 uuid := gen_random_uuid();  -- +7, ficha com e-mail (igual ao da conta, NÃO confirmado) -> FICA (para a dona)
  u8 uuid := gen_random_uuid();  -- +7 que trocou de e-mail; a ficha guarda o e-mail antigo -> FICA (achado do Codex r3)
  f1 uuid; f2 uuid; f3 uuid; f4 uuid; f5 uuid; f6 uuid; f7 uuid; f8 uuid;
  r jsonb;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'r43d-dona-' || v_dona || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova R43 desliga', 'prova-r43d-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at) VALUES
    (u1, 'r43d-u1-' || u1 || '@teste.invalid', now(), '79991230441', now()),
    (u2, 'r43d-u2-' || u2 || '@teste.invalid', now(), '79991230442', now()),
    (u3, 'r43d-u3-' || u3 || '@teste.invalid', now(), '79991230443', now()),
    (u4, 'r43d-u4-' || u4 || '@teste.invalid', now(), '5511977770444', now()),
    (u5, 'r43d-u5-' || u5 || '@teste.invalid', now(), '79991230445', now()),
    (u6, 'r43d-u6-' || u6 || '@teste.invalid', now(), '79991230446', now()),
    (u7, 'r43d-u7-' || u7 || '@teste.invalid', NULL, '79991230447', now()),
    (u8, 'r43d-u8-novo-' || u8 || '@teste.invalid', now(), '79991230448', now());
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES
    (u1, 'phone', '79991230441'), (u2, 'phone', '79991230442'), (u3, 'phone', '79991230443'),
    (u4, 'phone', '11977770444'), (u6, 'phone', '11977770446'), (u7, 'phone', '79991230447'),
    (u8, 'phone', '79991230448');
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F1', '79991230441', NULL, u1) RETURNING id INTO f1;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F2', '79991230442', 'r43d-u2-' || u2 || '@teste.invalid', u2) RETURNING id INTO f2;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F3', '11977770443', NULL, u3) RETURNING id INTO f3;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F4', '11977770444', NULL, u4) RETURNING id INTO f4;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F5', '79991230445', NULL, u5) RETURNING id INTO f5;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F6', '11977770446', NULL, u6) RETURNING id INTO f6;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F7', '79991230447', 'r43d-u7-' || u7 || '@teste.invalid', u7) RETURNING id INTO f7;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id) VALUES
    (v_loja, 'F8', '79991230448', 'r43d-u8-antigo-' || u8 || '@teste.invalid', u8) RETURNING id INTO f8;

  UPDATE public.clients SET updated_at = now() - interval '1 day' WHERE shop_id = v_loja;
  r := private.brizu_r43_desligar_fichas();

  PERFORM pg_temp.confere(pg_temp.ligado(f1) IS NULL, 'F1 (vínculo só pelo número lido como DDD 79) não saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f7) = u7, 'F7 (ficha com e-mail: origem incerta, fica para a dona) saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f8) = u8,
    'F8 (ligada pelo e-mail antigo de uma conta que trocou de e-mail) saiu');
  PERFORM pg_temp.confere((SELECT updated_at FROM public.clients WHERE id = f1) = now(),
    'F1 desligada sem atualizar updated_at');
  PERFORM pg_temp.confere(pg_temp.ligado(f2) = u2, 'F2 (vínculo legítimo pelo e-mail confirmado) saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f3) = u3, 'F3 (ficha de outro número) saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f4) = u4, 'F4 (conta do Brasil) saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f5) = u5, 'F5 (conta sem prova) saiu');
  PERFORM pg_temp.confere(pg_temp.ligado(f6) = u6, 'F6 (prova de outro número, não o lido) saiu');
  PERFORM pg_temp.confere(
    (SELECT array_agg(client_id ORDER BY client_id) FROM private.brizu_r43_fichas_desligadas
      WHERE user_id IN (u1, u2, u3, u4, u5, u6, u7, u8))
      = ARRAY[f1],
    'a auditoria não guardou exatamente F1');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'private' AND table_name = 'brizu_r43_fichas_desligadas'
                   AND column_name NOT IN ('client_id', 'user_id', 'desligada_em')),
    'a auditoria guarda mais que ids e data');
  PERFORM pg_temp.confere(
    pg_temp.prova(u1) IS NULL AND pg_temp.prova(u2) IS NULL AND pg_temp.prova(u3) IS NULL AND pg_temp.prova(u7) IS NULL
    AND pg_temp.prova(u8) IS NULL
    AND pg_temp.prova(u4) = '11977770444' AND pg_temp.prova(u6) = '11977770446',
    'provas: as do número lido como brasileiro não saíram ou saiu prova que devia ficar');
  PERFORM pg_temp.confere((r ->> 'desligadas')::int >= 1 AND (r ->> 'ficam')::int >= 6,
    'contagens do aviso erradas: ' || r::text);
  PERFORM pg_temp.confere(NOT has_function_privilege(p, 'private.brizu_r43_desligar_fichas()', 'EXECUTE'),
    p || ' executa brizu_r43_desligar_fichas')
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS p;
END $$;

ROLLBACK;
