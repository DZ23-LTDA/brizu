-- Login por senha para os usuários de teste do e2e: UM trecho para todas as
-- fixtures (agendamento-cliente-e-dona.sql, agenda-expediente.sql). O executor
-- envia este arquivo ANTES da fixture, na mesma conexão do psql; a função é
-- temporária (pg_temp) e some quando a conexão fecha.
--
-- pg_temp.e2e_login_por_senha(id, email, senha, criar) deixa o usuário pronto
-- para entrar com e-mail e senha no GoTrue: colunas de token como string vazia,
-- e-mail confirmado, provedor "email" e a identidade "email" (sem isso o GoTrue
-- devolve 500).
--   criar = false: o usuário TEM de existir com esse id e esse e-mail (os da
--                  semente do CI); se não existir, recusa;
--   criar = true:  o usuário nasce com esse id e esse e-mail (a fixture recusa
--                  antes se ele já existir).
-- A senha vem de quem chama, sorteada no banco (gen_random_bytes): nenhum
-- comando a leva como texto, e nada aqui a imprime.
-- Só roda em banco marcado como local, nunca em produção.

CREATE FUNCTION pg_temp.e2e_login_por_senha(p_id uuid, p_email text, p_senha text, p_criar boolean)
RETURNS void
LANGUAGE plpgsql
AS $login$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF coalesce(length(p_senha), 0) < 16 THEN
    RAISE EXCEPTION 'recusado: senha do e2e curta demais (mínimo 16)';
  END IF;
  IF p_criar THEN
    -- nasce COMPLETO num INSERT só: o gatilho AFTER INSERT de auth.users
    -- (on_auth_user_created, 20261124002020) já vê as colunas e os metadados
    INSERT INTO auth.users (id, email, instance_id, aud, role, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            confirmation_token, recovery_token, email_change_token_new,
                            email_change, email_change_token_current, phone_change,
                            phone_change_token, reauthentication_token,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES (p_id, p_email, '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', extensions.crypt(p_senha, extensions.gen_salt('bf')),
            now(), now(), now(), '', '', '', '', '', '', '', '',
            '{"provider":"email","providers":["email"]}'::jsonb,
            '{"email_verified":true}'::jsonb);
  ELSE
    UPDATE auth.users
       SET instance_id = '00000000-0000-0000-0000-000000000000',
           aud = 'authenticated', role = 'authenticated',
           encrypted_password = extensions.crypt(p_senha, extensions.gen_salt('bf')),
           email_confirmed_at = coalesce(email_confirmed_at, now()),
           created_at = coalesce(created_at, now()), updated_at = now(),
           confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '',
           phone_change_token = '', reauthentication_token = '',
           raw_app_meta_data = '{"provider":"email","providers":["email"]}'::jsonb,
           raw_user_meta_data = '{"email_verified":true}'::jsonb
     WHERE id = p_id AND email = p_email;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'semente sem o usuário %', p_email;
    END IF;
  END IF;
  INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider,
                               last_sign_in_at, created_at, updated_at)
  VALUES (gen_random_uuid(), p_id::text, p_id,
          jsonb_build_object('sub', p_id::text, 'email', p_email,
                             'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now())
  ON CONFLICT (provider_id, provider) DO NOTHING;
END;
$login$;
