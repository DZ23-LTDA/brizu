-- CORREÇÃO E ATUALIZAÇÃO DO USUÁRIO DE TESTE
-- Em vez de deletar, vamos atualizar os dados existentes para garantir compatibilidade

DO $$
DECLARE
    target_email TEXT := 'teste@teste.com.br';
    target_password TEXT := '789KK789';
    uid UUID;
BEGIN
    -- 1. Obter o ID do usuário existente
    SELECT id INTO uid FROM auth.users WHERE email = target_email;
    
    IF uid IS NULL THEN
        -- Se não existe, cria do zero (caso raro agora)
        INSERT INTO auth.users (
            instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
            raw_app_meta_data, raw_user_meta_data, created_at, updated_at
        )
        VALUES (
            '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
            target_email, crypt(target_password, gen_salt('bf')), now(),
            '{"provider": "email", "providers": ["email"]}', '{"full_name": "Leandro Prado"}', now(), now()
        ) RETURNING id INTO uid;
    ELSE
        -- Se existe, reseta a senha e confirma o email
        UPDATE auth.users 
        SET encrypted_password = crypt(target_password, gen_salt('bf')),
            email_confirmed_at = now(),
            updated_at = now(),
            raw_app_meta_data = '{"provider": "email", "providers": ["email"]}',
            raw_user_meta_data = '{"full_name": "Leandro Prado"}'
        WHERE id = uid;
    END IF;

    -- 2. Garantir Perfil
    INSERT INTO public.profiles (id, full_name, locale)
    VALUES (uid, 'Leandro Prado', 'pt-BR')
    ON CONFLICT (id) DO UPDATE SET full_name = 'Leandro Prado';

    -- 3. Garantir Role Admin
    INSERT INTO public.user_roles (user_id, role)
    VALUES (uid, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;

    -- 4. Garantir que o Shop tenha esse dono (ou criar um novo shop)
    -- Se o erro anterior foi que o usuário já era dono de um shop, vamos apenas garantir que o shop exista
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE owner_id = uid) THEN
        INSERT INTO public.shops (owner_id, name, slug, plan, plan_status)
        VALUES (uid, 'Barbearia Auditoria', 'barbearia-auditoria-' || floor(random()*1000)::text, 'premium', 'active');
    END IF;

END $$;
