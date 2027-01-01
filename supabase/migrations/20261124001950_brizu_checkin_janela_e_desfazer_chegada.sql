-- Check-in: janela de horário no QR e "desfazer chegada" (pedido do orquestrador,
-- 2026-12-03; parte (b) do lote da Agenda, depois da 20261124001940).
--
--   brizu_checkin_por_token(_token): o cliente só registra a chegada pelo QR de
--     30 min antes do início até o fim previsto do atendimento (FORA_DO_HORARIO).
--     Antes, de longe (de casa, na véspera), o QR marcava a chegada e isso
--     impedia a loja de marcar a falta. O ESTADO vem antes da janela: chegada já
--     registrada (ja_feito), falta (EM_FALTA) e encerrado (ENCERRADO) respondem
--     igual em qualquer horário; a janela só barra o check-in NOVO. Tudo com a
--     linha travada (um "mover" no meio é visto).
--   brizu_desfazer_chegada(_appointment_id, _motivo): chegada registrada por
--     engano sai só pela dona ou pela gerência (owner/admin/manager), com motivo
--     (3 a 500), como o desfazer falta; só atendimento em aberto; autoriza,
--     trava, autoriza de novo; loja em modo leitura recusa; o atendimento volta a
--     poder virar falta; histórico 'desfazer_chegada' com quem, quando e por quê.
--     O token do QR NÃO muda: o cliente que de fato chegar pode registrar de novo,
--     dentro da janela.
-- SEM_SESSAO ganha mensagem própria nas telas (só TS).

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- 1) histórico: o evento novo (mantém os da 20261124001940)
ALTER TABLE public.appointment_status_history
  DROP CONSTRAINT IF EXISTS appointment_status_history_evento_check;
ALTER TABLE public.appointment_status_history
  ADD CONSTRAINT appointment_status_history_evento_check
  CHECK (evento IN ('status', 'checkin', 'horario', 'recorrencia', 'pacote', 'pacote_estorno',
                    'desfazer_chegada'));

-- 2) desfazer chegada (só dona ou gerência, com motivo, como o desfazer falta)
CREATE OR REPLACE FUNCTION public.brizu_desfazer_chegada(_appointment_id uuid, _motivo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _motivo_limpo text := btrim(coalesce(_motivo, ''));
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR public.brizu_gerencia_da_loja(_shop, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF length(_motivo_limpo) < 3 OR length(_motivo_limpo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- trava e autoriza de novo por inteiro (movido de loja, membro removido ou
  -- papel trocado enquanto esperava a trava)
  SELECT a.id, a.shop_id, a.status, a.checked_in_at
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR public.brizu_gerencia_da_loja(_shop, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- encerrado primeiro (auditoria, rodada 1): um atendimento fechado nunca
  -- responde "já desfeita", tenha ou não chegada
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    -- concluído, cancelado ou falta: a chegada é parte do que aconteceu
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO', 'status', _apt.status::text);
  END IF;
  IF _apt.checked_in_at IS NULL THEN
    -- repetir é idempotente
    RETURN jsonb_build_object('ok', true, 'ja_desfeita', true);
  END IF;

  UPDATE public.appointments SET checked_in_at = NULL WHERE id = _appointment_id;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'desfazer_chegada', _apt.status, _apt.status, _uid, 'equipe',
     _motivo_limpo, jsonb_build_object('chegada_desfeita', _apt.checked_in_at));

  RETURN jsonb_build_object('ok', true, 'ja_desfeita', false);
END;
$$;

COMMENT ON FUNCTION public.brizu_desfazer_chegada(uuid, text) IS
  'Desfaz a chegada (check-in) registrada por engano: só a dona ou a gerência, com motivo (3 a 500); só atendimento em aberto; o atendimento volta a poder virar falta; histórico com quem e por quê.';

REVOKE ALL ON FUNCTION public.brizu_desfazer_chegada(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_chegada(uuid, text) TO authenticated;

-- 3) check-in pelo QR: o estado primeiro, a janela só para a chegada nova
CREATE OR REPLACE FUNCTION public.brizu_checkin_por_token(_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _id uuid;
  _apt record;
  _agora timestamptz;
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
  -- com a linha travada (um "mover" no meio é visto)
  SELECT a.status, a.checked_in_at, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments a WHERE a.id = _id FOR UPDATE;
  -- o relógio de AGORA, lido depois da trava: now() fica parado no início da
  -- transação, e quem esperou a trava decidiria com um horário velho (auditoria,
  -- rodada 1)
  _agora := clock_timestamp();
  -- janela só para a chegada NOVA em atendimento aberto: já registrada, falta e
  -- encerrado seguem as respostas de sempre (brizu_fazer_checkin) em qualquer
  -- horário. De 30 min antes do início até o fim previsto; fora dela o cliente
  -- não registra a chegada (de longe, impediria a loja de marcar a falta)
  IF _apt.status IN ('pending', 'confirmed') AND _apt.checked_in_at IS NULL
     AND (_agora < _apt.starts_at - interval '30 minutes' OR _agora > _apt.ends_at) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORA_DO_HORARIO', 'appointment_id', _id);
  END IF;
  -- o servidor responde e avisa a loja (n8n) com o que vem DAQUI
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
  'Check-in do cliente pelo QR (o token é a credencial; o servidor limita tentativas). Chegada nova só de 30 min antes do início até o fim previsto (FORA_DO_HORARIO); já registrada (ja_feito), em falta (EM_FALTA) e encerrado (ENCERRADO) em qualquer horário; idempotente. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_checkin_por_token(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_checkin_por_token(text) TO service_role;

COMMIT;
