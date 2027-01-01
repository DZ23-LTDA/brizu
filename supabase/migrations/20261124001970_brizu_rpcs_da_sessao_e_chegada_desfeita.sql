-- RPCs chamadas pela sessão do usuário que não tinham EXECUTE para `authenticated`
-- ("permission denied" para todo mundo) e o status ao desfazer a chegada (pedido
-- do orquestrador, 2026-12-03; levantamento no lote 20261124001940).
--
-- Regra do orquestrador: grant só quando a própria função confere quem chama;
-- senão, a conferência é apertada aqui antes do grant. Nada para `anon`.
--   check_slot_conflict: só leitura; já confere membro da loja e que o
--     profissional é da loja -> grant.
--   hold_slot / release_hold (página pública de agendamento, usuário logado): já
--     exigem auth.uid(), profissional ativo da loja, loja aberta a agendamento ou
--     membro, teto de 3 travas por usuário; release só solta a trava do próprio
--     usuário -> grant.
--   consume_package_session (baixa manual de sessão em "Pacotes vendidos"): antes
--     aceitava qualquer membro (inclusive o profissional) e não conferia o modo
--     leitura. Agora: operadores da agenda (dona, owner/admin/manager, recepção) e
--     loja que pode escrever; autoriza, trava o pacote e autoriza de novo. O
--     servidor (service_role, como a reserva da Sofia) segue igual -> grant.
--   seed_default_business_hours (importação da loja): antes qualquer membro e sem
--     modo leitura. Agora: dona ou gerência e loja que pode escrever; o servidor
--     segue igual -> grant.
--   brizu_desfazer_chegada (20261124001950): desfazer a chegada devolve o status
--     de ANTES dela (decisão do orquestrador): o check-in confirma um pendente, e
--     desfazer o volta a pendente; o que já estava confirmado continua confirmado.
--     O status de antes vem do evento 'checkin' do histórico (gravado pelo gatilho
--     na mesma transação do check-in).

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- 1) baixa manual de sessão de pacote: operadores da agenda e loja que escreve
CREATE OR REPLACE FUNCTION public.consume_package_session(_client_package_id uuid)
RETURNS TABLE(ok boolean, sessions_left integer, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _row public.client_packages%ROWTYPE;
  _shop uuid;
  _uid uuid := auth.uid();
  -- servidor: o JWT de service_role, ou rotina do próprio banco (conexão direta
  -- como postgres/supabase_admin SEM papel da API: migração, cron, testes). Uma
  -- requisição com JWT de usuário (anon/authenticated) nunca passa como servidor,
  -- mesmo que a API conecte como postgres (auditoria, rodada 2)
  -- (rodada 3: sinal positivo, nunca falha aberta: sem JWT NENHUM, não claims
  -- vazias nem sem papel)
  _servidor boolean := coalesce(auth.role(), '') = 'service_role'
                       OR (session_user IN ('supabase_admin', 'postgres')
                           AND nullif(current_setting('request.jwt.claims', true), '') IS NULL
                           AND nullif(current_setting('request.jwt.claim.role', true), '') IS NULL);
BEGIN
  IF NOT _servidor THEN
    IF _uid IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    SELECT cp.shop_id INTO _shop FROM public.client_packages cp WHERE cp.id = _client_package_id;
    IF _shop IS NULL THEN
      RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN;
    END IF;
    IF public.brizu_operador_da_agenda(_shop, _uid) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    IF public.dz23_can_write(_shop) IS NOT TRUE THEN
      RETURN QUERY SELECT false, 0, 'read_only'::text; RETURN;
    END IF;
  END IF;

  SELECT * INTO _row FROM public.client_packages WHERE id = _client_package_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN; END IF;
  -- de novo com o pacote travado, TUDO o que pode ter mudado enquanto esperava a
  -- trava (auditoria, rodada 1): papel trocado ou membro removido, e a loja que
  -- entrou em modo leitura
  IF NOT _servidor THEN
    IF _row.shop_id IS DISTINCT FROM _shop OR public.brizu_operador_da_agenda(_shop, _uid) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    IF public.dz23_can_write(_shop) IS NOT TRUE THEN
      RETURN QUERY SELECT false, 0, 'read_only'::text; RETURN;
    END IF;
  END IF;
  IF _row.status <> 'active' THEN RETURN QUERY SELECT false, 0, 'not_active'::text; RETURN; END IF;
  -- vencimento pelo relógio de AGORA, lido depois da trava: now() fica parado no
  -- início da transação, e quem esperou a trava gastaria sessão de pacote já
  -- vencido (auditoria, rodada 1)
  IF _row.expires_at IS NOT NULL AND _row.expires_at < clock_timestamp() THEN
    UPDATE public.client_packages SET status = 'expired' WHERE id = _client_package_id;
    RETURN QUERY SELECT false, 0, 'expired'::text; RETURN;
  END IF;
  IF _row.sessions_used >= _row.total_sessions THEN
    UPDATE public.client_packages SET status = 'depleted' WHERE id = _client_package_id AND status = 'active';
    RETURN QUERY SELECT false, 0, 'depleted'::text; RETURN;
  END IF;
  UPDATE public.client_packages
     SET sessions_used = sessions_used + 1,
         status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
   WHERE id = _client_package_id;
  RETURN QUERY SELECT true, (_row.total_sessions - _row.sessions_used - 1), NULL::text;
END;
$$;

COMMENT ON FUNCTION public.consume_package_session(uuid) IS
  'Baixa de 1 sessão do pacote do cliente. Pela sessão: operadores da agenda (dona, owner/admin/manager, recepção) e loja que pode escrever (read_only); autoriza, trava o pacote e autoriza de novo. Pelo servidor (service_role), como a reserva da Sofia.';

REVOKE ALL ON FUNCTION public.consume_package_session(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_package_session(uuid) TO authenticated, service_role;

-- 2) horário padrão da loja: dona ou gerência e loja que escreve
CREATE OR REPLACE FUNCTION public.seed_default_business_hours(_shop_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- servidor como em consume_package_session: JWT de service_role, ou rotina do
  -- banco sem papel da API (nunca uma requisição com JWT de usuário)
  IF NOT (
       coalesce(auth.role(), '') = 'service_role'
    OR (session_user IN ('supabase_admin', 'postgres')
        AND nullif(current_setting('request.jwt.claims', true), '') IS NULL
        AND nullif(current_setting('request.jwt.claim.role', true), '') IS NULL)
    OR (auth.uid() IS NOT NULL
        AND public.brizu_gerencia_da_loja(_shop_id, auth.uid()) IS TRUE
        AND public.dz23_can_write(_shop_id) IS TRUE)
  ) THEN
    RAISE EXCEPTION 'forbidden: caller cannot set the hours of shop %', _shop_id USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES
    (_shop_id, 0, '09:00', '13:00', true),
    (_shop_id, 1, '09:00', '19:00', false),
    (_shop_id, 2, '09:00', '19:00', false),
    (_shop_id, 3, '09:00', '19:00', false),
    (_shop_id, 4, '09:00', '19:00', false),
    (_shop_id, 5, '09:00', '19:00', false),
    (_shop_id, 6, '09:00', '18:00', false)
  ON CONFLICT DO NOTHING;
END;
$$;

COMMENT ON FUNCTION public.seed_default_business_hours(uuid) IS
  'Horário padrão da loja (só os dias que faltam). Pela sessão: dona ou gerência e loja que pode escrever. Pelo servidor (service_role).';

REVOKE ALL ON FUNCTION public.seed_default_business_hours(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seed_default_business_hours(uuid) TO authenticated, service_role;

-- 3) as que já conferem quem chama: só o grant (nada para anon)
REVOKE ALL ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.hold_slot(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hold_slot(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.release_hold(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_hold(uuid) TO authenticated, service_role;

-- 4) desfazer chegada devolve o status de antes da chegada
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
  _antes public.appointment_status;
  _quando timestamptz;
  _volta public.appointment_status;
  _aviso_antes text;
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

  -- trava e autoriza de novo por inteiro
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
  -- encerrado primeiro: um atendimento fechado nunca responde "já desfeita"
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO', 'status', _apt.status::text);
  END IF;
  IF _apt.checked_in_at IS NULL THEN
    -- repetir é idempotente
    RETURN jsonb_build_object('ok', true, 'ja_desfeita', true, 'status', _apt.status::text);
  END IF;

  -- o status de antes da chegada: o do último evento 'checkin' do histórico. Só
  -- volta a pendente quando a chegada confirmou um pendente (e ele segue
  -- confirmado); sem o evento (chegada antiga), o status fica como está
  SELECT h.de, h.criado_em INTO _antes, _quando
    FROM public.appointment_status_history h
   WHERE h.appointment_id = _appointment_id AND h.evento = 'checkin'
   ORDER BY h.criado_em DESC
   LIMIT 1;
  -- só quando nada mudou o status DEPOIS da chegada (auditoria, rodada 2): uma
  -- confirmação posterior da loja ou do cliente fica
  _volta := CASE WHEN _antes = 'pending' AND _apt.status = 'confirmed'
                      AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history h2
                                       WHERE h2.appointment_id = _appointment_id
                                         AND h2.evento = 'status' AND h2.criado_em > _quando)
                 THEN 'pending'::public.appointment_status ELSE _apt.status END;

  IF _volta IS DISTINCT FROM _apt.status THEN
    -- volta de status sem avisar o cliente (não é uma decisão nova da loja) e com
    -- a origem 'equipe' no histórico do status
    _aviso_antes := coalesce(current_setting('brizu.avisar_cliente', true), '');
    PERFORM set_config('brizu.avisar_cliente', 'off', true);
    PERFORM set_config('brizu.origem_status', 'equipe', true);
    PERFORM set_config('brizu.origem_status_tx', txid_current()::text, true);
    UPDATE public.appointments SET checked_in_at = NULL, status = _volta WHERE id = _appointment_id;
    PERFORM set_config('brizu.origem_status', '', true);
    PERFORM set_config('brizu.origem_status_tx', '', true);
    PERFORM set_config('brizu.avisar_cliente', _aviso_antes, true);
  ELSE
    UPDATE public.appointments SET checked_in_at = NULL WHERE id = _appointment_id;
  END IF;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'desfazer_chegada', _apt.status, _volta, _uid, 'equipe',
     _motivo_limpo, jsonb_build_object('chegada_desfeita', _apt.checked_in_at));

  RETURN jsonb_build_object('ok', true, 'ja_desfeita', false, 'status', _volta::text);
END;
$$;

COMMENT ON FUNCTION public.brizu_desfazer_chegada(uuid, text) IS
  'Desfaz a chegada (check-in) registrada por engano: só a dona ou a gerência, com motivo (3 a 500); só atendimento em aberto; devolve o status de antes da chegada (o pendente que a chegada confirmou volta a pendente); o atendimento volta a poder virar falta; histórico com quem e por quê.';

REVOKE ALL ON FUNCTION public.brizu_desfazer_chegada(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_chegada(uuid, text) TO authenticated;

COMMIT;
