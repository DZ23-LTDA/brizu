-- Desfaz a 20261124003384: recria public.demo_requests VAZIA, como a 20261124003371 a
-- deixou: sem política e sem acesso pela API. Não há linha a devolver: a migração só remove
-- a tabela sem nenhuma.
-- Rode antes do rollback da 20261124003371, que devolve as políticas desta tabela.
--
-- Como rodar: psql -v ON_ERROR_STOP=1 -f <este arquivo>, como postgres.

BEGIN;

CREATE TABLE public.demo_requests (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  phone text NOT NULL,
  email text,
  shop_size text,
  message text,
  status text DEFAULT 'new'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT demo_requests_status_check CHECK (status = ANY (ARRAY['new'::text, 'contacted'::text, 'converted'::text, 'discarded'::text])),
  CONSTRAINT demo_requests_pkey PRIMARY KEY (id)
);
ALTER TABLE public.demo_requests OWNER TO postgres;
ALTER TABLE public.demo_requests ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER demo_requests_updated BEFORE UPDATE ON public.demo_requests
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

REVOKE ALL ON TABLE public.demo_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.demo_requests TO service_role;

COMMIT;
