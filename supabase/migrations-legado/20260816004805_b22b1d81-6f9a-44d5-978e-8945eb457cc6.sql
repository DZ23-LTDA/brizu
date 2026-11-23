-- One-shot atomic migration to avoid constraint violations and corruption
DO $$
DECLARE
    new_user_id UUID := 'd6344725-d657-4cd0-8749-2007b596e788';
BEGIN
    -- Temporary disable FKs if possible, or just reassign shops to a system user first
    -- Actually, simpler: update the user directly if it exists, or insert if not.
    
    IF EXISTS (SELECT 1 FROM auth.users WHERE email = 'teste@teste.com.br') THEN
        UPDATE auth.users 
        SET 
            encrypted_password = crypt('789KK789', gen_salt('bf')),
            email_confirmed_at = now(),
            raw_app_meta_data = '{"provider":"email","providers":["email"]}',
            raw_user_meta_data = '{"full_name":"Leandro Prado"}',
            aud = 'authenticated',
            role = 'authenticated'
        WHERE email = 'teste@teste.com.br';
    ELSE
        INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
        VALUES (new_user_id, 'teste@teste.com.br', crypt('789KK789', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Leandro Prado"}', 'authenticated', 'authenticated');
    END IF;

    -- Profiles
    INSERT INTO public.profiles (id, full_name) 
    VALUES (new_user_id, 'Leandro Prado')
    ON CONFLICT (id) DO UPDATE SET full_name = 'Leandro Prado';

    -- Roles (clean up duplicates and ensure admin)
    DELETE FROM public.user_roles WHERE user_id = new_user_id;
    INSERT INTO public.user_roles (user_id, role) VALUES (new_user_id, 'admin');

    -- Shops (ensure correct owner)
    UPDATE public.shops SET owner_id = new_user_id WHERE slug = 'barbearia-leandro-teste';
END $$;
