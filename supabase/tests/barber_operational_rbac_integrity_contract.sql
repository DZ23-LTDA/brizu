BEGIN;

CREATE FUNCTION pg_temp.must_fail(query text, expected text)
RETURNS void LANGUAGE plpgsql AS $must_fail$
BEGIN
  BEGIN
    EXECUTE query;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected SQLSTATE % was not raised', expected;
END;
$must_fail$;

INSERT INTO auth.users(id, email, raw_user_meta_data, email_confirmed_at) VALUES
  ('d223a028-0000-4000-8000-000000000001', 'rbac-owner@qa.invalid', '{}', now()),
  ('d223a028-0000-4000-8000-000000000002', 'rbac-manager@qa.invalid', '{}', now()),
  ('d223a028-0000-4000-8000-000000000003', 'rbac-reception@qa.invalid', '{}', now()),
  ('d223a028-0000-4000-8000-000000000004', 'rbac-professional@qa.invalid', '{}', now());

INSERT INTO public.shops(ramos, id, owner_id, name, slug, plan_status)
VALUES (ARRAY['barbearia'], 
  'd223a028-0000-4000-8000-000000000011',
  'd223a028-0000-4000-8000-000000000001',
  'RBAC Barber QA', 'rbac-barber-qa', 'active'
);
INSERT INTO public.shop_members(shop_id, user_id, role) VALUES
  ('d223a028-0000-4000-8000-000000000011', 'd223a028-0000-4000-8000-000000000002', 'manager'),
  ('d223a028-0000-4000-8000-000000000011', 'd223a028-0000-4000-8000-000000000003', 'reception'),
  ('d223a028-0000-4000-8000-000000000011', 'd223a028-0000-4000-8000-000000000004', 'professional');

INSERT INTO public.shop_reviews(id, shop_id, user_id, author_name, rating, comment)
VALUES (
  'd223a028-0000-4000-8000-000000000021',
  'd223a028-0000-4000-8000-000000000011',
  'd223a028-0000-4000-8000-000000000001',
  'Cliente QA', 5, 'Atendimento QA'
);
INSERT INTO public.clients(id, shop_id, name, phone)
VALUES (
  'd223a028-0000-4000-8000-000000000031',
  'd223a028-0000-4000-8000-000000000011',
  'Cliente da fila QA', '+5511999999000'
);
INSERT INTO public.barber_waiting_list(
  shop_id, client_id, window_start, window_end
)
VALUES (
  'd223a028-0000-4000-8000-000000000011',
  'd223a028-0000-4000-8000-000000000031',
  now() + interval '1 hour', now() + interval '2 hours'
);

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a028-0000-4000-8000-000000000004"}', true
);
SELECT pg_temp.must_fail(
  $$INSERT INTO public.coupons(shop_id, code, kind, value)
    VALUES ('d223a028-0000-4000-8000-000000000011', 'PRO-NO', 'percent', 10)$$,
  '42501'
);
-- UPDATE policies commonly hide a forbidden row and report zero affected rows
-- instead of raising 42501. Assert the persisted value, not an error shape.
UPDATE public.shop_reviews SET owner_reply = 'não autorizado'
 WHERE id = 'd223a028-0000-4000-8000-000000000021';
SELECT 'BARBER_RBAC_CHECK=' || jsonb_build_object(
  'name', 'professional_cannot_administer_shop',
  'confirmed', (
    SELECT count(*) = 0 FROM public.barber_waiting_list
     WHERE shop_id = 'd223a028-0000-4000-8000-000000000011'
  ) AND EXISTS (
    SELECT 1 FROM public.shop_reviews
     WHERE id = 'd223a028-0000-4000-8000-000000000021'
       AND owner_reply IS NULL
  )
)::text;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a028-0000-4000-8000-000000000003"}', true
);
UPDATE public.barber_waiting_list
   SET notes = 'Recepção confirmou a fila'
 WHERE shop_id = 'd223a028-0000-4000-8000-000000000011';
SELECT pg_temp.must_fail(
  $$INSERT INTO public.appointment_reminders(shop_id, name, channel, offset_minutes, template)
    VALUES (
      'd223a028-0000-4000-8000-000000000011',
      'Recepção não pode configurar', 'whatsapp', 60, 'Oi {cliente}'
    )$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$INSERT INTO public.coupons(shop_id, code, kind, value)
    VALUES ('d223a028-0000-4000-8000-000000000011', 'REC-NO', 'percent', 10)$$,
  '42501'
);
-- a observação sai pela visão (20261124003514), nunca pela tabela
SELECT pg_temp.must_fail(
  $$SELECT notes FROM public.barber_waiting_list$$,
  '42501'
);
SELECT 'BARBER_RBAC_CHECK=' || jsonb_build_object(
  'name', 'reception_only_operates_waiting_list',
  'confirmed', EXISTS (
    SELECT 1 FROM public.fila_de_espera
     WHERE shop_id = 'd223a028-0000-4000-8000-000000000011'
       AND notes = 'Recepção confirmou a fila'
  )
)::text;

SELECT set_config(
  'request.jwt.claims',
  '{"role":"authenticated","sub":"d223a028-0000-4000-8000-000000000002"}', true
);
INSERT INTO public.coupons(shop_id, code, kind, value)
VALUES ('d223a028-0000-4000-8000-000000000011', 'MANAGER-OK', 'percent', 10);
INSERT INTO public.appointment_reminders(shop_id, name, channel, offset_minutes, template)
VALUES (
  'd223a028-0000-4000-8000-000000000011',
  'Gerência QA', 'whatsapp', 60, 'Oi {cliente}, seu horário é {hora}'
);
UPDATE public.shop_reviews
   SET owner_reply = 'Obrigado pela avaliação', owner_replied_at = now()
 WHERE id = 'd223a028-0000-4000-8000-000000000021';
SELECT pg_temp.must_fail(
  $$UPDATE public.shop_reviews SET rating = 1
    WHERE id = 'd223a028-0000-4000-8000-000000000021'$$,
  '42501'
);
SELECT pg_temp.must_fail(
  $$INSERT INTO public.nps_responses(shop_id, score, comment)
    VALUES ('d223a028-0000-4000-8000-000000000011', 10, 'fabricado')$$,
  '42501'
);
SELECT 'BARBER_RBAC_CHECK=' || jsonb_build_object(
  'name', 'manager_can_configure_but_cannot_forge_feedback',
  'confirmed', EXISTS (
    SELECT 1 FROM public.shop_reviews
     WHERE id = 'd223a028-0000-4000-8000-000000000021'
       AND rating = 5
       AND owner_reply = 'Obrigado pela avaliação'
  )
)::text;

RESET ROLE;
RESET SESSION AUTHORIZATION;

SELECT 'BARBER_RBAC_CHECK=' || jsonb_build_object(
  'name', 'manager_helper_not_anonymous_oracle',
  'confirmed',
    has_function_privilege(
      'authenticated', 'public.is_shop_manager(uuid,uuid)', 'EXECUTE'
    )
    AND NOT has_function_privilege(
      'anon', 'public.is_shop_manager(uuid,uuid)', 'EXECUTE'
    )
)::text;

ROLLBACK;
