-- Fixture do E2E de cancelamento/remarcação.
--
-- Precisa de um cliente COMUM — não dono, não membro de loja nenhuma. A conta
-- `e2e@dz23.test` não serve: ela é dona da barbearia-e2e, então
-- `is_shop_member` responde verdadeiro e a autorização de "próprio cliente"
-- nunca é exercida. Foi assim que o bug do quest245 passou despercebido.
--
-- E o vínculo é por `auth_user_id`, com `user_id` NULL, porque é exatamente
-- isso que `link_clients_to_auth_user` cria em produção.
--
-- Aplicar com:
--   psql -U supabase_admin -d postgres \
--     -v e2e_client_password="$E2E_CLIENT_PASSWORD" -f cliente-comum.sql

\if :{?e2e_client_password}
\else
  \echo 'e2e_client_password is required; fixture was not applied'
  \quit 3
\endif

-- A variável do psql não é expandida dentro de DO $$...$$. O GUC fica apenas
-- nesta sessão e permite que os blocos usem o segredo sem gravá-lo no arquivo.
SELECT set_config('dz23.e2e_client_password', :'e2e_client_password', false);

DO $$
DECLARE
  _uid  uuid := 'cccc0001-0000-4000-8000-00000000c001';
  _cli  uuid := 'cccc0002-0000-4000-8000-00000000c002';
  _apt  uuid := 'cccc0003-0000-4000-8000-00000000c003';
  _shop uuid;
  _prof uuid;
  _svc  uuid;
  _quando timestamptz;
BEGIN
  SELECT id INTO _shop FROM public.shops WHERE slug = 'barbearia-e2e';
  IF _shop IS NULL THEN RAISE EXCEPTION 'fixture base (barbearia-e2e) ausente'; END IF;
  SELECT id INTO _prof FROM public.professionals WHERE shop_id = _shop AND active LIMIT 1;
  SELECT id INTO _svc  FROM public.services      WHERE shop_id = _shop LIMIT 1;

  -- Um horário 2 dias à frente, às 14h de Brasília — dentro de qualquer
  -- expediente padrão e longe o bastante para não cair em janela de multa.
  -- Em duas etapas isto sai errado: a primeira atribuicao ja converte
  -- timestamp -> timestamptz pelo fuso da SESSAO (UTC) e a segunda subtrai as 3
  -- horas de novo — 14:00 vira 08:00 em Brasilia, calado.
  -- Dois dias à frente, MAS pulando dia em que a loja fecha. Uma fixture que
  -- cai em domingo cria agendamento que o produto não deixaria existir, e faz
  -- o teste de remarcação começar num dia sem horário nenhum — foi assim que
  -- a virada de data quebrou a suíte sem nada ter mudado no produto.
  _quando := ((now() AT TIME ZONE 'America/Sao_Paulo')::date
              + interval '2 days' + interval '14 hours') AT TIME ZONE 'America/Sao_Paulo';
  WHILE EXISTS (
    SELECT 1 FROM public.business_hours b
     WHERE b.shop_id = _shop
       AND b.weekday = extract(dow FROM (_quando AT TIME ZONE 'America/Sao_Paulo'))::int
       AND b.closed
  ) LOOP
    _quando := _quando + interval '1 day';
  END LOOP;

  -- Os campos de token vão como STRING VAZIA, não NULL, e os dois jsonb de
  -- metadados precisam existir. O GoTrue lê essas colunas para `string` em Go;
  -- com NULL o scan quebra e o login devolve
  --     {"code":500,"error_code":"unexpected_failure",
  --      "msg":"Database error querying schema"}
  -- que não menciona a coluna nem o usuário. O `auth.identities` também é
  -- obrigatório: sem a identidade `email` o GoTrue não resolve o provider.
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                          email_confirmed_at, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new,
                          email_change, email_change_token_current, phone_change,
                          phone_change_token, reauthentication_token,
                          raw_app_meta_data, raw_user_meta_data)
  VALUES (_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'cliente-puro@dz23.test', crypt(current_setting('dz23.e2e_client_password'), gen_salt('bf')),
          now(), now(), now(),
          '', '', '', '', '', '', '', '',
          '{"provider":"email","providers":["email"]}'::jsonb,
          '{"email_verified":true}'::jsonb)
  ON CONFLICT (id) DO UPDATE
    SET encrypted_password = crypt(current_setting('dz23.e2e_client_password'), gen_salt('bf')),
        email_confirmed_at = now(),
        confirmation_token = '', recovery_token = '', email_change_token_new = '',
        email_change = '', email_change_token_current = '', phone_change = '',
        phone_change_token = '', reauthentication_token = '',
        raw_app_meta_data = '{"provider":"email","providers":["email"]}'::jsonb,
        raw_user_meta_data = '{"email_verified":true}'::jsonb;

  INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider,
                               last_sign_in_at, created_at, updated_at)
  VALUES (gen_random_uuid(), _uid::text, _uid,
          jsonb_build_object('sub', _uid::text, 'email', 'cliente-puro@dz23.test',
                             'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now())
  ON CONFLICT (provider_id, provider) DO NOTHING;

  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id)
  VALUES (_cli, _shop, 'Cliente Comum', '11999990001', _uid, NULL)
  ON CONFLICT (id) DO UPDATE SET name = 'Cliente Comum', auth_user_id = _uid, user_id = NULL;

  DELETE FROM public.appointments WHERE id = _apt;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id,
                                   starts_at, ends_at, status, price)
  VALUES (_apt, _shop, _cli, _prof, _svc, _quando, _quando + interval '30 min', 'confirmed', 50);

  RAISE NOTICE 'fixture pronta: cliente-puro@dz23.test, agendamento % em %', _apt, _quando;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Segundo cliente, agendamento proprio: o teste de tempo real precisa cancelar
-- sem disputar a mesma linha com o teste de cancelamento/remarcacao. Compartilhar
-- o agendamento faz um dos dois perder por corrida quando rodam em paralelo —
-- falha de arranjo do teste, que se disfarca de falha de produto.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  _uid  uuid := 'cccc0011-0000-4000-8000-00000000c011';
  _cli  uuid := 'cccc0012-0000-4000-8000-00000000c012';
  _apt  uuid := 'cccc0013-0000-4000-8000-00000000c013';
  _shop uuid;
  _prof uuid;
  _svc  uuid;
  _quando timestamptz;
BEGIN
  SELECT id INTO _shop FROM public.shops WHERE slug = 'barbearia-e2e';
  SELECT id INTO _prof FROM public.professionals WHERE shop_id = _shop AND active LIMIT 1;
  SELECT id INTO _svc  FROM public.services      WHERE shop_id = _shop LIMIT 1;

  -- 16h, duas horas depois do outro, para os dois blocos nao se sobreporem na
  -- grade nem baterem na trava de conflito do mesmo profissional.
  -- Dois dias à frente, MAS pulando dia em que a loja fecha. Uma fixture que
  -- cai em domingo cria agendamento que o produto não deixaria existir, e faz
  -- o teste de remarcação começar num dia sem horário nenhum — foi assim que
  -- a virada de data quebrou a suíte sem nada ter mudado no produto.
  _quando := ((now() AT TIME ZONE 'America/Sao_Paulo')::date
              + interval '2 days' + interval '16 hours') AT TIME ZONE 'America/Sao_Paulo';
  WHILE EXISTS (
    SELECT 1 FROM public.business_hours b
     WHERE b.shop_id = _shop
       AND b.weekday = extract(dow FROM (_quando AT TIME ZONE 'America/Sao_Paulo'))::int
       AND b.closed
  ) LOOP
    _quando := _quando + interval '1 day';
  END LOOP;

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                          email_confirmed_at, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new,
                          email_change, email_change_token_current, phone_change,
                          phone_change_token, reauthentication_token,
                          raw_app_meta_data, raw_user_meta_data)
  VALUES (_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'cliente-tempo-real@dz23.test', crypt(current_setting('dz23.e2e_client_password'), gen_salt('bf')),
          now(), now(), now(),
          '', '', '', '', '', '', '', '',
          '{"provider":"email","providers":["email"]}'::jsonb,
          '{"email_verified":true}'::jsonb)
  ON CONFLICT (id) DO UPDATE
    SET encrypted_password = crypt(current_setting('dz23.e2e_client_password'), gen_salt('bf')),
        email_confirmed_at = now(),
        confirmation_token = '', recovery_token = '', email_change_token_new = '',
        email_change = '', email_change_token_current = '', phone_change = '',
        phone_change_token = '', reauthentication_token = '',
        raw_app_meta_data = '{"provider":"email","providers":["email"]}'::jsonb,
        raw_user_meta_data = '{"email_verified":true}'::jsonb;

  INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider,
                               last_sign_in_at, created_at, updated_at)
  VALUES (gen_random_uuid(), _uid::text, _uid,
          jsonb_build_object('sub', _uid::text, 'email', 'cliente-tempo-real@dz23.test',
                             'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now())
  ON CONFLICT (provider_id, provider) DO NOTHING;

  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id)
  VALUES (_cli, _shop, 'Cliente Tempo Real', '11999990011', _uid, NULL)
  ON CONFLICT (id) DO UPDATE SET name = 'Cliente Tempo Real', auth_user_id = _uid, user_id = NULL;

  DELETE FROM public.appointments WHERE id = _apt;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id,
                                   starts_at, ends_at, status, price)
  VALUES (_apt, _shop, _cli, _prof, _svc, _quando, _quando + interval '30 min', 'confirmed', 50);

  RAISE NOTICE 'fixture pronta: cliente-tempo-real@dz23.test, agendamento % em %', _apt, _quando;
END $$;

RESET dz23.e2e_client_password;
