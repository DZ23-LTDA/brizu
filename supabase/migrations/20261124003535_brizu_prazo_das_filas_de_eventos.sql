-- 1.274 (LGPD, art. 6º, III, e art. 16): as filas de eventos ganham prazo de guarda.
--
-- domain_events, outbox_events e dead_letter_events ficavam para sempre, com ids e, nas respostas do WhatsApp, telefone
-- e texto. Passa a valer, dentro da rotina de descarte (20261124003382, de hora em hora, em lotes):
--   1. falha (FAILED) parada há 30 dias vira morta (DEAD_LETTER): nenhum código grava FAILED e ninguém a tenta de novo;
--   2. a morta perde o conteúdo aos 30 dias (ficam os ids, o tipo, a situação e as datas); a mensagem do WhatsApp já
--      perde o dela aos 7 dias pela 003369, e nada aqui adia isso;
--   3. o evento sai 90 dias depois do FIM do assunto: criação, última tentativa e fim do atendimento, o que for mais
--      tarde. Enquanto houver envio por fazer, atendimento por passar ou campanha sem desfecho, ele fica;
--   4. evento citado numa conciliação manual de campanha NÃO sai (a chave estrangeira apagaria a trilha junto): perde o
--      conteúdo no mesmo prazo;
--   5. envio pendente há mais de 90 dias não some calado: vira linha na trilha da plataforma, só com a contagem.
--   6. o texto livre da conciliação (evidence e a referência do provedor) sai 12 meses depois dela;
--
-- Nada aqui toca private.brizu_anuncios_a_equipe (1.273). Exportação e exclusão da LGPD não leem estas filas.
-- Desfazer: docs/deploy/rollback/20261124003535-desfaz-prazo-das-filas-de-eventos.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

-- o apagar de um evento desce por estas chaves
CREATE INDEX IF NOT EXISTS dead_letter_events_outbox_idx ON public.dead_letter_events (outbox_event_id);
CREATE INDEX IF NOT EXISTS brizu_conciliacoes_outbox_idx
  ON public.whatsapp_campaign_delivery_reconciliations (outbox_event_id);
CREATE INDEX IF NOT EXISTS brizu_filas_encerradas_sem_entrega_idx
  ON public.outbox_events ((coalesce(processed_at, claimed_at, created_at)))
  WHERE status IN ('FAILED', 'DEAD_LETTER');

-- o conteúdo sai e ficam só os identificadores: chave terminada em _id E valor em forma de uuid. O wa_id é o próprio
-- telefone, e o id de mensagem do provedor também carrega o número
CREATE FUNCTION private.brizu_so_ids(_payload jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT coalesce(pg_catalog.jsonb_object_agg(c.key, c.value), '{}'::jsonb)
    FROM pg_catalog.jsonb_each(_payload) AS c
   WHERE c.key ~ '_id$' AND pg_catalog.jsonb_typeof(c.value) = 'string'
     AND (c.value #>> '{}') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
$$;

-- o assunto do evento acabou antes do corte: nada por enviar, atendimento passado, campanha com desfecho
CREATE FUNCTION private.brizu_evento_encerrado(_evento uuid, _corte timestamptz) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT NOT EXISTS (
           SELECT 1 FROM public.outbox_events AS o
            WHERE o.event_id = d.id
              AND (o.status NOT IN ('DELIVERED', 'DEAD_LETTER')
                   OR coalesce(o.processed_at, o.claimed_at, o.created_at) >= _corte))
     AND NOT EXISTS (
           SELECT 1 FROM public.appointments AS a
            WHERE a.id = CASE
                    WHEN d.aggregate_type = 'appointment' THEN d.aggregate_id
                    WHEN d.payload->>'appointment_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                      THEN (d.payload->>'appointment_id')::uuid
                  END
              AND a.ends_at >= _corte)
     AND NOT EXISTS (
           SELECT 1 FROM public.outbox_events AS o
             JOIN public.whatsapp_campaign_recipients AS r ON r.outbox_event_id = o.id
            WHERE o.event_id = d.id AND r.status IN ('pending', 'processing'))
    FROM public.domain_events AS d
   WHERE d.id = _evento;
$$;

COMMENT ON COLUMN public.whatsapp_campaign_delivery_reconciliations.evidence IS
  'Como o envio foi conferido. Não escreva nome nem telefone. Sai em 12 meses (20261124003535).';

CREATE FUNCTION private.brizu_podar_filas(_lote integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_corte_conteudo timestamptz := pg_catalog.now() - interval '30 days';
  v_corte timestamptz := pg_catalog.now() - interval '90 days';
  v_filas uuid[];
  v_eventos uuid[];
  v_mortas integer;
  v_conteudo integer;
  v_conciliados integer;
  v_apagados integer;
  v_paradas integer;
  v_textos integer;
BEGIN
  -- 1. falha que ninguém tenta mais. Só a situação muda: as datas contam o prazo menor das mensagens (003369, 7 dias)
  UPDATE public.outbox_events SET status = 'DEAD_LETTER'
   WHERE id IN (SELECT o.id FROM public.outbox_events AS o
                 WHERE o.status = 'FAILED' AND coalesce(o.processed_at, o.claimed_at, o.created_at) < v_corte_conteudo
                 LIMIT _lote FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_mortas = ROW_COUNT;

  -- 2. conteúdo da morta: a linha da fila e a cópia morta saem no prazo. O evento é de todos os canais, e espera
  --    enquanto algum ainda envia
  SELECT coalesce(pg_catalog.array_agg(x.id), '{}') INTO v_filas
    FROM (SELECT o.id FROM public.outbox_events AS o
            JOIN public.domain_events AS d ON d.id = o.event_id
           WHERE o.status = 'DEAD_LETTER' AND coalesce(o.processed_at, o.claimed_at, o.created_at) < v_corte_conteudo
             AND (o.payload <> private.brizu_so_ids(o.payload) OR o.last_error IS NOT NULL
                  OR EXISTS (SELECT 1 FROM public.dead_letter_events AS m
                              WHERE m.outbox_event_id = o.id
                                AND (m.payload <> private.brizu_so_ids(m.payload) OR m.error IS NOT NULL))
                  OR ((d.payload <> private.brizu_so_ids(d.payload) OR d.last_error IS NOT NULL)
                      AND NOT EXISTS (SELECT 1 FROM public.outbox_events AS p
                                       WHERE p.event_id = o.event_id AND p.status IN ('PENDING', 'PROCESSING'))))
           LIMIT _lote) AS x;
  v_conteudo := pg_catalog.cardinality(v_filas);
  UPDATE public.domain_events AS d SET payload = private.brizu_so_ids(d.payload), last_error = NULL
    FROM public.outbox_events AS o
   WHERE o.id = ANY (v_filas) AND d.id = o.event_id
     AND NOT EXISTS (SELECT 1 FROM public.outbox_events AS p
                      WHERE p.event_id = d.id AND p.status IN ('PENDING', 'PROCESSING'));
  UPDATE public.outbox_events SET payload = private.brizu_so_ids(payload), last_error = NULL
   WHERE id = ANY (v_filas);
  UPDATE public.dead_letter_events SET payload = private.brizu_so_ids(payload), error = NULL
   WHERE outbox_event_id = ANY (v_filas);

  -- 4. o conciliado fica, sem conteúdo
  SELECT coalesce(pg_catalog.array_agg(x.id), '{}') INTO v_eventos
    FROM (SELECT DISTINCT d.id FROM public.whatsapp_campaign_delivery_reconciliations AS c
            JOIN public.outbox_events AS o ON o.id = c.outbox_event_id
            JOIN public.domain_events AS d ON d.id = o.event_id
           WHERE d.created_at < v_corte
             AND (d.payload <> private.brizu_so_ids(d.payload) OR o.payload <> private.brizu_so_ids(o.payload)
                  OR o.last_error IS NOT NULL OR d.last_error IS NOT NULL)
             AND private.brizu_evento_encerrado(d.id, v_corte)
           LIMIT _lote) AS x;
  v_conciliados := pg_catalog.cardinality(v_eventos);
  UPDATE public.domain_events SET payload = private.brizu_so_ids(payload), last_error = NULL
   WHERE id = ANY (v_eventos);
  UPDATE public.outbox_events SET payload = private.brizu_so_ids(payload), last_error = NULL
   WHERE event_id = ANY (v_eventos);
  UPDATE public.dead_letter_events AS m SET payload = private.brizu_so_ids(m.payload), error = NULL
    FROM public.outbox_events AS o
   WHERE o.event_id = ANY (v_eventos) AND m.outbox_event_id = o.id;

  -- o texto livre da conciliação dura o que duram as conversas. Ficam quem, quando e a decisão
  UPDATE public.whatsapp_campaign_delivery_reconciliations
     SET evidence = 'texto retirado pelo prazo', provider_reference = NULL
   WHERE id IN (SELECT c.id FROM public.whatsapp_campaign_delivery_reconciliations AS c
                 WHERE c.created_at < pg_catalog.now() - interval '12 months'
                   AND (c.evidence <> 'texto retirado pelo prazo' OR c.provider_reference IS NOT NULL)
                 LIMIT _lote FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_textos = ROW_COUNT;

  -- 3. o que venceu sai (a fila e a cópia morta descem pela chave estrangeira). SKIP LOCKED: ninguém espera
  DELETE FROM public.domain_events
   WHERE id IN (SELECT d.id FROM public.domain_events AS d
                 WHERE d.created_at < v_corte
                   AND private.brizu_evento_encerrado(d.id, v_corte)
                   AND NOT EXISTS (SELECT 1 FROM public.outbox_events AS o
                                     JOIN public.whatsapp_campaign_delivery_reconciliations AS c
                                       ON c.outbox_event_id = o.id
                                    WHERE o.event_id = d.id)
                 ORDER BY d.created_at
                 LIMIT _lote FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_apagados = ROW_COUNT;

  -- 5. parado não some calado: uma linha por dia, só a contagem
  SELECT pg_catalog.count(*) INTO v_paradas FROM public.outbox_events AS o
   WHERE o.status IN ('PENDING', 'PROCESSING') AND coalesce(o.next_attempt_at, o.created_at) < v_corte;
  IF v_paradas > 0 THEN
    INSERT INTO public.platform_audit_log (action, actor_id, metadata)
    SELECT 'lgpd.descarte.fila_parada', NULL, pg_catalog.jsonb_build_object('envios', v_paradas)
     WHERE NOT EXISTS (SELECT 1 FROM public.platform_audit_log AS l
                        WHERE l.action = 'lgpd.descarte.fila_parada'
                          AND l.created_at > pg_catalog.now() - interval '1 day');
  END IF;

  -- só o que fez alguma coisa, como o resto do descarte
  RETURN (SELECT coalesce(pg_catalog.jsonb_object_agg(c.key, c.value), '{}'::jsonb)
            FROM pg_catalog.jsonb_each(pg_catalog.jsonb_build_object('falhas_encerradas', v_mortas,
              'conteudo_retirado', v_conteudo, 'conciliados_sem_conteudo', v_conciliados,
              'eventos_apagados', v_apagados, 'envios_parados', v_paradas,
              'textos_de_conciliacao', v_textos)) AS c
           WHERE c.value <> '0'::jsonb);
END;
$fn$;
COMMENT ON FUNCTION private.brizu_podar_filas(integer) IS
  'LGPD (1.274): prazo das filas de eventos. Chamada pela brizu_descartar_vencidos, em lotes.';

ALTER FUNCTION private.brizu_so_ids(jsonb) OWNER TO postgres;
ALTER FUNCTION private.brizu_evento_encerrado(uuid, timestamptz) OWNER TO postgres;
ALTER FUNCTION private.brizu_podar_filas(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_so_ids(jsonb), private.brizu_evento_encerrado(uuid, timestamptz),
  private.brizu_podar_filas(integer) FROM PUBLIC, anon, authenticated, service_role;

-- entra na rotina de descarte por troca de trecho, sem recriar a lista. Trecho ausente ou repetido: a migração para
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

SELECT pg_temp.trocar('private.brizu_descartar_vencidos(integer)',
$de$  -- a mesma falha entra uma vez por dia, não de hora em hora
$de$,
$para$  -- prazo das filas de eventos (1.274). Falha aqui não desfaz o que já saiu acima
  BEGIN
    v_apagados := v_apagados || private.brizu_podar_filas(_lote);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
    v_falhas := v_falhas || pg_catalog.jsonb_build_object('filas', v_estado);
  END;

  -- a mesma falha entra uma vez por dia, não de hora em hora
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
