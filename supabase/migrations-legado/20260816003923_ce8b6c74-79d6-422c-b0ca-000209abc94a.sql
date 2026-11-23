-- Criação do usuário de teste Leandro Prado
DO $$
DECLARE
    new_user_id UUID := gen_random_uuid();
    new_shop_id UUID := gen_random_uuid();
BEGIN
    -- 1. Criar usuário no auth.users
    INSERT INTO auth.users (
        id, email, raw_app_meta_data, raw_user_meta_data, is_super_admin, 
        encrypted_password, email_confirmed_at, created_at, updated_at,
        instance_id, aud, role
    )
    SELECT 
        new_user_id,
        'teste@teste.com.br',
        '{"provider":"email","providers":["email"]}',
        '{"full_name":"Leandro Prado"}',
        false,
        crypt('789KK789', gen_salt('bf')),
        now(),
        now(),
        now(),
        '00000000-0000-0000-0000-000000000000',
        'authenticated',
        'authenticated'
    WHERE NOT EXISTS (SELECT 1 FROM auth.users WHERE email = 'teste@teste.com.br');

    -- Tenta pegar o ID se já existir
    SELECT id INTO new_user_id FROM auth.users WHERE email = 'teste@teste.com.br';

    -- 2. Criar Shop de teste
    INSERT INTO public.shops (id, name, slug, owner_id, whatsapp_status)
    SELECT 
        new_shop_id,
        'Barbearia Leandro Teste',
        'barbearia-leandro-teste',
        new_user_id,
        'connected'
    WHERE NOT EXISTS (SELECT 1 FROM public.shops WHERE slug = 'barbearia-leandro-teste');

    -- Tenta pegar o ID se já existir
    SELECT id INTO new_shop_id FROM public.shops WHERE slug = 'barbearia-leandro-teste';

    -- 3. Associar usuário como ADMIN
    INSERT INTO public.user_roles (user_id, role)
    SELECT new_user_id, 'admin'
    WHERE NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = new_user_id AND role = 'admin');

END $$;
