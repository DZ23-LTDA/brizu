-- Retorno sugerido (item 1.225). Cada serviço pode ter "retorno em N dias"; o estabelecimento liga o convite por WhatsApp.
--   * A data nasce quando o atendimento é concluído, em recommended_returns, onde só o registro do atendimento gravava. Quem atendeu ou a
--     equipe muda ou tira. O campo reason é texto livre da ficha: só o registro do atendimento grava, e nenhuma rotina do convite lê.
--   * recommended_returns segue fechada ao navegador (20261124003142). O acesso volta só pelas funções daqui.
--   * O convite é divulgação: só com o aceite do próprio cliente, e no máximo UMA divulgação por pessoa em 7 dias em cada
--     estabelecimento, somando campanha e retorno. A campanha passa a respeitar a mesma regra.
--   * A mensagem e o endereço nunca dizem o serviço. O endereço leva um código sem significado.
-- Desfazer: docs/deploy/rollback/20261124003484-desfaz-retorno-sugerido.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3484: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 1. Colunas ------------------------------------------------------------------
ALTER TABLE public.services ADD COLUMN return_after_days integer
  CONSTRAINT services_return_after_days_check CHECK (return_after_days BETWEEN 1 AND 365);
COMMENT ON COLUMN public.services.return_after_days IS 'Brizu 3484: retorno sugerido, em dias. Nulo = sem sugestão.';

-- created_by nulo = data automática, do prazo do serviço; preenchido = alguém ajustou ou tirou
ALTER TABLE public.recommended_returns
  ADD COLUMN send_state text NOT NULL DEFAULT 'pending'
    CONSTRAINT recommended_returns_send_state_check CHECK (send_state IN ('pending', 'sending', 'sent', 'uncertain', 'not_sent')),
  ADD COLUMN send_reason text,
  ADD COLUMN reserved_until timestamptz,
  ADD COLUMN send_started_at timestamptz,
  ADD COLUMN link_code text,
  ADD CONSTRAINT recommended_returns_send_started_check CHECK (send_state NOT IN ('sending', 'sent', 'uncertain') OR send_started_at IS NOT NULL);
-- Um retorno por atendimento. Corrigir o registro criava outra linha e ignorava a anterior: a que vale fica com o atendimento e as
-- antigas continuam na ficha, sem ele. O vínculo fica guardado para a reversão; retorno sem atendimento nunca vira convite
CREATE TABLE private.brizu_retorno_antigo (
  retorno_id uuid PRIMARY KEY REFERENCES public.recommended_returns (id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES public.appointments (id) ON DELETE CASCADE
);
CREATE INDEX brizu_retorno_antigo_appointment_idx ON private.brizu_retorno_antigo (appointment_id);
COMMENT ON TABLE private.brizu_retorno_antigo IS 'Brizu 3484: de qual atendimento era a data de retorno trocada antes de haver uma só por atendimento.';
ALTER TABLE private.brizu_retorno_antigo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_retorno_antigo FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_retorno_antigo (retorno_id, appointment_id)
SELECT d.id, d.appointment_id
  FROM (SELECT x.id, x.appointment_id, row_number() OVER (PARTITION BY x.appointment_id
                                        ORDER BY (x.status <> 'ignored') DESC, x.created_at DESC, x.id) AS ordem
          FROM public.recommended_returns x WHERE x.appointment_id IS NOT NULL) d
 WHERE d.ordem > 1;
UPDATE public.recommended_returns r SET appointment_id = NULL
  FROM private.brizu_retorno_antigo v WHERE v.retorno_id = r.id;
CREATE UNIQUE INDEX recommended_returns_um_por_atendimento ON public.recommended_returns (appointment_id) WHERE appointment_id IS NOT NULL;
CREATE UNIQUE INDEX recommended_returns_codigo ON public.recommended_returns (link_code) WHERE link_code IS NOT NULL;
CREATE INDEX recommended_returns_a_enviar ON public.recommended_returns (shop_id, recommended_for) WHERE send_state = 'pending';
CREATE INDEX recommended_returns_enviados ON public.recommended_returns (client_id, send_started_at) WHERE send_started_at IS NOT NULL;
CREATE INDEX whatsapp_campaign_recipients_client_idx ON public.whatsapp_campaign_recipients (client_id) WHERE client_id IS NOT NULL;

-- Linha = ligado. Desligar apaga; ligar de novo recomeça a contar daquele dia
CREATE TABLE private.brizu_retorno_automatico (
  shop_id uuid NOT NULL PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  ligado_em timestamptz NOT NULL DEFAULT now(),
  ligado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL
);
CREATE INDEX brizu_retorno_automatico_ligado_por_idx ON private.brizu_retorno_automatico (ligado_por);
ALTER TABLE private.brizu_retorno_automatico ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_retorno_automatico FROM PUBLIC, anon, authenticated, service_role;

-- 2. A data nasce -------------------------------------------------------------
CREATE FUNCTION private.brizu_retorno_ao_concluir() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- atendimento antigo lançado agora não cria convite no passado
  INSERT INTO public.recommended_returns (shop_id, client_id, appointment_id, recommended_for)
  SELECT NEW.shop_id, NEW.client_id, NEW.id, d.dia
    FROM public.services s
   CROSS JOIN LATERAL (SELECT private.brizu_dia_da_loja(NEW.shop_id, NEW.starts_at) + s.return_after_days AS dia) d
   WHERE s.id = NEW.service_id AND s.return_after_days IS NOT NULL AND d.dia > private.brizu_dia_da_loja(NEW.shop_id, now())
  ON CONFLICT (appointment_id) WHERE appointment_id IS NOT NULL DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER brizu_retorno_ao_concluir AFTER INSERT OR UPDATE OF status ON public.appointments
  FOR EACH ROW WHEN (NEW.status = 'completed' AND NEW.client_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_retorno_ao_concluir();

-- O prazo novo vale também para quem já foi atendido, menos para a data que alguém ajustou ou tirou. O reservado também refaz:
-- antes de enviar, 'tentando' confere a linha, e a que sumiu não sai
CREATE FUNCTION private.brizu_retorno_ao_mudar_prazo() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM public.recommended_returns r USING public.appointments a
   WHERE a.id = r.appointment_id AND a.service_id = NEW.id AND r.created_by IS NULL AND r.send_state = 'pending'
     AND r.status = 'recommended';
  IF NEW.return_after_days IS NOT NULL THEN
    INSERT INTO public.recommended_returns (shop_id, client_id, appointment_id, recommended_for)
    SELECT a.shop_id, a.client_id, a.id, d.dia
      FROM public.appointments a
     CROSS JOIN LATERAL (SELECT private.brizu_dia_da_loja(a.shop_id, a.starts_at) + NEW.return_after_days AS dia) d
     WHERE a.service_id = NEW.id AND a.shop_id = NEW.shop_id AND a.status = 'completed' AND a.client_id IS NOT NULL
       AND a.starts_at > now() - make_interval(days => NEW.return_after_days + 1)
       AND d.dia > private.brizu_dia_da_loja(a.shop_id, now())
    ON CONFLICT (appointment_id) WHERE appointment_id IS NOT NULL DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER brizu_retorno_ao_mudar_prazo AFTER UPDATE OF return_after_days ON public.services
  FOR EACH ROW WHEN (NEW.return_after_days IS DISTINCT FROM OLD.return_after_days)
  EXECUTE FUNCTION private.brizu_retorno_ao_mudar_prazo();

-- 3. Quem pode sair -----------------------------------------------------------
-- Uma divulgação por pessoa em 7 dias. O que está saindo, ou pode ter saído, conta
CREATE FUNCTION private.brizu_divulgacao_recente(_shop uuid, _client uuid, _menos_destinatario uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.recommended_returns r
                  WHERE r.client_id = _client AND r.shop_id = _shop AND r.send_state IN ('sending', 'sent', 'uncertain')
                    AND r.send_started_at > now() - interval '7 days')
      OR EXISTS (SELECT 1 FROM public.whatsapp_campaign_recipients d
                   LEFT JOIN public.outbox_events o ON o.id = d.outbox_event_id
                  WHERE d.client_id = _client AND d.shop_id = _shop AND d.id IS DISTINCT FROM _menos_destinatario
                    AND d.status IN ('processing', 'sent', 'delivered', 'read')
                    AND coalesce(d.sent_at, o.delivery_started_at, d.created_at) > now() - interval '7 days');
$$;

-- Por que este retorno não sai; nulo = sai. 'pagina' e 'recente' passam sozinhos, os outros são definitivos
CREATE FUNCTION private.brizu_retorno_impedimento(_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
      WHEN r.status <> 'recommended' THEN 'retirado'
      WHEN a.id IS NULL OR a.status <> 'completed' THEN 'desfeito'
      WHEN c.anonimizada_em IS NOT NULL OR c.archived_at IS NOT NULL THEN 'ficha'
      WHEN private.brizu_fone_nacional_valido(c.phone) IS NOT TRUE THEN 'telefone'
      WHEN private.brizu_numero_bloqueado(r.shop_id, private.brizu_cadastro_fone_nacional(c.phone), c.id) THEN 'bloqueado'
      WHEN EXISTS (SELECT 1 FROM public.appointments x
                    WHERE x.client_id = r.client_id AND x.shop_id = r.shop_id
                      AND x.status NOT IN ('completed', 'canceled', 'no_show') AND x.ends_at > now()) THEN 'marcou'
      -- dois serviços na mesma visita são dois atendimentos: só conta quem voltou em outro dia
      WHEN EXISTS (SELECT 1 FROM public.appointments x
                    WHERE x.client_id = r.client_id AND x.shop_id = r.shop_id AND x.status = 'completed' AND x.starts_at > a.starts_at
                      AND private.brizu_dia_da_loja(x.shop_id, x.starts_at) > private.brizu_dia_da_loja(a.shop_id, a.starts_at)) THEN 'voltou'
      WHEN NOT (s.active AND s.public_visible) THEN 'servico'
      WHEN private.dz23_has_active_marketing_consent(r.shop_id, r.client_id, now()) IS NOT TRUE THEN 'aceite'
      -- a vista pública junta plano, página no ar e agendamento aberto
      WHEN NOT EXISTS (SELECT 1 FROM dz23_public_projection.public_services p WHERE p.id = s.id) THEN 'pagina'
      WHEN private.brizu_divulgacao_recente(r.shop_id, r.client_id) THEN 'recente'
    END
    FROM public.recommended_returns r
    JOIN public.clients c ON c.id = r.client_id
    LEFT JOIN public.appointments a ON a.id = r.appointment_id
    LEFT JOIN public.services s ON s.id = a.service_id
   WHERE r.id = _id;
$$;

-- 4. Equipe -------------------------------------------------------------------
-- Dona, sócia, administração, gerência e recepção; e o profissional daquele atendimento, enquanto é da equipe
CREATE FUNCTION private.brizu_retorno_pode_mexer(_shop uuid, _professional uuid, _user uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(_shop IS NOT NULL AND _user IS NOT NULL AND (
    public.is_shop_staff(_shop, _user)
    OR (public.is_shop_member(_shop, _user)
        AND EXISTS (SELECT 1 FROM public.professionals p WHERE p.id = _professional AND p.shop_id = _shop AND p.user_id = _user))), false);
$$;

CREATE FUNCTION public.brizu_retorno_do_atendimento(_appointment_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a record;
  r public.recommended_returns;
BEGIN
  SELECT x.id, x.shop_id, x.professional_id, x.client_id, x.status, x.starts_at, s.return_after_days INTO a
    FROM public.appointments x JOIN public.services s ON s.id = x.service_id WHERE x.id = _appointment_id;
  -- atendimento que não existe e atendimento alheio respondem igual
  IF NOT private.brizu_retorno_pode_mexer(a.shop_id, a.professional_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO r FROM public.recommended_returns x WHERE x.appointment_id = a.id;
  RETURN jsonb_build_object(
    'data', CASE WHEN r.status = 'recommended' THEN r.recommended_for END,
    'dias_do_servico', a.return_after_days,
    'ajustado', r.created_by IS NOT NULL,
    'situacao', coalesce(r.send_state, 'pending'),
    'hoje', private.brizu_dia_da_loja(a.shop_id, now()),
    'ate', private.brizu_dia_da_loja(a.shop_id, a.starts_at) + 365,
    'pode_mudar', a.status = 'completed' AND a.client_id IS NOT NULL AND coalesce(r.send_state, 'pending') IN ('pending', 'not_sent'));
END;
$$;

-- _data nula = tirar o retorno daquele atendimento
CREATE FUNCTION public.brizu_ajustar_retorno(_appointment_id uuid, _data date) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a record;
BEGIN
  SELECT x.id, x.shop_id, x.professional_id, x.client_id, x.status, x.starts_at INTO a
    FROM public.appointments x WHERE x.id = _appointment_id FOR SHARE;
  IF NOT private.brizu_retorno_pode_mexer(a.shop_id, a.professional_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_plano_acesso(a.shop_id) p WHERE p.access IN ('FULL', 'TRIAL', 'GRACE')) THEN
    RAISE EXCEPTION 'plano_sem_acesso' USING ERRCODE = '55000';
  END IF;
  IF a.status <> 'completed' OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = a.client_id AND c.anonimizada_em IS NULL) THEN
    RAISE EXCEPTION 'atendimento_sem_retorno' USING ERRCODE = '55000';
  END IF;
  IF _data <= private.brizu_dia_da_loja(a.shop_id, now()) OR _data > private.brizu_dia_da_loja(a.shop_id, a.starts_at) + 365 THEN
    RAISE EXCEPTION 'data_fora_do_prazo' USING ERRCODE = '22023';
  END IF;
  -- tirar grava a data de hoje só para a linha existir: sem ela, o prazo do serviço criaria o retorno de novo
  INSERT INTO public.recommended_returns AS r (shop_id, client_id, appointment_id, recommended_for, status, created_by)
  VALUES (a.shop_id, a.client_id, a.id, coalesce(_data, private.brizu_dia_da_loja(a.shop_id, now())),
          CASE WHEN _data IS NULL THEN 'ignored' ELSE 'recommended' END, auth.uid())
  ON CONFLICT (appointment_id) WHERE appointment_id IS NOT NULL DO UPDATE
    SET recommended_for = coalesce(_data, r.recommended_for), status = EXCLUDED.status, created_by = EXCLUDED.created_by,
        send_state = 'pending', send_reason = NULL, reserved_until = NULL, updated_at = now()
    WHERE r.send_state IN ('pending', 'not_sent');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'convite_ja_saiu' USING ERRCODE = '55000';
  END IF;
  RETURN public.brizu_retorno_do_atendimento(_appointment_id);
END;
$$;

-- 5. Ligar e ver o alcance ----------------------------------------------------
-- Dona, sócia, administração e gerência veem; só as três primeiras ligam
CREATE FUNCTION public.brizu_retorno_automatico(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_hoje date := private.brizu_dia_da_loja(_shop_id, now());
BEGIN
  IF auth.uid() IS NULL OR public.brizu_gerencia_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH proximos AS (
      SELECT r.client_id, private.brizu_retorno_impedimento(r.id) AS motivo FROM public.recommended_returns r
       WHERE r.shop_id = _shop_id AND r.send_state = 'pending' AND r.status = 'recommended' AND r.recommended_for BETWEEN v_hoje AND v_hoje + 30
    ), pessoas AS (
      -- quem tem um retorno que sai conta como quem recebe, mesmo que outro dela não saia
      SELECT p.client_id, bool_or(p.motivo IS NULL OR p.motivo IN ('pagina', 'recente')) AS recebe,
             min(p.motivo) FILTER (WHERE p.motivo NOT IN ('pagina', 'recente')) AS motivo
        FROM proximos p GROUP BY p.client_id
    )
    SELECT jsonb_build_object(
      'ligado_em', (SELECT l.ligado_em FROM private.brizu_retorno_automatico l WHERE l.shop_id = _shop_id),
      'pode_mudar', public.is_shop_owner(_shop_id, auth.uid()) IS TRUE,
      'servicos_com_prazo', (SELECT count(*) FROM public.services s WHERE s.shop_id = _shop_id AND s.active AND s.return_after_days IS NOT NULL),
      'pagina_no_ar', EXISTS (SELECT 1 FROM dz23_public_projection.public_services p WHERE p.shop_id = _shop_id),
      -- a conexão oficial da Meta só aceita mensagem até 24 h depois da última conversa
      'pela_meta', EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.active_whatsapp_provider = 'meta'),
      'recebem', (SELECT count(*) FROM pessoas p WHERE p.recebe),
      'de_fora', (SELECT coalesce(jsonb_object_agg(f.motivo, f.quantas), '{}'::jsonb)
                    FROM (SELECT p.motivo, count(*) AS quantas FROM pessoas p WHERE NOT p.recebe GROUP BY p.motivo) f),
      'enviados_em_30_dias', (SELECT count(*) FROM public.recommended_returns r
                               WHERE r.shop_id = _shop_id AND r.send_state = 'sent' AND r.send_started_at > now() - interval '30 days')));
END;
$$;

CREATE FUNCTION public.brizu_ligar_retorno_automatico(_shop_id uuid, _ligar boolean) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ligar IS NULL THEN
    RAISE EXCEPTION 'escolha inválida' USING ERRCODE = '22023';
  END IF;
  IF _ligar THEN
    IF NOT EXISTS (SELECT 1 FROM private.brizu_plano_acesso(_shop_id) p WHERE p.access IN ('FULL', 'TRIAL', 'GRACE')) THEN
      RAISE EXCEPTION 'plano_sem_acesso' USING ERRCODE = '55000';
    END IF;
    INSERT INTO private.brizu_retorno_automatico (shop_id, ligado_por) VALUES (_shop_id, auth.uid()) ON CONFLICT (shop_id) DO NOTHING;
  ELSE
    -- desligar vale mesmo com o plano vencido
    DELETE FROM private.brizu_retorno_automatico l WHERE l.shop_id = _shop_id;
  END IF;
  IF FOUND THEN
    INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, entity_id)
    VALUES (_shop_id, auth.uid(), CASE WHEN _ligar THEN 'retorno_automatico.ligado' ELSE 'retorno_automatico.desligado' END, 'shops', _shop_id);
  END IF;
  RETURN public.brizu_retorno_automatico(_shop_id);
END;
$$;

-- 6. Envio --------------------------------------------------------------------
-- O que passa sozinho espera um dia; o resto se encerra com o motivo
CREATE FUNCTION private.brizu_retorno_barrar(_id uuid, _motivo text) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.recommended_returns r SET
    send_state = CASE WHEN _motivo IN ('pagina', 'recente') THEN 'pending' ELSE 'not_sent' END,
    reserved_until = CASE WHEN _motivo IN ('pagina', 'recente') THEN now() + interval '1 day' END,
    send_reason = _motivo, updated_at = now()
   WHERE r.id = _id AND r.send_state = 'pending';
$$;

-- Reserva por 5 min os próximos convites, das 9h às 20h no relógio do estabelecimento (o mesmo horário do pedido de avaliação),
-- até 20 por estabelecimento. Só data a partir do dia em que ligou; passou 7 dias, desiste. Envio que ficou no meio por mais de
-- uma hora pode ter saído: nunca se repete.
CREATE FUNCTION public.brizu_retornos_a_enviar(_limite integer) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid;
  v_motivo text;
  v_lista jsonb := '[]'::jsonb;
BEGIN
  UPDATE public.recommended_returns r SET send_state = 'uncertain', send_reason = 'interrompido', updated_at = now()
   WHERE r.send_started_at < now() - interval '1 hour' AND r.send_state = 'sending';
  UPDATE public.recommended_returns r SET send_state = 'not_sent', send_reason = 'prazo', reserved_until = NULL, updated_at = now()
    FROM private.brizu_retorno_automatico l
   WHERE l.shop_id = r.shop_id AND r.send_state = 'pending' AND r.recommended_for < private.brizu_dia_da_loja(l.shop_id, now()) - 7;

  FOR v_id IN
    SELECT f.id FROM (
      SELECT r.id, r.recommended_for, row_number() OVER (PARTITION BY r.shop_id ORDER BY r.recommended_for, r.id) AS vez
        FROM private.brizu_retorno_automatico l
        JOIN public.shops s ON s.id = l.shop_id AND extract(hour FROM now() AT TIME ZONE s.timezone) BETWEEN 9 AND 19
        JOIN public.recommended_returns r ON r.shop_id = l.shop_id AND r.send_state = 'pending'
         AND r.recommended_for BETWEEN private.brizu_dia_da_loja(l.shop_id, l.ligado_em) AND private.brizu_dia_da_loja(l.shop_id, now())
         AND (r.reserved_until IS NULL OR r.reserved_until < now())) f
     WHERE f.vez <= 20
     ORDER BY f.vez, f.recommended_for, f.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 100)
  LOOP
    PERFORM 1 FROM public.recommended_returns r
      WHERE r.id = v_id AND r.send_state = 'pending' AND (r.reserved_until IS NULL OR r.reserved_until < now())
      FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    v_motivo := private.brizu_retorno_impedimento(v_id);
    IF v_motivo IS NOT NULL THEN
      PERFORM private.brizu_retorno_barrar(v_id, v_motivo);
      CONTINUE;
    END IF;
    UPDATE public.recommended_returns r SET reserved_until = now() + interval '5 minutes', send_reason = NULL,
           link_code = coalesce(r.link_code, replace(gen_random_uuid()::text, '-', ''))
     WHERE r.id = v_id;
    v_lista := v_lista || (
      SELECT jsonb_build_object('id', r.id, 'shop_id', r.shop_id, 'client_id', r.client_id, 'nome', c.name, 'telefone', c.phone,
                                'loja', s.name, 'slug', s.slug, 'codigo', r.link_code)
        FROM public.recommended_returns r JOIN public.clients c ON c.id = r.client_id JOIN public.shops s ON s.id = r.shop_id
       WHERE r.id = v_id);
  END LOOP;
  RETURN v_lista;
END;
$$;

-- 'tentando' confere tudo de novo e diz se pode sair: o servidor só envia com true. 'devolver' é para quando certamente nada saiu
CREATE FUNCTION public.brizu_registrar_envio_do_retorno(_id uuid, _resultado text, _motivo text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  r public.recommended_returns;
  v_motivo text;
BEGIN
  IF _resultado IS NULL OR _resultado NOT IN ('tentando', 'enviado', 'incerto', 'devolver', 'nao_enviado') THEN
    RAISE EXCEPTION 'resultado inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.recommended_returns x WHERE x.id = _id FOR UPDATE;
  IF _resultado = 'tentando' THEN
    -- desligar espera quem já passou daqui, e quem chega depois de desligar não passa
    PERFORM 1 FROM private.brizu_retorno_automatico l WHERE l.shop_id = r.shop_id FOR SHARE;
    IF NOT FOUND OR r.send_state <> 'pending' OR r.link_code IS NULL THEN
      RETURN false;
    END IF;
    -- a equipe pode ter mudado a data depois da reserva, e o relógio pode ter passado das 20h: a linha volta à fila na hora certa
    IF r.reserved_until IS NULL OR r.reserved_until < now() OR r.recommended_for > private.brizu_dia_da_loja(r.shop_id, now())
       OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = r.shop_id AND extract(hour FROM now() AT TIME ZONE s.timezone) BETWEEN 9 AND 19) THEN
      RETURN false;
    END IF;
    -- a campanha usa a mesma trava: as duas não passam juntas pela regra dos 7 dias
    PERFORM private.brizu_travar_divulgacao(r.shop_id, r.client_id);
    v_motivo := private.brizu_retorno_impedimento(_id);
    IF v_motivo IS NOT NULL THEN
      PERFORM private.brizu_retorno_barrar(_id, v_motivo);
      RETURN false;
    END IF;
    UPDATE public.recommended_returns x SET send_state = 'sending', send_started_at = clock_timestamp(), reserved_until = NULL, updated_at = now()
     WHERE x.id = _id;
    RETURN true;
  END IF;
  UPDATE public.recommended_returns x SET
    send_state = CASE _resultado WHEN 'enviado' THEN 'sent' WHEN 'incerto' THEN 'uncertain' WHEN 'devolver' THEN 'pending' ELSE 'not_sent' END,
    send_started_at = CASE WHEN _resultado IN ('enviado', 'incerto') THEN x.send_started_at END,
    reserved_until = CASE WHEN _resultado = 'devolver' THEN now() + interval '15 minutes' END,
    send_reason = _motivo, updated_at = now()
   WHERE x.id = _id AND (x.send_state = 'sending' OR (x.send_state = 'uncertain' AND _resultado = 'enviado'));
  RETURN FOUND;
END;
$$;

CREATE FUNCTION private.brizu_travar_divulgacao(_shop uuid, _client uuid) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('brizu-divulgacao:' || _shop::text || ':' || _client::text, 0)) $$;

-- O serviço só aparece depois de abrir. Código vencido, de outro endereço ou que não existe responde nulo
CREATE FUNCTION public.brizu_abrir_retorno(_slug text, _codigo text) RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT p.id FROM public.recommended_returns r
    JOIN public.shops s ON s.id = r.shop_id AND s.slug = _slug
    JOIN public.appointments a ON a.id = r.appointment_id
    JOIN dz23_public_projection.public_services p ON p.id = a.service_id
   WHERE r.link_code = _codigo AND r.send_started_at > now() - interval '60 days';
$$;

-- 7. A campanha respeita os 7 dias --------------------------------------------
SELECT pg_temp.trocar(
  'public.dz23_begin_whatsapp_campaign_delivery(uuid,uuid,uuid,boolean)',
  '  IF _preflight_only THEN',
  '  -- uma divulgação por pessoa em 7 dias, somando campanha e retorno (20261124003484)
  PERFORM private.brizu_travar_divulgacao(v_recipient.shop_id, v_recipient.client_id);
  IF private.brizu_divulgacao_recente(v_recipient.shop_id, v_recipient.client_id, v_recipient.id) THEN
    UPDATE public.whatsapp_campaign_recipients
       SET status = ''skipped'',
           error = ''divulgacao_ha_menos_de_7_dias''
     WHERE id = v_recipient.id;
    PERFORM public.dz23_finish_whatsapp_campaign(v_recipient.campaign_id);
    RETURN;
  END IF;

  IF _preflight_only THEN');

-- 8. Cópia do titular ---------------------------------------------------------
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  $de$'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,$de$,
  $para$'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'convite_enviado_em', CASE WHEN x.send_state = 'sent' THEN x.send_started_at END,$para$);

-- 9. Permissões ---------------------------------------------------------------
REVOKE ALL ON FUNCTION private.brizu_retorno_ao_concluir() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_retorno_ao_mudar_prazo() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_divulgacao_recente(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_retorno_impedimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_retorno_pode_mexer(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_retorno_barrar(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_travar_divulgacao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.brizu_retorno_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_retorno_do_atendimento(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_ajustar_retorno(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ajustar_retorno(uuid, date) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_retorno_automatico(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_retorno_automatico(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_ligar_retorno_automatico(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ligar_retorno_automatico(uuid, boolean) TO authenticated;
-- só o servidor
REVOKE ALL ON FUNCTION public.brizu_retornos_a_enviar(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_retornos_a_enviar(integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_envio_do_retorno(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_envio_do_retorno(uuid, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_abrir_retorno(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_retorno(text, text) TO service_role;

-- 10. O registro do atendimento também grava a data de retorno, e agora há uma linha só por atendimento
SELECT pg_temp.trocar(
  'public.brizu_registro_gravar(uuid,text,jsonb,text,text,text,date,text,uuid,text)',
$de$  INSERT INTO public.procedure_records (
$de$,
$para$  -- 20261124003484: o convite deste atendimento já saiu, e a data nova não valeria. Avisa antes de gravar
  IF _retorno_em IS NOT NULL THEN
    -- a linha fica travada em qualquer situação: o envio que está começando espera, e o que já começou aparece logo abaixo
    PERFORM 1 FROM public.recommended_returns AS r WHERE r.appointment_id = _appointment_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.recommended_returns AS r
                WHERE r.appointment_id = _appointment_id AND r.send_state NOT IN ('pending', 'not_sent')) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RETORNO_JA_ENVIADO');
    END IF;
  END IF;

  INSERT INTO public.procedure_records (
$para$);
SELECT pg_temp.trocar(
  'public.brizu_registro_gravar(uuid,text,jsonb,text,text,text,date,text,uuid,text)',
$de$    -- o retorno novo vale; o que estava só "recomendado" para este atendimento é ignorado (não é imutável)
    UPDATE public.recommended_returns SET status = 'ignored', updated_at = pg_catalog.now()
     WHERE appointment_id = _appointment_id AND shop_id = v_a.shop_id AND status = 'recommended';
    INSERT INTO public.recommended_returns (shop_id, client_id, appointment_id, recommended_for, reason, created_by)
    VALUES (v_a.shop_id, v_a.client_id, _appointment_id, _retorno_em,
            NULLIF(pg_catalog.btrim(_retorno_motivo), ''), v_uid);
$de$,
$para$    -- 20261124003484: um retorno por atendimento; a data nova substitui a do prazo do serviço e a de antes
    INSERT INTO public.recommended_returns AS r (shop_id, client_id, appointment_id, recommended_for, reason, created_by)
    VALUES (v_a.shop_id, v_a.client_id, _appointment_id, _retorno_em,
            NULLIF(pg_catalog.btrim(_retorno_motivo), ''), v_uid)
    ON CONFLICT (appointment_id) WHERE appointment_id IS NOT NULL DO UPDATE
      SET recommended_for = EXCLUDED.recommended_for, reason = EXCLUDED.reason, status = 'recommended',
          created_by = EXCLUDED.created_by, send_state = 'pending', send_reason = NULL, reserved_until = NULL,
          updated_at = pg_catalog.now()
      WHERE r.send_state IN ('pending', 'not_sent');
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
