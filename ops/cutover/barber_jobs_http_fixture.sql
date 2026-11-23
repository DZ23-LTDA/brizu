-- Minimal disposable relational fixture; not a Cloud schema or RLS replay.
-- Historical idempotency/rate/outbox DDL and claim RPC are injected by runner.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE TABLE public.shops (
  id uuid PRIMARY KEY, name text NOT NULL, slug text NOT NULL,
  whatsapp_instance_name text, whatsapp_status text NOT NULL,
  active_whatsapp_provider text DEFAULT 'evolution'
);
CREATE TABLE public.clients (
  id uuid PRIMARY KEY, shop_id uuid NOT NULL REFERENCES public.shops(id),
  name text, phone text, user_id uuid, auth_user_id uuid
);
CREATE TABLE public.appointments (
  id uuid PRIMARY KEY, shop_id uuid NOT NULL REFERENCES public.shops(id),
  client_id uuid REFERENCES public.clients(id), starts_at timestamptz NOT NULL,
  status text NOT NULL, review_request_sent_at timestamptz,
  confirmation_sent_at timestamptz, reminder_24h_sent_at timestamptz,
  reminder_2h_sent_at timestamptz
);
CREATE TABLE public.payment_provider_events (id uuid PRIMARY KEY, processing_status text, received_at timestamptz);
CREATE TABLE public.whatsapp_audit_logs (id uuid PRIMARY KEY, created_at timestamptz);
CREATE TABLE public.qa_faults (name text PRIMARY KEY);
CREATE FUNCTION public.qa_fail_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'appointments' THEN
    IF EXISTS (SELECT 1 FROM public.qa_faults WHERE name = 'appointment_update') THEN
      RAISE EXCEPTION 'synthetic appointment persistence failure';
    END IF;
  ELSIF TG_TABLE_NAME = 'idempotency_keys' THEN
    IF NEW.response_status = 200 AND EXISTS (SELECT 1 FROM public.qa_faults WHERE name = 'claim_final') THEN
      RAISE EXCEPTION 'synthetic receipt persistence failure';
    END IF;
  ELSIF TG_TABLE_NAME = 'outbox_events' THEN
    IF NEW.status = 'DELIVERED' AND EXISTS (SELECT 1 FROM public.qa_faults WHERE name = 'outbox_delivered') THEN
      RAISE EXCEPTION 'synthetic outbox persistence failure';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
