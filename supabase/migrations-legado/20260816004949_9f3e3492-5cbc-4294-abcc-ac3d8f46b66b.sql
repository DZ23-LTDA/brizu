-- Final atomic attempt with ON CONFLICT and simplified fields
DO $$
DECLARE
    u_id UUID := 'd6344725-d657-4cd0-8749-2007b596e788';
BEGIN
    -- Only delete if they exist to be sure
    DELETE FROM public.shop_members WHERE user_id = u_id;
    DELETE FROM public.shops WHERE owner_id = u_id;
    DELETE FROM public.user_roles WHERE user_id = u_id;
    DELETE FROM public.profiles WHERE id = u_id;
    DELETE FROM auth.users WHERE id = u_id;
    
    -- Insert user
    INSERT INTO auth.users (
        id, email, encrypted_password, email_confirmed_at, 
        raw_app_meta_data, raw_user_meta_data, aud, role
    ) VALUES (
        u_id, 'teste@teste.com.br', crypt('789KK789', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}',
        '{"full_name":"Leandro Prado"}',
        'authenticated', 'authenticated'
    ) ON CONFLICT (id) DO UPDATE SET encrypted_password = crypt('789KK789', gen_salt('bf')), email_confirmed_at = now();

    -- Insert profile
    INSERT INTO public.profiles (id, full_name) 
    VALUES (u_id, 'Leandro Prado')
    ON CONFLICT (id) DO NOTHING;

    -- Insert roles
    INSERT INTO public.user_roles (user_id, role) VALUES (u_id, 'admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (u_id, 'owner') ON CONFLICT DO NOTHING;
    
    -- Insert shop
    INSERT INTO public.shops (owner_id, name, slug) 
    VALUES (u_id, 'Barbearia Leandro Teste', 'barbearia-leandro-teste')
    ON CONFLICT (slug) DO NOTHING;
END $$;
