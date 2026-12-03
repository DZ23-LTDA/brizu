-- Status do atendimento e check-in por RPC (pedido do orquestrador, 2026-12-03).
--
-- O problema: `authenticated` só tem SELECT em `appointments`. As migrações
-- antigas davam SELECT, INSERT, UPDATE, DELETE (20260620235334 e 20260730201048);
-- o squash do schema inicial único (commit e42e366, "Banco limpo") registrou só
-- SELECT (20261124000000_brizu_schema_inicial.sql:32190), e nenhuma migração
-- devolveu. Desde então, confirmar, marcar falta e voltar a pendente
-- (setAppointmentStatusServer, que fazia UPDATE pela sessão do usuário) e o
-- check-in do "Hoje" (UPDATE pelo navegador) falham com "permission denied" para
-- todo mundo. O check-in pelo QR (servidor) funcionava, mas punha 'confirmed' sem
-- olhar o status: ressuscitava atendimento cancelado ou concluído.
--
-- A correção NÃO devolve o UPDATE amplo da tabela (decisão do orquestrador). As
-- transições de status e o check-in passam por funções SECURITY DEFINER com
-- search_path fixo, que conferem QUEM chama (a equipe daquela loja), validam a
-- transição com a linha travada e gravam o histórico:
--
--   brizu_mudar_status_atendimento(_appointment_id, _status)   [authenticated]
--     * dona da loja ou membro owner/admin/manager/reception: confirmar
--       (pending -> confirmed), voltar a pendente (confirmed -> pending) e
--       marcar falta (pending|confirmed -> no_show);
--     * profissional (membro 'professional' e dono da agenda do atendimento):
--       só confirmar o PRÓPRIO atendimento;
--     * repetir o mesmo destino é idempotente; qualquer outra transição recusa
--       ESTADO_INVALIDO (cancelar e concluir têm as funções próprias:
--       cancel_appointment e complete_appointment_with_consumption);
--     * sem acesso e inexistente respondem igual (NAO_ENCONTRADO);
--     * loja em modo leitura (plano vencido) recusa LOJA_SOMENTE_LEITURA: a
--       política restritiva dz23_write_gate barrava a escrita pela API, e a função
--       (que passa por cima da RLS) confere a mesma regra (dz23_can_write).
--   brizu_checkin_atendimento(_appointment_id)                 [authenticated]
--     * mesma equipe (operadores; profissional só no próprio atendimento);
--     * só atendimento em aberto (pending|confirmed): grava checked_in_at e
--       confirma; já feito é idempotente; em falta recusa EM_FALTA (a gerência
--       desfaz a falta antes); cancelado/concluído recusa ENCERRADO.
--   brizu_checkin_por_token(_token)                            [service_role]
--     * o check-in do cliente pelo QR (o servidor limita tentativas e chama
--       esta função): a mesma regra de estado, sem sessão (o token é a
--       credencial).
--
-- Histórico: tabela nova `appointment_status_history`, preenchida por gatilho em
-- TODA mudança de status (inclusive cancelar, concluir, falta e desfazer) e em
-- todo check-in: de/para, evento, quem (SEMPRE auth.uid(); NULL = servidor ou
-- sistema; nenhum parâmetro de sessão define o ator) e origem (rótulo; só vale o
-- que uma função deste arquivo marcou NA MESMA transação). Só leitura para a
-- equipe da loja; ninguém grava pela API.
--
-- Respostas em jsonb {ok, code?, ...}. Sem dado pessoal na resposta.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- 1) histórico
CREATE TABLE IF NOT EXISTS public.appointment_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL,
  evento text NOT NULL CHECK (evento IN ('status', 'checkin')),
  de public.appointment_status,
  para public.appointment_status NOT NULL,
  feito_por uuid,
  origem text NOT NULL,
  motivo text,
  -- clock_timestamp: várias mudanças na MESMA transação ficam em ordem
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS appointment_status_history_atendimento_idx
  ON public.appointment_status_history (appointment_id, criado_em);
CREATE INDEX IF NOT EXISTS appointment_status_history_loja_idx
  ON public.appointment_status_history (shop_id, criado_em DESC);

COMMENT ON TABLE public.appointment_status_history IS
  'Histórico de status e check-in dos atendimentos (gatilho brizu_registra_historico_status). feito_por: auth.uid() ou o ator informado pela função; NULL = servidor/sistema. Só leitura para a equipe da loja.';

ALTER TABLE public.appointment_status_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "equipe le historico de status" ON public.appointment_status_history;
CREATE POLICY "equipe le historico de status" ON public.appointment_status_history
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, (SELECT auth.uid())));

REVOKE ALL ON TABLE public.appointment_status_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.appointment_status_history TO authenticated;
GRANT ALL ON TABLE public.appointment_status_history TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_registra_historico_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _ator uuid;
  _origem text;
BEGIN
  -- quem: SEMPRE a sessão autenticada (auth.uid(); NULL = servidor/sistema).
  -- Nada que o chamador possa ajustar (parâmetro de sessão) define o ator
  -- (achado ALTO do Codex, rodada 2).
  _ator := auth.uid();
  -- origem: só um rótulo, e só os valores que as funções deste projeto gravam
  -- (elas sempre sobrescrevem o parâmetro antes do UPDATE e o limpam depois);
  -- qualquer outro valor é ignorado e a origem é deduzida da sessão
  _origem := nullif(current_setting('brizu.origem_status', true), '');
  IF _origem IS NOT NULL AND _origem NOT IN ('equipe', 'checkin_equipe', 'checkin_qr') THEN
    _origem := NULL;
  END IF;
  -- o rótulo só vale se foi marcado NESTA transação (as funções gravam junto o
  -- id da transação): valor deixado na conexão por outra transação é ignorado
  -- (achado ALTO do Codex, rodada 3)
  IF coalesce(current_setting('brizu.origem_status_tx', true), '') <> txid_current()::text THEN
    _origem := NULL;
  END IF;
  -- desfazer falta (20261124001880) tem precedência: é ele que está mudando
  IF coalesce(current_setting('brizu.desfazendo_falta', true), '') = 'on' THEN
    _origem := 'desfazer_falta';
  END IF;
  -- check-in pelo QR só existe na sessão do servidor; o rótulo não vale na da equipe
  IF _origem = 'checkin_qr' AND auth.uid() IS NOT NULL THEN
    _origem := NULL;
  END IF;
  _origem := coalesce(
    _origem,
    CASE
      WHEN coalesce(current_setting('brizu.desfazendo_falta', true), '') = 'on' THEN 'desfazer_falta'
      WHEN coalesce(auth.role(), '') = 'service_role' THEN 'servidor'
      WHEN auth.uid() IS NOT NULL THEN 'sessao'
      ELSE 'sistema'
    END
  );

  -- check-in que também confirma um pendente grava UMA linha (a do check-in,
  -- com de/para), não uma "confirmação" separada que ninguém fez (DeepSeek, r3)
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.checked_in_at IS NULL AND NEW.checked_in_at IS NOT NULL) THEN
    INSERT INTO public.appointment_status_history
      (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo)
    VALUES
      (NEW.id, NEW.shop_id, 'status', OLD.status, NEW.status, _ator, _origem, NULL);
  END IF;
  IF OLD.checked_in_at IS NULL AND NEW.checked_in_at IS NOT NULL THEN
    INSERT INTO public.appointment_status_history
      (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo)
    VALUES
      (NEW.id, NEW.shop_id, 'checkin', OLD.status, NEW.status, _ator, _origem, NULL);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_registra_historico_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_registra_historico_status ON public.appointments;
CREATE TRIGGER trg_brizu_registra_historico_status
  AFTER UPDATE OF status, checked_in_at ON public.appointments
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status
        OR (OLD.checked_in_at IS NULL AND NEW.checked_in_at IS NOT NULL))
  EXECUTE FUNCTION public.brizu_registra_historico_status();

-- 2) quem opera a agenda da loja: a dona (shops.owner_id) ou membro
-- owner/admin/manager/reception DAQUELA loja (a mesma regra da política
-- "appointment operators manage shop appointments", sem o super_admin da
-- plataforma: operar a agenda é da loja)
CREATE OR REPLACE FUNCTION public.brizu_operador_da_agenda(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT _shop_id IS NOT NULL AND _user_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = _user_id)
    OR EXISTS (
      SELECT 1 FROM public.shop_members m
       WHERE m.shop_id = _shop_id AND m.user_id = _user_id
         AND m.role IN ('owner', 'admin', 'manager', 'reception')
    )
  );
$$;

REVOKE ALL ON FUNCTION public.brizu_operador_da_agenda(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_operador_da_agenda(uuid, uuid) TO service_role;

-- o profissional DONO da agenda do atendimento (membro 'professional' da loja e
-- vinculado ao profissional do atendimento), como a política
-- "professionals read own appointments"
CREATE OR REPLACE FUNCTION public.brizu_profissional_do_atendimento(_appointment_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT _appointment_id IS NOT NULL AND _user_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.appointments a
      JOIN public.professionals p
        ON p.id = a.professional_id AND p.shop_id = a.shop_id
       AND p.user_id = _user_id AND p.active = true
      JOIN public.shop_members m
        ON m.shop_id = a.shop_id AND m.user_id = _user_id AND m.role = 'professional'
     WHERE a.id = _appointment_id
  );
$$;

REVOKE ALL ON FUNCTION public.brizu_profissional_do_atendimento(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_profissional_do_atendimento(uuid, uuid) TO service_role;

-- 2b) o valor da falta num lugar só (decisão do orquestrador, 2026-12-03): centavos
-- inteiros, meio centavo para CIMA (a mesma regra de valorDaFalta no TS; round de
-- numeric positivo arredonda o meio para cima). Usada por brizu_gravar_evento_de_falta
-- (que confere o valor recebido) e por brizu_mudar_status_atendimento (que calcula o
-- valor ao marcar falta).
CREATE OR REPLACE FUNCTION public.brizu_valor_da_falta(_service_value numeric, _charge_percent integer)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  -- o round(…, 2) final só fixa a escala em centavos (o valor já é exato)
  SELECT round(round(round(_service_value * 100) * _charge_percent / 100) / 100, 2);
$$;

REVOKE ALL ON FUNCTION public.brizu_valor_da_falta(numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_valor_da_falta(numeric, integer) TO service_role;

-- brizu_gravar_evento_de_falta (20261124001880) passa a conferir o valor pela função
-- acima. O resto é IGUAL ao da 001880 (assinatura, travas, retorno, grants).
CREATE OR REPLACE FUNCTION public.brizu_gravar_evento_de_falta(
  _appointment_id uuid,
  _service_value numeric,
  _charge_percent integer,
  _charge_amount numeric,
  _reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _apt record;
  _evt record;
  _tem_evento boolean;
  _id uuid;
  _percent_agora integer;
BEGIN
  IF _charge_amount IS NULL OR _charge_amount < 0 OR _charge_percent IS NULL
     OR _charge_percent < 0 OR _service_value IS NULL OR _service_value < 0 THEN
    RAISE EXCEPTION 'valores da falta inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.service_id, a.starts_at, a.status,
         a.price
    INTO _apt
    FROM public.appointments a
   WHERE a.id = _appointment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  SELECT e.id, e.charge_amount, e.charge_percent, e.desfeita_em, e.motivo_desfeita, e.notes
    INTO _evt
    FROM public.barber_no_show_events e
   WHERE e.appointment_id = _apt.id
   FOR UPDATE;
  _tem_evento := FOUND;

  -- já registrada (não desfeita): devolve o valor GRAVADO
  IF _tem_evento AND _evt.desfeita_em IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'event_id', _evt.id, 'ja_registrada', true,
      'charge_amount', _evt.charge_amount, 'charge_percent', _evt.charge_percent);
  END IF;

  -- só grava para atendimento que ESTÁ em falta (lido com a trava)
  IF _apt.status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ESTA_EM_FALTA');
  END IF;

  -- compara-e-troca do VALOR: preço (atendimento travado) e política (FOR SHARE,
  -- com a trava consultiva da loja que também serializa a criação da primeira
  -- política) relidos aqui; se mudaram desde a leitura do chamador, VALOR_MUDOU
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _apt.shop_id::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent_agora
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _apt.shop_id
   FOR SHARE;
  IF NOT FOUND THEN
    _percent_agora := 0;
  END IF;
  IF coalesce(_apt.price, 0) <> _service_value OR _percent_agora <> _charge_percent THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_MUDOU');
  END IF;
  -- o valor também é conferido, pela regra única
  IF _charge_amount <> public.brizu_valor_da_falta(_service_value, _charge_percent) THEN
    RAISE EXCEPTION 'valor da falta não confere com preço x percentual' USING ERRCODE = '22023';
  END IF;

  IF _tem_evento THEN
    -- falta desfeita e marcada de novo: reabre a MESMA linha (índice único), com o
    -- valor de agora; o registro do desfazer vai para notes
    PERFORM set_config('brizu.desfazendo_falta', 'on', true);
    UPDATE public.barber_no_show_events
       SET charge_status = 'registered',
           service_value = _service_value,
           charge_percent = _charge_percent,
           charge_amount = _charge_amount,
           scheduled_at = _apt.starts_at,
           reason = _reason,
           notes = concat_ws(E'\n', nullif(_evt.notes, ''),
                     'Falta desfeita em ' || _evt.desfeita_em::text || ': '
                     || coalesce(_evt.motivo_desfeita, '')),
           desfeita_em = NULL,
           desfeita_por = NULL,
           motivo_desfeita = NULL,
           stripe_error = NULL,
           updated_at = now()
     WHERE id = _evt.id;
    PERFORM set_config('brizu.desfazendo_falta', '', true);
    _id := _evt.id;
  ELSE
    INSERT INTO public.barber_no_show_events (
      shop_id, appointment_id, client_id, professional_id, service_id, scheduled_at,
      service_value, charge_percent, charge_amount, charge_status, reason
    ) VALUES (
      _apt.shop_id, _apt.id, _apt.client_id, _apt.professional_id, _apt.service_id,
      _apt.starts_at, _service_value, _charge_percent, _charge_amount, 'registered', _reason
    )
    RETURNING id INTO _id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'event_id', _id, 'ja_registrada', false,
    'charge_amount', _charge_amount, 'charge_percent', _charge_percent);
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_gravar_evento_de_falta(uuid, numeric, integer, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_evento_de_falta(uuid, numeric, integer, numeric, text) TO service_role;

-- 3) mudar status (confirmar, voltar a pendente, marcar falta)
CREATE OR REPLACE FUNCTION public.brizu_mudar_status_atendimento(_appointment_id uuid, _status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _operador boolean;
  _profissional boolean;
  _atual public.appointment_status;
  _chegou_em timestamptz;
  _shop_travada uuid;
  _preco numeric;
  _percent integer;
  _evento jsonb;
  _idempotente boolean;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _status IS NULL OR _status NOT IN ('confirmed', 'pending', 'no_show') THEN
    -- cancelar: cancel_appointment; concluir: complete_appointment_with_consumption
    RETURN jsonb_build_object('ok', false, 'code', 'STATUS_INVALIDO');
  END IF;

  -- 1ª leitura sem trava, só para autorizar (quem não tem acesso não trava a
  -- linha de ninguém), como cancel_appointment
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  _operador := public.brizu_operador_da_agenda(_shop, _uid);
  _profissional := NOT _operador AND public.brizu_profissional_do_atendimento(_appointment_id, _uid);
  -- profissional: só confirmar o próprio atendimento
  IF _shop IS NULL OR NOT (_operador OR (_profissional AND _status = 'confirmed')) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- loja em modo leitura (plano vencido): a política restritiva dz23_write_gate
  -- barrava a escrita pela API; esta função passa por cima da RLS, então confere
  -- a mesma regra
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- autorizado: trava a linha e decide a transição com o status vigente
  SELECT a.status, a.checked_in_at, a.shop_id, coalesce(a.price, 0)
    INTO _atual, _chegou_em, _shop_travada, _preco
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização INTEIRA de novo com a linha travada (cada comando enxerga o que
  -- foi gravado enquanto esperava a trava): apagado, movido de loja ou de
  -- profissional, membro removido ou papel trocado no meio (DeepSeek r2, Codex r3)
  IF NOT FOUND OR _shop_travada IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR (_status = 'confirmed'
                 AND public.brizu_profissional_do_atendimento(_appointment_id, _uid))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- cliente que já chegou (check-in) não vira falta nem volta a pendente
  -- (achado ALTO do Codex): o atendimento segue para concluir ou cancelar. Vale
  -- também na repetição: falta antiga com chegada registrada não ganha evento de
  -- cobrança (DeepSeek, rodada 5)
  IF _chegou_em IS NOT NULL AND _status IN ('pending', 'no_show') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_CHEGOU', 'status', _atual::text);
  END IF;
  _idempotente := _atual::text = _status;
  IF NOT _idempotente THEN
    IF NOT (
         (_status = 'confirmed' AND _atual = 'pending')
      OR (_status = 'pending' AND _atual = 'confirmed')
      OR (_status = 'no_show' AND _atual IN ('pending', 'confirmed'))
    ) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _atual::text);
    END IF;

    -- 'equipe': Agenda ou Hoje (as duas telas usam o mesmo servidor)
    PERFORM set_config('brizu.origem_status', 'equipe', true);
    PERFORM set_config('brizu.origem_status_tx', txid_current()::text, true);
    UPDATE public.appointments SET status = _status::public.appointment_status
     WHERE id = _appointment_id AND status = _atual;
    PERFORM set_config('brizu.origem_status', '', true);
    PERFORM set_config('brizu.origem_status_tx', '', true);
  END IF;

  IF _status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', true, 'status', _status, 'idempotente', _idempotente);
  END IF;

  -- FALTA: o evento de cobrança é gravado NESTA transação (achado ALTO do Codex,
  -- rodada 4; opção B do orquestrador): falta e evento existem juntos ou nenhum
  -- dos dois. Também na repetição (falta marcada pelo caminho antigo, sem evento:
  -- grava agora; já registrada: devolve a gravada). Preço e percentual lidos com as
  -- MESMAS travas de brizu_gravar_evento_de_falta (atendimento já travado acima;
  -- trava consultiva da loja + política FOR SHARE), e o valor pela regra única.
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _shop::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _shop
   FOR SHARE;
  IF NOT FOUND THEN
    _percent := 0;
  END IF;
  _evento := public.brizu_gravar_evento_de_falta(
    _appointment_id, _preco, _percent, public.brizu_valor_da_falta(_preco, _percent), NULL);
  IF coalesce((_evento ->> 'ok')::boolean, false) IS NOT TRUE THEN
    -- não deve acontecer (mesma transação, linha travada); se acontecer, desfaz
    -- também a troca de status: nunca falta sem evento
    RAISE EXCEPTION 'falta sem evento de cobrança: %', coalesce(_evento ->> 'code', '?')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', _status, 'idempotente', _idempotente,
    'event_id', _evento ->> 'event_id',
    'charge_amount', (_evento ->> 'charge_amount')::numeric);
END;
$$;

COMMENT ON FUNCTION public.brizu_mudar_status_atendimento(uuid, text) IS
  'Confirmar, voltar a pendente e marcar falta: operadores da loja (dona; owner/admin/manager/reception); profissional só confirma o próprio. Transição validada com a linha travada; histórico por gatilho. Marcar falta grava o evento de cobrança na MESMA transação (brizu_gravar_evento_de_falta; valor por brizu_valor_da_falta). Cancelar e concluir têm funções próprias.';

REVOKE ALL ON FUNCTION public.brizu_mudar_status_atendimento(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mudar_status_atendimento(uuid, text) TO authenticated;

-- 4) check-in: o núcleo (estado com a linha travada), sem autorização própria
CREATE OR REPLACE FUNCTION public.brizu_fazer_checkin(_appointment_id uuid, _origem text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _atual public.appointment_status;
  _ja timestamptz;
  _aviso_antes text;
BEGIN
  SELECT a.status, a.checked_in_at INTO _atual, _ja
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF _atual = 'no_show' THEN
    -- a falta só sai pelo desfazer (dona/gerência; migração 20261124001880)
    RETURN jsonb_build_object('ok', false, 'code', 'EM_FALTA');
  END IF;
  IF _atual NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO');
  END IF;
  IF _ja IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'ja_feito', true);
  END IF;

  -- check-in não avisa o cliente de "confirmado" (o gatilho de aviso já pula
  -- confirmação com checked_in_at; aqui só por garantia); o valor anterior do
  -- aviso volta depois do UPDATE (DeepSeek, r3)
  _aviso_antes := coalesce(current_setting('brizu.avisar_cliente', true), '');
  PERFORM set_config('brizu.avisar_cliente', 'off', true);
  PERFORM set_config('brizu.origem_status', _origem, true);
  PERFORM set_config('brizu.origem_status_tx', txid_current()::text, true);
  UPDATE public.appointments
     SET checked_in_at = now(), status = 'confirmed'
   WHERE id = _appointment_id;
  PERFORM set_config('brizu.origem_status', '', true);
  PERFORM set_config('brizu.origem_status_tx', '', true);
  PERFORM set_config('brizu.avisar_cliente', _aviso_antes, true);
  RETURN jsonb_build_object('ok', true, 'ja_feito', false);
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_fazer_checkin(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- 5) check-in pela equipe (Hoje)
CREATE OR REPLACE FUNCTION public.brizu_checkin_atendimento(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _shop_travada uuid;
  _operador boolean;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  _operador := public.brizu_operador_da_agenda(_shop, _uid);
  IF _shop IS NULL OR NOT (
       _operador OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- loja em modo leitura: a mesma regra da política dz23_write_gate
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- trava e autoriza de novo por inteiro (movido de loja ou de profissional,
  -- membro removido ou papel trocado no meio; DeepSeek r2, Codex r3)
  SELECT a.shop_id INTO _shop_travada FROM public.appointments a
   WHERE a.id = _appointment_id FOR UPDATE;
  IF NOT FOUND OR _shop_travada IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  RETURN public.brizu_fazer_checkin(_appointment_id, 'checkin_equipe');
END;
$$;

COMMENT ON FUNCTION public.brizu_checkin_atendimento(uuid) IS
  'Check-in pela equipe: operadores da loja ou o profissional do atendimento; só em aberto (em falta: EM_FALTA; encerrado: ENCERRADO); idempotente; histórico por gatilho.';

REVOKE ALL ON FUNCTION public.brizu_checkin_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_checkin_atendimento(uuid) TO authenticated;

-- 6) check-in do cliente pelo QR (o servidor limita tentativas e chama esta função)
CREATE OR REPLACE FUNCTION public.brizu_checkin_por_token(_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _id uuid;
  _r jsonb;
  _dados jsonb;
BEGIN
  IF _token IS NULL OR length(_token) < 8 OR length(_token) > 64 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  SELECT a.id INTO _id FROM public.appointments a WHERE a.check_in_token = _token;
  IF _id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- o servidor responde e avisa a loja (n8n) com o que vem DAQUI (o atendimento que
  -- a função travou), sem depender de uma segunda leitura (Codex/DeepSeek, rodada 6)
  _r := public.brizu_fazer_checkin(_id, 'checkin_qr');
  IF coalesce((_r ->> 'ok')::boolean, false) THEN
    SELECT jsonb_build_object('appointment_id', a.id, 'shop_id', a.shop_id, 'starts_at', a.starts_at)
      INTO _dados FROM public.appointments a WHERE a.id = _id;
    RETURN _r || _dados;
  END IF;
  RETURN _r || jsonb_build_object('appointment_id', _id);
END;
$$;

COMMENT ON FUNCTION public.brizu_checkin_por_token(text) IS
  'Check-in do cliente pelo QR (o token é a credencial; o servidor limita tentativas). Só em aberto; em falta: EM_FALTA; encerrado: ENCERRADO; idempotente. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_checkin_por_token(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_checkin_por_token(text) TO service_role;

COMMIT;
