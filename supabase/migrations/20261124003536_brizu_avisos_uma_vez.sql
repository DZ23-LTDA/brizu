-- 1.273 (2 de 2): cada pessoa recebe cada aviso uma vez, e a equipe só lê o que aconteceu de verdade.
--
--  1. private.brizu_avisos_enviados: por evento e conta, só ids e a situação. A linha entra ANTES do envio. Falhou
--     com certeza: a fila repete, só para essa pessoa. Não se sabe se saiu: não repete. Some com o evento, com a
--     conta e depois de 90 dias.
--  2. private.brizu_anuncios_a_equipe: o horário foi anunciado à equipe, ou está calado (reserva do site à espera do
--     pagamento). Remarcado e cancelado só saem de horário anunciado, ou de antes desta versão (sem linha). O calado
--     que passa a valer sai como novo. É por horário: quem entrou na equipe depois também sabe que ele caiu.
--  3. Decide a reserva como está na hora do envio (payment_hold_until), sem contar minutos. O calado não fica rodando na fila: quando a cobrança
--     não pôde ser criada, a função que solta a reserva devolve o aviso à fila.
--
-- Desfazer: docs/deploy/rollback/20261124003536-desfaz-avisos-uma-vez.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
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

CREATE TABLE private.brizu_avisos_enviados (
  evento_id uuid NOT NULL REFERENCES public.domain_events (id) ON DELETE CASCADE,
  conta uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- enviando que ficou: o processo caiu no meio, e ninguém sabe se saiu
  situacao text NOT NULL DEFAULT 'enviando' CHECK (situacao IN ('enviando', 'enviado', 'falhou', 'incerto')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (evento_id, conta)
);
CREATE INDEX brizu_avisos_enviados_conta_idx ON private.brizu_avisos_enviados (conta);
CREATE INDEX brizu_avisos_enviados_criado_idx ON private.brizu_avisos_enviados (criado_em);
COMMENT ON TABLE private.brizu_avisos_enviados IS
  'Quem já foi avisado de cada evento, para ninguém receber duas vezes. Só ids. Descarte em 90 dias.';

CREATE TABLE private.brizu_anuncios_a_equipe (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments (id) ON DELETE CASCADE,
  anunciado boolean NOT NULL,
  -- o evento que anunciou: a repetição dele continua sendo o anúncio
  evento_id uuid
);
COMMENT ON TABLE private.brizu_anuncios_a_equipe IS
  'O horário já foi anunciado à equipe? Falso: calado, à espera do pagamento. Sem linha: de antes da 20261124003536.';

ALTER TABLE private.brizu_avisos_enviados ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_anuncios_a_equipe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_avisos_enviados, private.brizu_anuncios_a_equipe FROM PUBLIC, anon, authenticated, service_role;
-- as reservas que esperam o pagamento agora também não foram anunciadas
INSERT INTO private.brizu_anuncios_a_equipe (appointment_id, anunciado)
SELECT a.id, false FROM public.appointments AS a WHERE a.status = 'pending' AND a.payment_hold_until IS NOT NULL;

CREATE FUNCTION public.brizu_anunciar_horario(_evento uuid) RETURNS text
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  e record;
  ag record;
  x private.brizu_anuncios_a_equipe%ROWTYPE;
BEGIN
  SELECT d.tenant_id, d.aggregate_id, d.version, d.created_at, d.event_type::text AS tipo INTO e
    FROM public.domain_events AS d WHERE d.id = _evento AND d.aggregate_type = 'appointment';
  -- a mesma trava de quem solta a reserva: ou ela já foi solta aqui, ou quem a solta vê a decisão desta chamada
  SELECT a.id, a.status::text AS status, a.payment_hold_until INTO ag
    FROM public.appointments AS a WHERE a.id = e.aggregate_id AND a.shop_id = e.tenant_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'calado'; END IF;

  -- a versão anterior ainda está na fila: ela conta primeiro. O limite é para um aviso preso não calar os outros
  IF e.created_at > pg_catalog.clock_timestamp() - interval '10 minutes' AND EXISTS (
    SELECT 1 FROM public.domain_events AS d JOIN public.outbox_events AS o ON o.event_id = d.id
     WHERE d.aggregate_type = 'appointment' AND d.aggregate_id = ag.id AND d.version < e.version
       AND o.channel = 'push' AND o.status IN ('PENDING', 'PROCESSING')
  ) THEN
    RETURN 'espera';
  END IF;

  SELECT * INTO x FROM private.brizu_anuncios_a_equipe AS n WHERE n.appointment_id = ag.id;
  IF x.anunciado THEN
    RETURN CASE WHEN x.evento_id = _evento THEN 'agora' ELSE 'ja' END;
  END IF;
  -- sem linha e com o "criado" entregue: horário de antes desta versão, que a equipe conhece. Se o "criado" ainda está
  -- na fila, ou esgotou as tentativas, ninguém soube dele
  IF x.appointment_id IS NULL AND e.tipo <> 'APPOINTMENT_CREATED' AND NOT EXISTS (
    SELECT 1 FROM public.domain_events AS d JOIN public.outbox_events AS o ON o.event_id = d.id
     WHERE d.aggregate_type = 'appointment' AND d.aggregate_id = ag.id AND d.event_type = 'APPOINTMENT_CREATED'
       AND o.channel = 'push' AND o.status IN ('PENDING', 'PROCESSING', 'DEAD_LETTER')
  ) THEN
    RETURN 'ja';
  END IF;

  -- a reserva nasce com o horário e só sai quando ele é confirmado, cai ou é solto: enquanto existe, espera pagamento
  IF ag.status NOT IN ('pending', 'confirmed') OR (ag.status = 'pending' AND ag.payment_hold_until IS NOT NULL) THEN
    INSERT INTO private.brizu_anuncios_a_equipe (appointment_id, anunciado) VALUES (ag.id, false) ON CONFLICT DO NOTHING;
    RETURN 'calado';
  END IF;

  INSERT INTO private.brizu_anuncios_a_equipe AS n (appointment_id, anunciado, evento_id) VALUES (ag.id, true, _evento)
  ON CONFLICT (appointment_id) DO UPDATE SET anunciado = true, evento_id = _evento WHERE NOT n.anunciado;
  RETURN CASE WHEN FOUND THEN 'agora' ELSE 'ja' END;
END;
$fn$;
COMMENT ON FUNCTION public.brizu_anunciar_horario(uuid) IS
  'Só o servidor. O que este evento conta à equipe: agora (anuncia como novo), ja (já anunciado: conta a mudança), calado (espera o pagamento, ou caiu antes de valer) ou espera (a versão anterior ainda está na fila).';

CREATE FUNCTION public.brizu_reservar_avisos(_evento uuid, _contas uuid[]) RETURNS uuid[]
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
  WITH pegos AS (
    INSERT INTO private.brizu_avisos_enviados AS v (evento_id, conta)
    SELECT _evento, u.id FROM auth.users AS u WHERE u.id = ANY (_contas) ORDER BY u.id
    ON CONFLICT (evento_id, conta) DO UPDATE SET situacao = 'enviando' WHERE v.situacao = 'falhou'
    RETURNING v.conta
  )
  SELECT coalesce(pg_catalog.array_agg(p.conta), '{}') FROM pegos AS p;
$fn$;
COMMENT ON FUNCTION public.brizu_reservar_avisos(uuid, uuid[]) IS
  'Só o servidor. Anota o envio antes de mandar e devolve para quem mandar: quem ainda não foi avisado deste evento, ou quem falhou com certeza.';

CREATE FUNCTION public.brizu_anotar_avisos(_evento uuid, _situacoes jsonb) RETURNS void
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
  UPDATE private.brizu_avisos_enviados AS v SET situacao = s.value
    FROM pg_catalog.jsonb_each_text(_situacoes) AS s
   WHERE v.evento_id = _evento AND v.conta = s.key::uuid AND v.situacao = 'enviando';
$fn$;
COMMENT ON FUNCTION public.brizu_anotar_avisos(uuid, jsonb) IS
  'Só o servidor. O que houve com cada envio reservado: {"conta": "enviado" | "falhou" | "incerto"}.';

REVOKE ALL ON FUNCTION public.brizu_anunciar_horario(uuid), public.brizu_reservar_avisos(uuid, uuid[]),
  public.brizu_anotar_avisos(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_anunciar_horario(uuid), public.brizu_reservar_avisos(uuid, uuid[]),
  public.brizu_anotar_avisos(uuid, jsonb) TO service_role;

SELECT pg_temp.trocar('public.brizu_soltar_reserva_sem_cobranca(uuid, uuid, uuid)',
$de$  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = _appointment_id;
$de$,
$para$  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = _appointment_id;
  -- a equipe não foi avisada enquanto o horário esperava o pagamento. Agora ele vale: o aviso volta para a fila pelo
  -- evento mais recente, que traz o horário como está. confirmacao_unica = false: a linha do "criado" já existe, e aqui
  -- quem impede a repetição é o registro por conta (brizu_avisos_enviados)
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, confirmacao_unica, payload)
  SELECT e.tenant_id, e.id, e.event_type, e.aggregate_id, 'push', 'PENDING', false,
         jsonb_build_object('appointment_id', e.aggregate_id, 'event_type', e.event_type::text)
    FROM public.domain_events e
   WHERE e.aggregate_type = 'appointment' AND e.aggregate_id = _appointment_id
     AND e.event_type IN ('APPOINTMENT_CREATED', 'APPOINTMENT_UPDATED', 'APPOINTMENT_STATUS_CHANGED')
     AND EXISTS (SELECT 1 FROM private.brizu_anuncios_a_equipe x WHERE x.appointment_id = _appointment_id AND NOT x.anunciado)
   ORDER BY e.version DESC
   LIMIT 1;
$para$);

SELECT pg_temp.trocar('private.brizu_descartar_vencidos(integer)',
$de$('public.device_tokens', 'NOT is_active'),$de$,
$para$('public.device_tokens', 'NOT is_active'),
      ('private.brizu_avisos_enviados', 'criado_em < pg_catalog.now() - interval ''90 days'''),$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
