BEGIN;

CREATE FUNCTION pg_temp.must_fail(query text, expected text)
RETURNS void
LANGUAGE plpgsql
AS $must_fail$
BEGIN
  BEGIN
    EXECUTE query;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected THEN
      RETURN;
    END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected SQLSTATE % was not raised', expected;
END;
$must_fail$;

INSERT INTO auth.users(id, email, raw_user_meta_data, email_confirmed_at) VALUES
  ('d223a026-0000-4000-8000-000000000001', 'primary-owner@qa.invalid', '{}', now()),
  ('d223a026-0000-4000-8000-000000000002', 'admin@qa.invalid', '{}', now()),
  ('d223a026-0000-4000-8000-000000000003', 'manager@qa.invalid', '{}', now()),
  ('d223a026-0000-4000-8000-000000000004', 'customer@qa.invalid', '{}', now()),
  ('d223a026-0000-4000-8000-000000000005', 'foreign@qa.invalid', '{}', now());

INSERT INTO public.shops(ramos, 
  id, owner_id, name, slug, plan_status, marketplace_visible, bookings_enabled
) VALUES
  (ARRAY['barbearia'], 
    'd223a026-0000-4000-8000-000000000011',
    'd223a026-0000-4000-8000-000000000001',
    'QA Public Shop', 'qa-auth-public', 'active', true, true
  ),
  (ARRAY['barbearia'], 
    'd223a026-0000-4000-8000-000000000012',
    'd223a026-0000-4000-8000-000000000001',
    'QA Private Shop', 'qa-auth-private', 'active', false, true
  ),
  (ARRAY['barbearia'], 
    'd223a026-0000-4000-8000-000000000013',
    'd223a026-0000-4000-8000-000000000005',
    'QA Foreign Shop', 'qa-auth-foreign', 'active', true, true
  );

INSERT INTO public.shop_members(shop_id, user_id, role) VALUES
  (
    'd223a026-0000-4000-8000-000000000011',
    'd223a026-0000-4000-8000-000000000002',
    'admin'
  ),
  (
    'd223a026-0000-4000-8000-000000000011',
    'd223a026-0000-4000-8000-000000000003',
    'professional'
  ),
  (
    'd223a026-0000-4000-8000-000000000012',
    'd223a026-0000-4000-8000-000000000003',
    'manager'
  );

INSERT INTO public.business_hours(shop_id, weekday, opens_at, closes_at, closed) VALUES
  ('d223a026-0000-4000-8000-000000000011', 1, '09:00', '18:00', false),
  ('d223a026-0000-4000-8000-000000000012', 1, '09:00', '18:00', false),
  ('d223a026-0000-4000-8000-000000000013', 1, '09:00', '18:00', false);

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000001"}',
  true
);

SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'primary_owner_is_strict_owner',
  'confirmed',
    public.is_shop_owner(
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000001'
    )
    AND public.is_shop_primary_owner(
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000001'
    )
)::text;

-- Ninguém entra na equipe sem aceitar (20261124003370): nem a dona grava membro pela API, só o servidor, no aceite do
-- convite. Ela vê a equipe e remove quem quiser.
SELECT pg_temp.must_fail(
  $$INSERT INTO public.shop_members(shop_id, user_id, role) VALUES (
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000005',
      'professional'
    )$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$UPDATE public.shop_members SET role = 'admin'
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
       AND user_id = 'd223a026-0000-4000-8000-000000000003'$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'primary_owner_cannot_write_members_directly',
  'confirmed', (
    SELECT count(*) = 1 FROM public.shop_members
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
       AND user_id = 'd223a026-0000-4000-8000-000000000003' AND role = 'professional'
  )
)::text;

SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'primary_owner_can_read_sensitive_settings',
  'confirmed', EXISTS (
    SELECT 1 FROM public.get_shop_sensitive_settings(
      'd223a026-0000-4000-8000-000000000011'
    )
  )
)::text;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000002"}',
  true
);

SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_keeps_compatibility_but_not_primary_owner',
  'confirmed',
    public.is_shop_owner(
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000002'
    )
    AND NOT public.is_shop_primary_owner(
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000002'
    )
)::text;

SELECT pg_temp.must_fail(
  $$INSERT INTO public.shop_members(shop_id, user_id, role) VALUES (
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000005',
      'professional'
    )$$,
  '42501'
);
DELETE FROM public.shop_members
 WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
   AND user_id = 'd223a026-0000-4000-8000-000000000003';
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_cannot_manage_members',
  'confirmed', EXISTS (
    SELECT 1 FROM public.shop_members
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
       AND user_id = 'd223a026-0000-4000-8000-000000000003'
  )
)::text;

-- a dona remove (tela Acessos)
SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000001"}',
  true
);
DELETE FROM public.shop_members
 WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
   AND user_id = 'd223a026-0000-4000-8000-000000000003';
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'primary_owner_can_remove_members',
  'confirmed', NOT EXISTS (
    SELECT 1 FROM public.shop_members
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
       AND user_id = 'd223a026-0000-4000-8000-000000000003'
  )
)::text;
SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000002"}',
  true
);

UPDATE public.shops
   SET name = 'QA Public Shop Updated By Admin'
 WHERE id = 'd223a026-0000-4000-8000-000000000011';
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_can_keep_operational_shop_updates',
  'confirmed', EXISTS (
    SELECT 1 FROM public.shops
     WHERE id = 'd223a026-0000-4000-8000-000000000011'
       AND name = 'QA Public Shop Updated By Admin'
  )
)::text;

SELECT pg_temp.must_fail(
  $$UPDATE public.shops
       SET plan = 'enterprise'
     WHERE id = 'd223a026-0000-4000-8000-000000000011'$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_cannot_change_sensitive_shop_fields', 'confirmed', true
)::text;

SELECT pg_temp.must_fail(
  $$SELECT * FROM public.get_shop_sensitive_settings(
      'd223a026-0000-4000-8000-000000000011'
    )$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_cannot_read_sensitive_settings', 'confirmed', true
)::text;

SELECT pg_temp.must_fail(
  $$SELECT public.request_refund(
      'd223a026-0000-4000-8000-000000000011', NULL, 100, 'qa', 'manual'
    )$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'admin_cannot_request_refund', 'confirmed', true
)::text;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000003"}',
  true
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'private_shop_member_can_read_hours',
  'confirmed', (SELECT count(*) = 1 FROM public.business_hours
                 WHERE shop_id = 'd223a026-0000-4000-8000-000000000012')
)::text;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a026-0000-4000-8000-000000000004"}',
  true
);

-- Brizu (correção 9): o cliente NÃO grava em clients direto, nem em loja
-- publicada. A ficha do cliente nasce só pelas RPCs de agendamento, que validam
-- loja, telefone e conta (dz23_write_gate barra o INSERT direto).
SELECT pg_temp.must_fail(
  $$INSERT INTO public.clients(shop_id, auth_user_id, name, phone) VALUES (
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000004',
      'QA Customer', '+5511900000001'
    )$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'customer_cannot_insert_clients_directly',
  'confirmed', NOT EXISTS (
    SELECT 1 FROM public.clients
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'
       AND auth_user_id = 'd223a026-0000-4000-8000-000000000004'
  )
)::text;

SELECT pg_temp.must_fail(
  $$INSERT INTO public.clients(shop_id, auth_user_id, name, phone) VALUES (
      'd223a026-0000-4000-8000-000000000012',
      'd223a026-0000-4000-8000-000000000004',
      'QA Customer Private', '+5511900000002'
    )$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'customer_cannot_register_with_private_shop', 'confirmed', true
)::text;

RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

SELECT pg_temp.must_fail(
  $$SELECT * FROM public.business_hours
     WHERE shop_id = 'd223a026-0000-4000-8000-000000000011'$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'anonymous_hours_table_is_not_directly_exposed', 'confirmed', true
)::text;

SELECT pg_temp.must_fail(
  $$SELECT * FROM public.shop_ready_for_bookings(
      'd223a026-0000-4000-8000-000000000011'
    )$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$SELECT public.shop_is_bookable(
      'd223a026-0000-4000-8000-000000000011'
    )$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$SELECT public.shop_is_not_canceled(
      'd223a026-0000-4000-8000-000000000011'
    )$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$SELECT public.is_shop_primary_owner(
      'd223a026-0000-4000-8000-000000000011',
      'd223a026-0000-4000-8000-000000000001'
    )$$,
  '42501'
);
SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'anonymous_internal_oracles_are_blocked', 'confirmed', true
)::text;

RESET ROLE;
RESET SESSION AUTHORIZATION;

SELECT 'AUTHZ_CHECK=' || jsonb_build_object(
  'name', 'routine_acl_is_least_privilege',
  'confirmed',
    has_function_privilege(
      'authenticated', 'public.is_shop_primary_owner(uuid,uuid)', 'EXECUTE'
    )
    AND NOT has_function_privilege(
      'anon', 'public.is_shop_primary_owner(uuid,uuid)', 'EXECUTE'
    )
    AND NOT has_function_privilege(
      'authenticated', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
    )
    AND NOT has_function_privilege(
      'anon', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
    )
    AND has_function_privilege(
      'service_role', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
    )
)::text;

ROLLBACK;
