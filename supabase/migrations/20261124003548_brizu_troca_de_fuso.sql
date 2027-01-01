-- Brizu: a dona troca o fuso do estabelecimento, e tudo o que estava marcado continua na mesma hora do relógio (R62, F6-C).
--
-- G0: 2026-12-26-g0-f6-troca-de-fuso.md e 2026-12-28-g0-f6c-atualizado.md. Toma o lugar da 3265, que fica sem uso.
-- Regra: (instante AT TIME ZONE antigo) AT TIME ZONE novo, só no que ainda não começou. O passado, o caixa e a trilha não mudam.
-- A leitura de cada coluna de data e hora, com o que a troca faz nela, está no roteiro (1.110).
-- Rollback: docs/deploy/rollback/20261124003548-desfaz-troca-de-fuso.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3548: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- ---------------------------------------------------------------------------
-- 1) A trilha: quem trocou, quando, de qual para qual. É também a marca de que a troca corre nesta transação
-- ---------------------------------------------------------------------------
CREATE TABLE private.brizu_troca_de_fuso (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  de text NOT NULL,
  para text NOT NULL,
  trocado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  feita_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  transacao xid8 NOT NULL DEFAULT pg_current_xact_id(),
  resumo jsonb NOT NULL DEFAULT '{}'::jsonb,
  CHECK (de <> para)
);
CREATE INDEX brizu_troca_de_fuso_loja_idx ON private.brizu_troca_de_fuso (shop_id, feita_em DESC);
CREATE INDEX brizu_troca_de_fuso_por_idx ON private.brizu_troca_de_fuso (trocado_por);
CREATE INDEX brizu_troca_de_fuso_feita_idx ON private.brizu_troca_de_fuso (feita_em);
REVOKE ALL ON TABLE private.brizu_troca_de_fuso FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_troca_de_fuso IS
  'Brizu 3548: cada troca de fuso de um estabelecimento. resumo = quantos registros mudaram, sem dado de cliente.';

CREATE FUNCTION private.brizu_fuso_em_troca(_shop uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  -- feita_em junto do número da transação: numa cópia restaurada em outro banco, o número sozinho poderia se repetir
  SELECT EXISTS (SELECT 1 FROM private.brizu_troca_de_fuso t
                  WHERE t.shop_id = _shop AND t.transacao = pg_current_xact_id_if_assigned() AND t.feita_em >= now());
$$;
CREATE FUNCTION private.brizu_fuso_trocado_desde(_shop uuid, _quando timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_troca_de_fuso t WHERE t.shop_id = _shop AND t.feita_em > _quando);
$$;

CREATE FUNCTION private.brizu_mesma_hora(_quando timestamptz, _de text, _para text) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT (_quando AT TIME ZONE _de) AT TIME ZONE _para $$;
COMMENT ON FUNCTION private.brizu_mesma_hora(timestamptz, text, text) IS
  'Brizu 3548: o instante em que o relógio de _para marca o que o de _de marcava.';

-- As mensagens na fila guardam o instante, e o texto é montado no envio com o fuso de então
CREATE FUNCTION private.brizu_fuso_no_aviso(_v jsonb, _de text, _para text, _e_hora boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
BEGIN
  RETURN CASE jsonb_typeof(_v)
    WHEN 'object' THEN (
      SELECT coalesce(jsonb_object_agg(e.key, private.brizu_fuso_no_aviso(e.value, _de, _para,
               e.key IN ('starts_at', 'ends_at', 'slot_start', 'slot_end', 'horarios'))), '{}'::jsonb)
        FROM jsonb_each(_v) e)
    WHEN 'array' THEN (
      SELECT coalesce(jsonb_agg(private.brizu_fuso_no_aviso(e.value, _de, _para, _e_hora) ORDER BY e.ordinality), '[]'::jsonb)
        FROM jsonb_array_elements(_v) WITH ORDINALITY e)
    WHEN 'string' THEN
      CASE WHEN _e_hora AND _v #>> '{}' ~ '^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(Z|[+-]\d\d(:?\d\d)?)$'
           THEN to_jsonb(private.brizu_mesma_hora((_v #>> '{}')::timestamptz, _de, _para)) ELSE _v END
    ELSE _v END;
END $$;

-- ---------------------------------------------------------------------------
-- 2) Quem muda o fuso, e quais valem
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.brizu_fuso_so_pela_troca() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT private.brizu_fuso_em_troca(NEW.id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'fuso_so_pela_troca',
      HINT = 'O fuso muda por brizu_trocar_fuso_da_loja, que leva junto os horários marcados.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER brizu_fuso_so_pela_troca
  BEFORE UPDATE ON public.shops
  FOR EACH ROW WHEN (NEW.timezone IS DISTINCT FROM OLD.timezone)
  EXECUTE FUNCTION private.brizu_fuso_so_pela_troca();

-- a mesma lista de shops_fuso_escolhido_chk (3260). Estabelecimento com outro fuso no banco faz a migração parar aqui
ALTER TABLE public.shops ADD CONSTRAINT shops_fuso_chk CHECK (timezone IS NOT NULL AND timezone IN (
  'America/Noronha', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Araguaina',
  'America/Maceio', 'America/Bahia', 'America/Sao_Paulo', 'America/Santarem',
  'America/Campo_Grande', 'America/Cuiaba', 'America/Porto_Velho', 'America/Boa_Vista',
  'America/Manaus', 'America/Eirunepe', 'America/Rio_Branco'));

-- só agora sai a trava do fuso único (1480): o gatilho novo já segura a tabela até o COMMIT
DROP TRIGGER trg_shops_fuso_unico ON public.shops;
DROP FUNCTION public.brizu_shops_fuso_unico();
ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;

-- ---------------------------------------------------------------------------
-- 3) Quem estava gravando um horário durante a troca
-- ---------------------------------------------------------------------------
-- A reserva lê o fuso antes de gravar. A trava compartilhada faz a troca esperar quem já gravou, e quem vai gravar esperar a troca;
-- quem começou antes de ela terminar pode ter lido o fuso antigo e tenta de novo. Os 5 segundos cobrem o tempo entre a última linha
-- da troca e o COMMIT: quem começa nesse meio ainda lê o fuso antigo.
CREATE FUNCTION private.brizu_horario_no_fuso_antigo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- compromisso do Google é um instante de verdade, não uma hora combinada
  IF TG_TABLE_NAME = 'barber_schedule_blocks' AND to_jsonb(NEW) ->> 'reason' ~* '^\s*gcal\s*:' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('fuso-da-loja:' || NEW.shop_id::text, 0));
  IF private.brizu_fuso_trocado_desde(NEW.shop_id, now() - interval '5 seconds')
     AND NOT private.brizu_fuso_em_troca(NEW.shop_id) THEN
    -- 40P01: as portas de reserva e as telas já o tratam como "tente de novo", sem nada gravado
    RAISE EXCEPTION USING ERRCODE = '40P01', MESSAGE = 'fuso_mudou',
      HINT = 'O fuso do estabelecimento acabou de mudar. Tente de novo.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a0_fuso_antigo BEFORE INSERT OR UPDATE OF starts_at, ends_at ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_no_fuso_antigo();
CREATE TRIGGER a0_fuso_antigo BEFORE INSERT OR UPDATE OF starts_at, ends_at ON public.appointment_holds
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_no_fuso_antigo();
CREATE TRIGGER a0_fuso_antigo BEFORE INSERT OR UPDATE OF starts_at, ends_at ON public.barber_schedule_blocks
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_no_fuso_antigo();
CREATE TRIGGER a0_fuso_antigo BEFORE INSERT OR UPDATE OF window_start, window_end ON public.barber_waiting_list
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_no_fuso_antigo();

-- estabelecimento sem plano também corrige o próprio relógio, com o que já estava marcado
SELECT pg_temp.trocar('private.brizu_agenda_exige_plano()',
$de$  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at$de$,
$para$  -- 20261124003548: a troca de fuso leva junto o que já estava marcado, com ou sem plano
  IF TG_OP = 'UPDATE' AND private.brizu_fuso_em_troca(NEW.shop_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at$para$);
SELECT pg_temp.trocar('private.brizu_exige_plano()',
$de$     OR private.brizu_loja_aceita_escrita(v_loja)
$de$,
$para$     OR private.brizu_loja_aceita_escrita(v_loja)
     OR private.brizu_fuso_em_troca(v_loja)
$para$);

-- ---------------------------------------------------------------------------
-- 4) O que muda, num lugar só: a prévia e a troca leem daqui
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.brizu_fuso_o_que_muda(_shop uuid, _de text, _para text)
RETURNS TABLE (tipo text, id uuid, inicio timestamptz, fim timestamptz, novo_inicio timestamptz, novo_fim timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT 'horario', a.id, a.starts_at, a.ends_at, m.i, m.i + (a.ends_at - a.starts_at)
    FROM public.appointments a
   CROSS JOIN LATERAL (SELECT private.brizu_mesma_hora(a.starts_at, _de, _para) AS i) m
   WHERE a.shop_id = _shop AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
  UNION ALL
  SELECT 'reservado', h.id, h.starts_at, h.ends_at, m.i, m.i + (h.ends_at - h.starts_at)
    FROM public.appointment_holds h
   CROSS JOIN LATERAL (SELECT private.brizu_mesma_hora(h.starts_at, _de, _para) AS i) m
   WHERE h.shop_id = _shop AND h.expires_at > now() AND h.starts_at > now()
  UNION ALL
  -- férias que já começaram: só o fim muda, e nunca para antes de agora
  SELECT 'bloqueio', b.id, b.starts_at, b.ends_at, m.i,
         CASE WHEN b.starts_at > now() THEN greatest(m.f, m.i + interval '1 minute') ELSE greatest(m.f, now()) END
    FROM public.barber_schedule_blocks b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN b.starts_at > now() THEN private.brizu_mesma_hora(b.starts_at, _de, _para) ELSE b.starts_at END AS i,
            private.brizu_mesma_hora(b.ends_at, _de, _para) AS f) m
   WHERE b.shop_id = _shop AND b.ends_at > now() AND coalesce(b.reason, '') !~* '^\s*gcal\s*:'
  UNION ALL
  SELECT 'espera', w.id, w.window_start, w.window_end,
         private.brizu_mesma_hora(w.window_start, _de, _para), private.brizu_mesma_hora(w.window_end, _de, _para)
    FROM public.barber_waiting_list w
   WHERE w.shop_id = _shop AND w.status IN ('waiting', 'offered') AND coalesce(w.window_end, w.window_start) > now()
  UNION ALL
  SELECT 'cupom', c.id, NULL, c.expires_at, NULL, private.brizu_mesma_hora(c.expires_at, _de, _para)
    FROM public.coupons c WHERE c.shop_id = _shop AND c.expires_at > now()
  UNION ALL
  SELECT 'novidade', n.id, n.published_at, n.expires_at,
         CASE WHEN n.published_at > now() THEN private.brizu_mesma_hora(n.published_at, _de, _para) ELSE n.published_at END,
         CASE WHEN n.expires_at > now() THEN private.brizu_mesma_hora(n.expires_at, _de, _para) ELSE n.expires_at END
    FROM public.shop_news n WHERE n.shop_id = _shop AND (n.published_at > now() OR n.expires_at > now());
$$;

-- "Marcar de novo" (3467) remarcaria na hora antiga: a troca encerra, e a prévia diz quantos são
CREATE FUNCTION private.brizu_voltas_pendentes(_shop uuid) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE
  v integer := 0;
BEGIN
  IF to_regclass('private.brizu_cancelados_juntos') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM private.brizu_cancelados_juntos c JOIN public.appointments a ON a.id = c.appointment_id
              CROSS JOIN private.brizu_faltas_padrao() p
              WHERE a.shop_id = $1 AND c.novo_id IS NULL AND a.starts_at > now() AND c.cancelado_em > now() - p.volta
                AND NOT private.brizu_fuso_trocado_desde($1, c.cancelado_em)' INTO v USING _shop;
  END IF;
  RETURN v;
END $$;

-- NULL = pode trocar. Senão, o motivo e a partir de quando tentar
CREATE FUNCTION private.brizu_fuso_impedimento(_shop uuid, _de text, _para text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE
  v timestamptz;
BEGIN
  -- mesma hora nos dois fusos (Bahia e São Paulo): nada se move
  IF NOT EXISTS (SELECT 1 FROM private.brizu_fuso_o_que_muda(_shop, _de, _para) x
                  WHERE x.inicio IS DISTINCT FROM x.novo_inicio OR x.fim IS DISTINCT FROM x.novo_fim) THEN
    RETURN NULL;
  END IF;
  -- atendimento que já começou, ou que foi encerrado antes da hora, ocupa a cadeira e não se move
  SELECT max(a.ends_at) INTO v FROM public.appointments a
   WHERE a.shop_id = _shop AND a.status NOT IN ('canceled', 'no_show') AND a.ends_at > now()
     AND (a.starts_at <= now() OR a.status NOT IN ('pending', 'confirmed'));
  IF v IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'EM_ATENDIMENTO', 'tentar_depois', v);
  END IF;
  SELECT max(x.fim) INTO v FROM private.brizu_fuso_o_que_muda(_shop, _de, _para) x
   WHERE x.tipo IN ('horario', 'reservado') AND x.novo_inicio <= now();
  IF v IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'COMECARIA_NO_PASSADO', 'tentar_depois', v);
  END IF;
  -- uma mensagem saindo agora já leu a hora antiga, e escreveria com o fuso novo
  SELECT max(o.lease_expires_at) INTO v FROM public.outbox_events o
   WHERE o.tenant_id = _shop AND o.status = 'PROCESSING' AND o.lease_expires_at > now()
     AND o.payload::text ~ '"(starts_at|slot_start|horarios)"';
  IF v IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'ENVIO_EM_CURSO', 'tentar_depois', v);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION private.brizu_fuso_previa(_shop uuid, _de text, _para text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH m AS MATERIALIZED (SELECT * FROM private.brizu_fuso_o_que_muda(_shop, _de, _para)),
  n AS (
    SELECT count(*) FILTER (WHERE tipo = 'horario') AS horarios, count(*) FILTER (WHERE tipo = 'bloqueio') AS bloqueios,
           count(*) FILTER (WHERE tipo = 'espera') AS espera, count(*) FILTER (WHERE tipo = 'cupom') AS cupons,
           count(*) FILTER (WHERE tipo = 'novidade') AS novidades,
           md5(_de || '>' || _para || coalesce(string_agg(tipo || id || coalesce(inicio::text, '') || coalesce(fim::text, ''), ',' ORDER BY tipo, id), '')) AS digital
      FROM m),
  -- só com horário de verão em um dos fusos: a hora de parede não existe, e o horário cairia em outra
  d AS (
    SELECT m.id, m.inicio AT TIME ZONE _de AS antes, m.novo_inicio AT TIME ZONE _para AS depois
      FROM m WHERE tipo = 'horario' AND m.inicio AT TIME ZONE _de <> m.novo_inicio AT TIME ZONE _para),
  g AS (
    SELECT m.id, m.inicio AT TIME ZONE _de AS quando
      FROM m JOIN public.appointments a ON a.id = m.id
     WHERE m.tipo = 'horario' AND EXISTS (
       SELECT 1 FROM (
         SELECT b.starts_at, b.ends_at FROM public.barber_schedule_blocks b
          WHERE b.professional_id = a.professional_id AND b.reason ~* '^\s*gcal\s*:' AND b.ends_at > now()
         UNION ALL
         SELECT i.starts_at, i.ends_at FROM public.google_busy_intervals i
          WHERE i.professional_id = a.professional_id AND i.busy AND i.ends_at > now()) c
        WHERE tstzrange(c.starts_at, c.ends_at) && tstzrange(m.novo_inicio, m.novo_fim)
          AND NOT tstzrange(c.starts_at, c.ends_at) && tstzrange(m.inicio, m.fim))),
  v AS (SELECT private.brizu_voltas_pendentes(_shop) AS voltas),
  t AS (SELECT (SELECT count(*) FROM d) AS dias, (SELECT count(*) FROM g) AS choques)
  SELECT jsonb_build_object(
    'de', _de, 'para', _para,
    'versao', md5(concat_ws('|', n.digital, v.voltas, t.dias, t.choques)),
    'horarios', n.horarios, 'bloqueios', n.bloqueios, 'espera', n.espera, 'cupons', n.cupons, 'novidades', n.novidades,
    'aguardando_pagamento', (SELECT count(*) FROM m JOIN public.appointments a ON a.id = m.id
                              WHERE m.tipo = 'horario' AND a.payment_hold_until IS NOT NULL),
    'voltas_encerradas', v.voltas,
    'exemplos', coalesce((
      SELECT jsonb_agg(jsonb_build_object('cliente', x.nome, 'quando', x.quando) ORDER BY x.quando)
        FROM (SELECT c.name AS nome, m.inicio AT TIME ZONE _de AS quando
                FROM m JOIN public.appointments a ON a.id = m.id LEFT JOIN public.clients c ON c.id = a.client_id
               WHERE m.tipo = 'horario' ORDER BY m.inicio, m.id LIMIT 3) x), '[]'::jsonb),
    'mudam_de_hora', t.dias,
    'mudam_de_hora_lista', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'antes', x.antes, 'depois', x.depois))
                                       FROM (SELECT * FROM d ORDER BY antes, id LIMIT 20) x), '[]'::jsonb),
    'choques_google', t.choques,
    'choques_google_lista', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'quando', x.quando))
                                        FROM (SELECT * FROM g ORDER BY quando, id LIMIT 20) x), '[]'::jsonb),
    'impedimento', private.brizu_fuso_impedimento(_shop, _de, _para))
    FROM n, v, t;
$$;

-- ---------------------------------------------------------------------------
-- 5) As duas portas: ver e trocar. Só a dona e as sócias
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.brizu_fuso_porta(_shop_id uuid, _fuso text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF _fuso IS NULL OR _fuso NOT IN (
       'America/Noronha', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Araguaina',
       'America/Maceio', 'America/Bahia', 'America/Sao_Paulo', 'America/Santarem',
       'America/Campo_Grande', 'America/Cuiaba', 'America/Porto_Velho', 'America/Boa_Vista',
       'America/Manaus', 'America/Eirunepe', 'America/Rio_Branco') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'fuso_invalido';
  END IF;
END $$;

CREATE FUNCTION public.brizu_previa_da_troca_de_fuso(_shop_id uuid, _fuso text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_de text;
BEGIN
  PERFORM private.brizu_fuso_porta(_shop_id, _fuso);
  SELECT s.timezone INTO STRICT v_de FROM public.shops s WHERE s.id = _shop_id;
  RETURN private.brizu_fuso_previa(_shop_id, v_de, _fuso) || jsonb_build_object('ok', true, 'ja_estava', v_de = _fuso);
END $$;
COMMENT ON FUNCTION public.brizu_previa_da_troca_de_fuso(uuid, text) IS
  'Brizu 3548: o que muda se o estabelecimento passar para _fuso, sem mudar nada. A versao volta em brizu_trocar_fuso_da_loja.';

CREATE FUNCTION public.brizu_trocar_fuso_da_loja(_shop_id uuid, _fuso text, _versao text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET lock_timeout = '5s'
-- o PostgREST leva este prazo para a chamada: 5 mil horários passam dos 8 s de quem entra na conta
SET statement_timeout = '90s' AS $$
DECLARE
  v_de text;
  v_previa jsonb;
  v_troca uuid;
  v_ids uuid[];
  v_presenca jsonb;
  r record;
BEGIN
  PERFORM private.brizu_fuso_porta(_shop_id, _fuso);

  -- a mesma ordem de quem lança folga: os profissionais, pela chave. Reserva em andamento termina antes
  FOR r IN SELECT p.id FROM public.professionals p WHERE p.shop_id = _shop_id ORDER BY p.id LOOP
    PERFORM private.trava_profissional(r.id);
  END LOOP;
  -- tenta em vez de esperar: quem segura esta trava pode estar à espera de um dos profissionais acima
  FOR i IN 1..50 LOOP
    EXIT WHEN pg_try_advisory_xact_lock(hashtextextended('fuso-da-loja:' || _shop_id::text, 0));
    IF i = 50 THEN
      RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'agenda_ocupada', HINT = 'Tente de novo em instantes.';
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;

  SELECT s.timezone INTO STRICT v_de FROM public.shops s WHERE s.id = _shop_id FOR NO KEY UPDATE;
  -- dois toques, ou duas pessoas: a segunda encontra a troca feita
  IF v_de = _fuso THEN
    RETURN jsonb_build_object('ok', true, 'ja_estava', true, 'de', v_de, 'para', _fuso);
  END IF;
  v_previa := private.brizu_fuso_previa(_shop_id, v_de, _fuso);
  IF v_previa -> 'impedimento' <> 'null'::jsonb THEN
    RETURN jsonb_build_object('ok', false, 'code', v_previa #>> '{impedimento,code}', 'previa', v_previa);
  END IF;
  IF _versao IS DISTINCT FROM v_previa ->> 'versao' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PREVIA_MUDOU', 'previa', v_previa);
  END IF;

  INSERT INTO private.brizu_troca_de_fuso (shop_id, de, para, trocado_por)
  VALUES (_shop_id, v_de, _fuso, auth.uid()) RETURNING id INTO v_troca;

  -- o cliente confirmou aquela hora do relógio, e ela não mudou: a confirmação, que o gatilho apaga, volta logo abaixo
  SELECT array_agg(m.id), jsonb_object_agg(a.id, a.client_confirmed_at) FILTER (WHERE a.client_confirmed_at IS NOT NULL)
    INTO v_ids, v_presenca
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m JOIN public.appointments a ON a.id = m.id
   WHERE m.tipo = 'horario' AND m.novo_inicio <> m.inicio;
  -- um por um, na ordem do movimento: vizinhos colados não se atropelam em appointments_no_overlap
  FOR r IN
    SELECT m.* FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m
     WHERE m.tipo = 'horario' AND m.novo_inicio <> m.inicio
     ORDER BY CASE WHEN m.novo_inicio > m.inicio THEN -extract(epoch FROM m.inicio) ELSE extract(epoch FROM m.inicio) END, m.id
  LOOP
    UPDATE public.appointments SET starts_at = r.novo_inicio, ends_at = r.novo_fim
     WHERE id = r.id AND starts_at = r.inicio AND status IN ('pending', 'confirmed'); -- cancelado neste meio-tempo não se move
  END LOOP;
  UPDATE public.appointments a SET client_confirmed_at = (p.value #>> '{}')::timestamptz
    FROM jsonb_each(v_presenca) p WHERE a.id = p.key::uuid;
  -- ninguém remarcou nada: a equipe não recebe um aviso por horário. Google e telas abertas seguem na fila
  DELETE FROM public.outbox_events o
   WHERE o.tenant_id = _shop_id AND o.channel = 'push' AND o.created_at = now() AND o.aggregate_id = ANY (v_ids);

  -- avisos que já esperavam na fila. Os que a própria troca criou (created_at = now()) já nasceram na hora nova
  FOR r IN
    UPDATE public.outbox_events o SET payload = private.brizu_fuso_no_aviso(o.payload, v_de, _fuso)
     WHERE o.tenant_id = _shop_id AND o.status <> 'DELIVERED' AND o.created_at <> now()
       AND o.payload::text ~ '"(starts_at|ends_at|slot_start|slot_end|horarios)"'
    RETURNING o.status, o.lease_expires_at
  LOOP
    IF r.status = 'PROCESSING' AND r.lease_expires_at > clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'agenda_ocupada', HINT = 'Uma mensagem está saindo. Tente de novo.';
    END IF;
  END LOOP;

  UPDATE public.appointment_holds h SET starts_at = m.novo_inicio, ends_at = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'reservado' AND h.id = m.id;
  UPDATE public.barber_schedule_blocks b SET starts_at = m.novo_inicio, ends_at = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'bloqueio' AND b.id = m.id;
  UPDATE public.barber_waiting_list w SET window_start = m.novo_inicio, window_end = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'espera' AND w.id = m.id;
  UPDATE public.coupons c SET expires_at = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'cupom' AND c.id = m.id;
  UPDATE public.shop_news n SET published_at = m.novo_inicio, expires_at = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'novidade' AND n.id = m.id;

  -- a Sofia: o que esperava um "sim" pergunta de novo, e a mesma mensagem reprocessada reconhece o horário que ela já marcou
  UPDATE private.sofia_propostas_whatsapp SET situacao = 'cancelada', encerrada_em = clock_timestamp()
   WHERE shop_id = _shop_id AND situacao = 'pendente';
  UPDATE private.sofia_confirmacoes_acao SET consumido_em = now(), desfecho = 'cancelado'
   WHERE shop_id = _shop_id AND consumido_em IS NULL;
  UPDATE public.sofia_reserva_da_mensagem SET starts_at = private.brizu_mesma_hora(starts_at, v_de, _fuso)
   WHERE shop_id = _shop_id AND starts_at > now();

  -- por último: mudar qualquer estabelecimento segura uma trava de todos (professional_tenant_mutation_barrier)
  UPDATE public.shops SET timezone = _fuso, fuso_escolhido = _fuso, fuso_confirmado_em = now() WHERE id = _shop_id;
  PERFORM private.brizu_recalcular_prontidao(ARRAY[_shop_id]);
  UPDATE private.brizu_troca_de_fuso
     SET feita_em = clock_timestamp(),
         resumo = v_previa - ARRAY['versao', 'exemplos', 'mudam_de_hora_lista', 'choques_google_lista', 'impedimento', 'de', 'para']
   WHERE id = v_troca;
  RETURN jsonb_build_object('ok', true, 'ja_estava', false, 'de', v_de, 'para', _fuso, 'previa', v_previa);
END $$;
COMMENT ON FUNCTION public.brizu_trocar_fuso_da_loja(uuid, text, text) IS
  'Brizu 3548: troca o fuso e leva junto o que está marcado, na mesma hora do relógio. Só a dona e as sócias, com a versao da prévia.';

-- ---------------------------------------------------------------------------
-- 6) O lembrete que a troca faria pular
-- ---------------------------------------------------------------------------
-- A rotina procura quem está a 24 h, a 2 h ou no tempo que a loja definiu. Quando os horários se aproximam, alguns passam por cima
-- dessa janela sem entrar nela. Esta lista diz quais, por 6 horas; o envio continua com a chave que impede o segundo.
CREATE FUNCTION public.brizu_lembretes_da_troca()
RETURNS TABLE (appointment_id uuid, shop_id uuid, tipo text, lembrete_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH a AS (
    SELECT x.id, x.shop_id, x.reminder_24h_sent_at, x.reminder_2h_sent_at,
           ((x.starts_at AT TIME ZONE s.timezone) AT TIME ZONE t.de) - t.feita_em AS antes,
           ((x.starts_at AT TIME ZONE s.timezone) AT TIME ZONE t.para) - t.feita_em AS depois
      FROM private.brizu_troca_de_fuso t
      JOIN public.shops s ON s.id = t.shop_id
      JOIN public.appointments x ON x.shop_id = t.shop_id AND x.status IN ('pending', 'confirmed')
       AND x.starts_at > now() AND x.created_at < t.feita_em
     WHERE t.feita_em > now() - interval '6 hours')
  SELECT DISTINCT a.id, a.shop_id, l.tipo, l.id
    FROM a CROSS JOIN LATERAL (
      SELECT '24h' AS tipo, NULL::uuid AS id, interval '23 hours 30 minutes' AS perto WHERE a.reminder_24h_sent_at IS NULL
      UNION ALL
      SELECT '2h', NULL, interval '1 hour 30 minutes' WHERE a.reminder_2h_sent_at IS NULL
      UNION ALL
      SELECT 'configurado', r.id, make_interval(mins => r.offset_minutes) - interval '8 minutes'
        FROM public.appointment_reminders r
       WHERE r.shop_id = a.shop_id AND r.active AND r.channel = 'whatsapp' AND r.offset_minutes > 0) l
   -- 20 minutos: a rotina roda a cada 15, e a janela pode fechar antes da próxima vez
   WHERE a.antes > l.perto AND a.depois <= l.perto + interval '20 minutes';
$$;
COMMENT ON FUNCTION public.brizu_lembretes_da_troca() IS
  'Brizu 3548: horários que pularam a janela do lembrete numa troca de fuso das últimas 6 horas. Só a rotina de lembretes lê.';

REVOKE ALL ON FUNCTION
  private.brizu_fuso_em_troca(uuid), private.brizu_fuso_trocado_desde(uuid, timestamptz),
  private.brizu_mesma_hora(timestamptz, text, text), private.brizu_fuso_no_aviso(jsonb, text, text, boolean),
  private.brizu_fuso_so_pela_troca(), private.brizu_horario_no_fuso_antigo(),
  private.brizu_fuso_o_que_muda(uuid, text, text), private.brizu_voltas_pendentes(uuid),
  private.brizu_fuso_impedimento(uuid, text, text), private.brizu_fuso_previa(uuid, text, text),
  private.brizu_fuso_porta(uuid, text),
  public.brizu_previa_da_troca_de_fuso(uuid, text), public.brizu_trocar_fuso_da_loja(uuid, text, text),
  public.brizu_lembretes_da_troca()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_previa_da_troca_de_fuso(uuid, text), public.brizu_trocar_fuso_da_loja(uuid, text, text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_lembretes_da_troca() TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
