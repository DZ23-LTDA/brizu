-- Reset password using a known hash format that works well with Supabase Auth
UPDATE auth.users 
SET encrypted_password = crypt('789KK789', gen_salt('bf', 10))
WHERE email = 'teste@teste.com.br';
