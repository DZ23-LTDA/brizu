-- Rollback da 20261124002980 (A6): volta a brizu_mudar_status_atendimento ao corpo da 20261124001920, em que
-- o profissional só confirma o PRÓPRIO atendimento e a falta é só dos operadores. O que NÃO volta: faltas já
-- marcadas por profissionais (e os eventos de cobrança delas) ficam; quem as desfaz é a dona/gerência.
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

DROP FUNCTION IF EXISTS public.brizu_atendimentos_com_falta_desfeita(uuid[]);

COMMIT;
