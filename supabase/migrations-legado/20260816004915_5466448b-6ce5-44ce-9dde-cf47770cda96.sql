-- Re-run with proper conflict handling and atomic cleanup
DO $$
DECLARE
    u_id UUID := 'd6344725-d657-4cd0-8749-2007b596e788';
BEGIN
    -- 1. Delete everything dependent on the user
    DELETE FROM public.shop_members WHERE user_id = u_id;
    DELETE FROM public.shops WHERE owner_id = u_id;
    DELETE FROM public.user_roles WHERE user_id = u_id;
    DELETE FROM public.profiles WHERE id = u_id;
    
    -- 2. Delete user
    DELETE FROM auth.users WHERE id = u_id;
    
    -- 3. Re-create user fresh
    INSERT INTO auth.users (
        id, email, encrypted_password, email_confirmed_at, 
        raw_app_meta_data, raw_user_meta_data, aud, role
    ) VALUES (
        u_id, 'teste@teste.com.br', crypt('789KK789', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}',
        '{"full_name":"Leandro Prado"}',
        'authenticated', 'authenticated'
    );

    -- 4. Restore relations (using ON CONFLICT to be bulletproof)
    INSERT INTO public.profiles (id, full_name) 
    VALUES (u_id, 'Leandro Prado')
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;

    INSERT INTO public.user_roles (user_id, role) 
    VALUES (u_id, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;

    INSERT INTO public.user_roles (user_id, role) 
    VALUES (u_id, 'owner')
    ON CONFLICT (user_id, role) DO NOTHING;
    
    -- 5. Re-create shop
    INSERT INTO public.shops (owner_id, name, slug) 
    VALUES (u_id, 'Barbearia Leandro Teste', 'barbearia-leandro-teste')
    ON CONFLICT (slug) DO UPDATE SET owner_id = EXCLUDED.owner_id;
END $$;
