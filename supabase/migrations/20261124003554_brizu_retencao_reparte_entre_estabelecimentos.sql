-- 1.290 (003554; aposenta a 003408, que nunca entrou): dois acertos na retenção das conversas (3367).
--   1. cada rodada reparte as conversas e o lote entre os estabelecimentos: um com muito vencido não trava os outros;
--   2. o aviso de atendimento humano não sai enquanto a conversa dele estiver segurada (contestação).
-- Troca só os três trechos; dono e permissões da função ficam como estão.
-- Desfazer: docs/deploy/rollback/20261124003554-desfaz-retencao-reparte-entre-estabelecimentos.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.brizu_apagar_conversas_vencidas(integer)',
$de$  SELECT array_agg(DISTINCT x.conversation_id) INTO _candidatas
    FROM (SELECT m.conversation_id
            FROM public.whatsapp_messages m
            JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
           WHERE m.created_at < now() - _prazo
             AND (c.segurar_ate IS NULL OR c.segurar_ate < now())
           ORDER BY m.created_at
           LIMIT _lote) x;
$de$,
$para$  -- até 200 conversas por rodada, em rodízio entre os estabelecimentos: a que espera há mais tempo de cada um, depois a
  -- segunda de cada um. Um estabelecimento com muita conversa vencida não toma a vez dos outros.
  SELECT array_agg(x.conversation_id) INTO _candidatas
    FROM (SELECT v.conversation_id
            FROM (SELECT m.conversation_id, min(m.created_at) AS desde,
                         row_number() OVER (PARTITION BY c.shop_id ORDER BY min(m.created_at), m.conversation_id) AS vez
                    FROM public.whatsapp_messages m
                    JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
                   WHERE m.created_at < now() - _prazo
                     AND (c.segurar_ate IS NULL OR c.segurar_ate < now())
                   GROUP BY m.conversation_id, c.shop_id) v
           ORDER BY v.vez, v.desde
           LIMIT 200) x;
$para$);

SELECT pg_temp.trocar('public.brizu_apagar_conversas_vencidas(integer)',
$de$  SELECT array_agg(x.id) INTO _ids
    FROM (SELECT m.id FROM public.whatsapp_messages m
           WHERE m.conversation_id = ANY (_conversas) AND m.created_at < now() - _prazo
           ORDER BY m.created_at
           LIMIT _lote
             FOR UPDATE SKIP LOCKED) x;
$de$,
$para$  -- o lote também é repartido: um por estabelecimento a cada volta e, dentro dele, uma conversa de cada vez.
  -- A trava fica junto do LIMIT: mensagem presa por outra sessão é pulada e a vaga vai para a seguinte.
  SELECT array_agg(x.id) INTO _ids
    FROM (SELECT m.id
            FROM (SELECT v.id, v.created_at,
                         row_number() OVER (PARTITION BY v.shop_id ORDER BY v.vez, v.created_at, v.id) AS vez_loja
                    FROM (SELECT w.id, w.created_at, c.shop_id,
                                 row_number() OVER (PARTITION BY w.conversation_id ORDER BY w.created_at, w.id) AS vez
                            FROM public.whatsapp_messages w
                            JOIN public.whatsapp_conversations c ON c.id = w.conversation_id
                           WHERE w.conversation_id = ANY (_conversas) AND w.created_at < now() - _prazo) v) y
            JOIN public.whatsapp_messages m ON m.id = y.id
           ORDER BY y.vez_loja, y.created_at
           LIMIT _lote
             FOR UPDATE OF m SKIP LOCKED) x;
$para$);

SELECT pg_temp.trocar('public.brizu_apagar_conversas_vencidas(integer)',
$de$   WHERE kind = 'whatsapp.human_handoff' AND created_at < now() - _prazo;
$de$,
$para$   WHERE kind = 'whatsapp.human_handoff' AND created_at < now() - _prazo
     -- conversa segurada por contestação: o aviso fica enquanto ela ficar
     AND NOT EXISTS (SELECT 1 FROM public.whatsapp_conversations c
                      WHERE c.id::text = platform_notifications.metadata ->> 'conversation_id'
                        AND c.segurar_ate >= now());
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
