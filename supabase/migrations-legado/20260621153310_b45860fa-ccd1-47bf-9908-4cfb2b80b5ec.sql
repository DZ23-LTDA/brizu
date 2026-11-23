
-- 1) Atualiza/define senha do super admin
DO $$
DECLARE _uid uuid;
BEGIN
  SELECT id INTO _uid FROM auth.users WHERE lower(email) = 'zodyprado@gmail.com' LIMIT 1;

  IF _uid IS NULL THEN
    _uid := gen_random_uuid();
    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at,
      raw_app_meta_data, raw_user_meta_data, confirmation_token,
      recovery_token, email_change_token_new, email_change
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', _uid, 'authenticated', 'authenticated',
      'zodyprado@gmail.com', crypt('789kk789', gen_salt('bf')),
      now(), now(), now(),
      jsonb_build_object('provider','email','providers',jsonb_build_array('email')),
      jsonb_build_object('full_name','Super Admin'),
      '', '', '', ''
    );
    INSERT INTO auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
    VALUES (gen_random_uuid(), _uid,
      jsonb_build_object('sub', _uid::text, 'email', 'zodyprado@gmail.com', 'email_verified', true),
      'email', _uid::text, now(), now(), now());
  ELSE
    UPDATE auth.users
    SET encrypted_password = crypt('789kk789', gen_salt('bf')),
        email_confirmed_at = COALESCE(email_confirmed_at, now()),
        updated_at = now()
    WHERE id = _uid;
  END IF;
END $$;

-- 2) Cria 3 usuários de teste (idempotente)
DO $$
DECLARE
  _email text;
  _uid uuid;
  _emails text[] := ARRAY['teste1@dz23.app','teste2@dz23.app','teste3@dz23.app'];
BEGIN
  FOREACH _email IN ARRAY _emails LOOP
    SELECT id INTO _uid FROM auth.users WHERE lower(email) = _email LIMIT 1;
    IF _uid IS NULL THEN
      _uid := gen_random_uuid();
      INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password,
        email_confirmed_at, created_at, updated_at,
        raw_app_meta_data, raw_user_meta_data, confirmation_token,
        recovery_token, email_change_token_new, email_change
      ) VALUES (
        '00000000-0000-0000-0000-000000000000', _uid, 'authenticated', 'authenticated',
        _email, crypt('Teste@123', gen_salt('bf')),
        now(), now(), now(),
        jsonb_build_object('provider','email','providers',jsonb_build_array('email')),
        jsonb_build_object('full_name', initcap(split_part(_email,'@',1))),
        '', '', '', ''
      );
      INSERT INTO auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
      VALUES (gen_random_uuid(), _uid,
        jsonb_build_object('sub', _uid::text, 'email', _email, 'email_verified', true),
        'email', _uid::text, now(), now(), now());
    ELSE
      UPDATE auth.users
      SET encrypted_password = crypt('Teste@123', gen_salt('bf')),
          email_confirmed_at = COALESCE(email_confirmed_at, now()),
          updated_at = now()
      WHERE id = _uid;
    END IF;
  END LOOP;
END $$;
