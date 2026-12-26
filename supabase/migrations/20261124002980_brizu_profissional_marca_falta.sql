-- A6 (limitada): o profissional marca FALTA no PRÓPRIO atendimento.
--
-- Até aqui brizu_mudar_status_atendimento deixava o profissional só confirmar o próprio atendimento; a
-- falta era da recepção. O check-in do profissional (brizu_checkin_atendimento, 20261124001920) já
-- aceitava o profissional do atendimento. Agora "Faltou" também:
--   * profissional (membro 'professional', ativo, dono da agenda do atendimento): confirmar e marcar
--     falta NO PRÓPRIO atendimento; voltar a pendente continua só do operador;
--   * a falta do profissional só vale 15 minutos DEPOIS do horário marcado (AINDA_NAO_COMECOU; a recepção não
--     tinha guarda de horário nem tolerância, então a tolerância vale só para o profissional) e nunca de novo numa
--     falta que a gerência já desfez (FALTA_DESFEITA): a falta gera cobrança prevista; o operador não muda;
--   * o resto é IGUAL: loja em modo leitura, trava e reautorização com a linha travada (movido de loja ou
--     de profissional, papel trocado no meio), cliente que já chegou não vira falta (JA_CHEGOU), só de
--     pendente/confirmado, evento de cobrança na MESMA transação com o valor decidido pelo banco (a regra
--     única brizu_valor_da_falta) e histórico por gatilho. Quem desfaz a falta segue sendo a dona/gerência
--     (brizu_desfazer_falta).
--   * o outro profissional da loja, o de outra loja, o usuário só cliente e quem não é da loja
--     seguem recebendo NAO_ENCONTRADO, igual a "não existe", e nada muda.
-- Só CREATE OR REPLACE da função: assinatura, dono e permissões (authenticated) ficam como estão; a ACL do
-- corte não muda. Rollback: docs/deploy/rollback/20261124002980-desfaz-profissional-marca-falta.sql.
BEGIN;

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
  _inicio timestamptz;
  -- quanto o profissional espera depois do início antes de poder marcar a falta (a recepção não espera)
  _tolerancia_da_falta constant interval := interval '15 minutes';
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
  -- profissional: confirmar e marcar falta no PRÓPRIO atendimento (20261124002980); voltar a
  -- pendente segue só do operador
  IF _shop IS NULL OR NOT (_operador OR (_profissional AND _status IN ('confirmed', 'no_show'))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- loja em modo leitura (plano vencido): a política restritiva dz23_write_gate
  -- barrava a escrita pela API; esta função passa por cima da RLS, então confere
  -- a mesma regra
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- autorizado: trava a linha e decide a transição com o status vigente
  SELECT a.status, a.checked_in_at, a.shop_id, coalesce(a.price, 0), a.starts_at
    INTO _atual, _chegou_em, _shop_travada, _preco, _inicio
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização INTEIRA de novo com a linha travada (cada comando enxerga o que
  -- foi gravado enquanto esperava a trava): apagado, movido de loja ou de
  -- profissional, membro removido ou papel trocado no meio (DeepSeek r2, Codex r3)
  IF NOT FOUND OR _shop_travada IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR (_status IN ('confirmed', 'no_show')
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
  -- A6: a falta do PROFISSIONAL (o operador segue como antes) só 15 min depois do horário marcado, e nunca de
  -- novo numa falta que a gerência já desfez: a falta gera cobrança prevista, então quem a marca sozinho
  -- não a faz antes do cliente poder faltar nem reabre o que a gerência dispensou (Codex, rodada 1)
  IF _status = 'no_show' AND NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    IF _inicio + _tolerancia_da_falta > now() THEN
      RETURN jsonb_build_object('ok', false, 'code', 'AINDA_NAO_COMECOU', 'status', _atual::text);
    END IF;
    IF EXISTS (SELECT 1 FROM public.barber_no_show_events e
                WHERE e.appointment_id = _appointment_id AND e.desfeita_em IS NOT NULL) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'FALTA_DESFEITA', 'status', _atual::text);
    END IF;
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
  'Confirmar, voltar a pendente e marcar falta: operadores da loja (dona; owner/admin/manager/reception); o profissional do atendimento confirma e marca falta só no PRÓPRIO atendimento, 15 minutos depois do horário e nunca numa falta já desfeita pela gerência (20261124002980). Transição validada com a linha travada; histórico por gatilho. Marcar falta grava o evento de cobrança na MESMA transação (brizu_gravar_evento_de_falta; valor por brizu_valor_da_falta). Cancelar e concluir têm funções próprias.';

-- A tela do profissional não oferece "Marcar falta" onde o banco recusaria (FALTA_DESFEITA): este sinal diz,
-- entre os atendimentos pedidos (até 200), quais têm uma falta que a gerência já desfez. Só devolve o que o
-- chamador pode ver: o operador da loja ou o profissional DO atendimento; o resto some, como se não existisse.
CREATE OR REPLACE FUNCTION public.brizu_atendimentos_com_falta_desfeita(_appointment_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT a.id
    FROM public.appointments a
   WHERE a.id = ANY ((_appointment_ids)[1:200])
     AND auth.uid() IS NOT NULL
     AND (public.brizu_operador_da_agenda(a.shop_id, auth.uid())
          OR public.brizu_profissional_do_atendimento(a.id, auth.uid()))
     AND EXISTS (SELECT 1 FROM public.barber_no_show_events e
                  WHERE e.appointment_id = a.id AND e.desfeita_em IS NOT NULL);
$$;

COMMENT ON FUNCTION public.brizu_atendimentos_com_falta_desfeita(uuid[]) IS
  'Quais dos atendimentos pedidos (até 200) têm falta já desfeita pela gerência; só os que o chamador vê (operador da loja ou o profissional do atendimento). A tela do profissional usa para não oferecer Marcar falta onde o banco recusa.';

REVOKE ALL ON FUNCTION public.brizu_atendimentos_com_falta_desfeita(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_atendimentos_com_falta_desfeita(uuid[]) TO authenticated;

COMMIT;
