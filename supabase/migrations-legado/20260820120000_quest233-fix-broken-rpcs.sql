-- Migration 233: duas funcoes da fundacao de realtime estavam quebradas para
-- TODOS os chamadores desde que foram criadas (quest228 / quest229).
--
-- [1] check_idempotency: `RETURNS TABLE(id uuid, response jsonb, status_code int,
--     is_replay boolean)` cria parametros OUT chamados id/response/status_code,
--     que colidem com as colunas homonimas de idempotency_records no SELECT
--     interno. Toda chamada aborta com:
--       ERROR: column reference "id" is ambiguous
--     Efeito real: em src/lib/realtime/booking-core.server.ts:90 o retorno e
--     desestruturado como `const { data: idemData } = await ...rpc(...)`, sem
--     olhar `error`. O erro e engolido, idemData fica null e o booking segue
--     SEM protecao de replay. Ou seja, a idempotencia de agendamento estava
--     inoperante e falhando em silencio.
--     Correcao: qualificar as colunas com alias da tabela.
--
-- [2] get_outbox_stats: funcao plpgsql `RETURNS TABLE` que atribui os OUT
--     params mas nunca executa RETURN NEXT / RETURN QUERY. Em plpgsql isso
--     devolve ZERO linhas sempre. Efeito real: o monitoramento da fila de
--     outbox (pending/processing/failed/dead_letter) nunca reportava nada.
--     Correcao: RETURN NEXT ao final.
--
-- Corretiva: apenas redefine corpos. Nenhum dado alterado.

CREATE OR REPLACE FUNCTION public.check_idempotency(
  p_tenant_id uuid,
  p_key text,
  p_operation text,
  p_request_hash text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, response jsonb, status_code integer, is_replay boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  rec RECORD;
BEGIN
  -- alias obrigatorio: sem ele "id"/"response"/"status_code" sao ambiguos
  -- entre os OUT params desta funcao e as colunas da tabela.
  SELECT ir.id, ir.response, ir.status_code INTO rec
  FROM public.idempotency_records AS ir
  WHERE ir.tenant_id = p_tenant_id
    AND ir.key = p_key
    AND ir.operation = p_operation
    AND ir.expires_at > now()
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT rec.id, rec.response, rec.status_code, TRUE;
  ELSE
    RETURN QUERY SELECT NULL::uuid, NULL::jsonb, NULL::integer, FALSE;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_outbox_stats(p_tenant_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(pending bigint, processing bigint, failed bigint, dead_letter bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_tenant_id IS NOT NULL THEN
    SELECT count(*) INTO pending     FROM public.outbox_events      WHERE status = 'PENDING'    AND tenant_id = p_tenant_id;
    SELECT count(*) INTO processing  FROM public.outbox_events      WHERE status = 'PROCESSING' AND tenant_id = p_tenant_id;
    SELECT count(*) INTO failed      FROM public.outbox_events      WHERE status = 'FAILED'     AND tenant_id = p_tenant_id;
    SELECT count(*) INTO dead_letter FROM public.dead_letter_events WHERE tenant_id = p_tenant_id;
  ELSE
    SELECT count(*) INTO pending     FROM public.outbox_events      WHERE status = 'PENDING';
    SELECT count(*) INTO processing  FROM public.outbox_events      WHERE status = 'PROCESSING';
    SELECT count(*) INTO failed      FROM public.outbox_events      WHERE status = 'FAILED';
    SELECT count(*) INTO dead_letter FROM public.dead_letter_events;
  END IF;
  RETURN NEXT;  -- sem isto a funcao devolve zero linhas
END;
$function$;
