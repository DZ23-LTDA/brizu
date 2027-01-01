-- Disposable PG17 fixture for the exact follow-up migration.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE TABLE public.shops (
  id uuid PRIMARY KEY, name text, slug text, plan_status text,
  bookings_enabled boolean, address text, city text
);
CREATE TABLE public.services (
  id uuid PRIMARY KEY, shop_id uuid NOT NULL, active boolean NOT NULL,
  public_visible boolean NOT NULL
);
CREATE TABLE public.professionals (
  id uuid PRIMARY KEY, shop_id uuid NOT NULL, active boolean NOT NULL
);
CREATE TABLE public.professional_services (
  shop_id uuid NOT NULL, service_id uuid NOT NULL, professional_id uuid NOT NULL
);
CREATE TABLE public.business_hours (
  shop_id uuid NOT NULL, closed boolean NOT NULL, opens_at time, closes_at time
);

INSERT INTO public.shops VALUES
  ('00000000-0000-4000-8000-000000000001', 'Barber QA', 'barber-qa', 'active', true, 'Rua QA', 'São Paulo'),
  ('00000000-0000-4000-8000-000000000002', 'Barber sem vínculo', 'barber-sem-vinculo', 'active', true, 'Rua QA', 'São Paulo'),
  ('00000000-0000-4000-8000-000000000003', 'Barber vínculo inválido', 'barber-vinculo-invalido', 'active', true, 'Rua QA', 'São Paulo');

INSERT INTO public.services VALUES
  ('00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001', true, true),
  ('00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000002', true, true),
  ('00000000-0000-4000-8000-000000000013', '00000000-0000-4000-8000-000000000003', true, true),
  ('00000000-0000-4000-8000-000000000014', '00000000-0000-4000-8000-000000000003', false, true);
INSERT INTO public.professionals VALUES
  ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000001', true),
  ('00000000-0000-4000-8000-000000000022', '00000000-0000-4000-8000-000000000002', true),
  ('00000000-0000-4000-8000-000000000023', '00000000-0000-4000-8000-000000000003', true);
INSERT INTO public.professional_services VALUES
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000021'),
  ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000014', '00000000-0000-4000-8000-000000000023');
INSERT INTO public.business_hours VALUES
  ('00000000-0000-4000-8000-000000000001', false, '09:00', '18:00'),
  ('00000000-0000-4000-8000-000000000002', false, '09:00', '18:00'),
  ('00000000-0000-4000-8000-000000000003', false, '09:00', '18:00');
