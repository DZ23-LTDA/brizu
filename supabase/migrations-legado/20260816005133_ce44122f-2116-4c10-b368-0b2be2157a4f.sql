-- Last resort: Create user via Supabase internal signup function if available, 
-- or just fix the salt by using a standard BF hash that auth-server usually accepts.
-- Some Supabase versions expect $2a$10$ or $2y$10$.
UPDATE auth.users 
SET encrypted_password = crypt('789KK789', gen_salt('bf', 10)),
    email_confirmed_at = now(),
    updated_at = now(),
    last_sign_in_at = NULL,
    raw_app_meta_data = '{"provider":"email","providers":["email"]}',
    raw_user_meta_data = '{"full_name":"Leandro Prado"}',
    aud = 'authenticated',
    role = 'authenticated',
    instance_id = '00000000-0000-0000-0000-000000000000'
WHERE email = 'teste@teste.com.br';
