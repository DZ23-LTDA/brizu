-- Desfaz a 20261124003369. Voltar antes o código do app (webhook e rotina diária chamam as funções).
-- O que já foi apagado (telefone e texto das filas, mensagens apagadas para todos) NÃO volta.
-- A coluna whatsapp_messages.apagada_em fica: é inofensiva e guarda quais mensagens foram apagadas. O comentário dela sai com a
-- migração. O ensaio-reversao.sh aceita só a linha declarada aqui:
-- FICA: public.whatsapp_messages.apagada_em timestamp with time zone
-- Depois disto, as filas voltam a guardar telefone e texto para sempre.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS brizu_envio_concluido ON public.outbox_events;
DROP TRIGGER IF EXISTS brizu_copias_da_mensagem ON public.whatsapp_messages;
DROP TRIGGER IF EXISTS brizu_copias_da_mensagem_apagada ON public.whatsapp_messages;
DROP TRIGGER IF EXISTS brizu_apagada_nao_volta ON public.whatsapp_messages;
DROP TRIGGER IF EXISTS brizu_copias_do_destinatario ON public.whatsapp_campaign_recipients;
DROP TRIGGER IF EXISTS brizu_copias_do_pedido ON public.lgpd_pedidos_titular;
DROP FUNCTION IF EXISTS private.brizu_reaplicar_apagamentos(jsonb);
DROP FUNCTION IF EXISTS private.brizu_exportar_apagamentos(timestamptz);
DROP FUNCTION IF EXISTS public.brizu_apagar_mensagem_para_todos(uuid, text);
DROP FUNCTION IF EXISTS public.brizu_limpar_conteudo_dos_envios(integer);
DROP FUNCTION IF EXISTS private.brizu_envio_concluido();
DROP FUNCTION IF EXISTS private.brizu_copias_da_mensagem();
DROP FUNCTION IF EXISTS private.brizu_apagada_nao_volta();
DROP FUNCTION IF EXISTS private.brizu_copias_do_pedido();
DROP FUNCTION IF EXISTS private.brizu_tirar_conteudo(uuid[]);
DROP INDEX IF EXISTS public.outbox_events_aggregate_idx;
COMMENT ON COLUMN public.whatsapp_messages.apagada_em IS NULL;
-- o índice das mortas também é da 003535: com ela em vigor, fica
DO $$
BEGIN
  IF to_regprocedure('private.brizu_podar_filas(integer)') IS NULL THEN
    DROP INDEX IF EXISTS public.dead_letter_events_outbox_idx;
  END IF;
END $$;
COMMIT;
