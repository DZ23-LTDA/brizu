-- Drop redundant roles to avoid confusion
DELETE FROM public.user_roles 
WHERE user_id = 'd6344725-d657-4cd0-8749-2007b596e788' 
AND role IN ('user', 'customer');

-- Ensure password is set correctly and email is confirmed
UPDATE auth.users 
SET 
    encrypted_password = crypt('789KK789', gen_salt('bf')), 
    email_confirmed_at = now(),
    last_sign_in_at = NULL,
    raw_app_meta_data = '{"provider":"email","providers":["email"]}',
    raw_user_meta_data = '{"full_name":"Leandro Prado"}'
WHERE email = 'teste@teste.com.br';

-- Ensure profile exists
INSERT INTO public.profiles (id, full_name, locale)
VALUES ('d6344725-d657-4cd0-8749-2007b596e788', 'Leandro Prado', 'pt-BR')
ON CONFLICT (id) DO UPDATE SET full_name = 'Leandro Prado';

-- Ensure shop exists and is linked correctly
-- Note: owner_id is in shops table, not shop_id in profiles
UPDATE public.shops 
SET owner_id = 'd6344725-d657-4cd0-8749-2007b596e788',
    plan_status = 'active',
    plan = 'free'
WHERE slug = 'barbearia-leandro-teste';

-- Final verification
SELECT id, email, email_confirmed_at FROM auth.users WHERE email = 'teste@teste.com.br';
