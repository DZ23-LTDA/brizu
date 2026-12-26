-- 20261124002640 — Entregas do Send SMS Hook do Auth (F23 passo 2, fatia 2).
--
-- O Auth pode repetir a mesma entrega do hook: a cada tentativa ele troca o
-- `webhook-id` e manda o MESMO corpo (supabase/auth v2.197,
-- internal/hooks/hookshttp/hookshttp.go), então a entrega é identificada pelo
-- resumo SHA-256 do corpo assinado. A repetição só responde OK sem reenviar quando o
-- primeiro envio TERMINOU COM SUCESSO (decisão do orquestrador, 2026-12-11):
--   * já enviado            -> 'ja_enviado'  (o app responde 200 sem reenviar);
--   * falhou                -> 'reservado'   (tenta de novo);
--   * enviando, recente     -> 'em_andamento' (o app responde erro para o Auth
--                              repetir depois; nunca dois SMS ao mesmo tempo);
--   * incerto (prazo, rede, 5xx, resposta ilegível: o SMS pode ter saído)
--                           -> 'incerto' para sempre (o app responde erro sem
--                              reenviar). Não deixa ninguém sem SMS: o Auth só
--                              repete o mesmo corpo dentro de 5 s, e um pedido
--                              novo gera código novo, ou seja, outra entrega;
--   * enviando há mais de 15 s (o processo caiu no meio) conta como falha
--     -> 'reservado' (sem isso a pessoa ficaria sem SMS para sempre naquela
--     entrega). O hook inteiro tem orçamento de 4,5 s: uma reserva viva nunca
--     é tomada no meio do envio.
-- A reserva é atômica (INSERT ... ON CONFLICT com condição): de dois pedidos
-- simultâneos da mesma entrega, só um recebe 'reservado'.
--
-- A tabela guarda só o id da entrega (resumo do corpo), o estado e a hora: nada
-- de telefone, código ou conta. Retenção: linhas com mais de 24 h somem na
-- reserva seguinte (a assinatura do hook vale 5 minutos). Sem LOCK: o
-- BEGIN/COMMIT só deixa a migração inteira ou nada.
--
-- As duas funções ficam em public para o PostgREST (supabaseAdmin.rpc) e só o
-- service_role executa.
BEGIN;

CREATE TABLE private.brizu_auth_sms_entregas (
  entrega text PRIMARY KEY CHECK (entrega ~ '^[0-9a-f]{64}$'),
  estado text NOT NULL CHECK (estado IN ('enviando', 'enviado', 'falhou', 'incerto')),
  atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX brizu_auth_sms_entregas_atualizado_em_idx
  ON private.brizu_auth_sms_entregas (atualizado_em);
REVOKE ALL ON TABLE private.brizu_auth_sms_entregas FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_auth_sms_reservar(_entrega text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  _reservou boolean;
  _estado text;
BEGIN
  IF _entrega IS NULL OR _entrega !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'entrega_invalida' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private.brizu_auth_sms_entregas
   WHERE atualizado_em < clock_timestamp() - interval '1 day';

  INSERT INTO private.brizu_auth_sms_entregas AS e (entrega, estado, atualizado_em)
  VALUES (_entrega, 'enviando', clock_timestamp())
  ON CONFLICT (entrega) DO UPDATE
     SET estado = 'enviando', atualizado_em = clock_timestamp()
   WHERE e.estado = 'falhou'
      OR (e.estado = 'enviando' AND e.atualizado_em < clock_timestamp() - interval '15 seconds')
  RETURNING true INTO _reservou;

  IF _reservou THEN
    RETURN 'reservado';
  END IF;

  SELECT estado INTO _estado FROM private.brizu_auth_sms_entregas WHERE entrega = _entrega;
  RETURN CASE _estado
           WHEN 'enviado' THEN 'ja_enviado'
           WHEN 'incerto' THEN 'incerto'
           ELSE 'em_andamento'
         END;
END;
$function$;

CREATE FUNCTION public.brizu_auth_sms_concluir(_entrega text, _resultado text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF _entrega IS NULL OR _entrega !~ '^[0-9a-f]{64}$'
     OR _resultado IS NULL OR _resultado NOT IN ('enviado', 'falhou', 'incerto') THEN
    RAISE EXCEPTION 'entrega_invalida' USING ERRCODE = '22023';
  END IF;
  -- só fecha a reserva aberta: um desfecho gravado nunca muda
  UPDATE private.brizu_auth_sms_entregas
     SET estado = _resultado, atualizado_em = clock_timestamp()
   WHERE entrega = _entrega AND estado = 'enviando';
END;
$function$;

ALTER FUNCTION public.brizu_auth_sms_reservar(text) OWNER TO postgres;
ALTER FUNCTION public.brizu_auth_sms_concluir(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_auth_sms_reservar(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_auth_sms_concluir(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_auth_sms_reservar(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_auth_sms_concluir(text, text) TO service_role;

COMMIT;
