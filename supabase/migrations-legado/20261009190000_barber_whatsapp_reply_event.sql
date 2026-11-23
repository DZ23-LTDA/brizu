-- Evento dedicado para respostas humanas da Inbox. Separado da migration que
-- usa o valor porque o Postgres só permite usar um novo valor de enum depois
-- do commit que o adicionou.
ALTER TYPE public.domain_event_type
  ADD VALUE IF NOT EXISTS 'WHATSAPP_REPLY_REQUESTED';
