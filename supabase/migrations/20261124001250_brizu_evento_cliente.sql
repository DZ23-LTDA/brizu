-- Brizu: novo tipo de evento para clientes (usado pelos Contatos do Google).
--
-- Fica SOZINHO nesta migração: o PostgreSQL só deixa usar um valor novo de
-- enum depois do commit que o criou. A migração seguinte
-- (20261124001300_brizu_google_contatos) já pode usá-lo.
ALTER TYPE public.domain_event_type ADD VALUE IF NOT EXISTS 'CLIENT_UPSERTED';
