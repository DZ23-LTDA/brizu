-- F26, etapa 2 (migração 20261124002300): UMA chave de trava consultiva por
-- profissional em todos os caminhos que criam, remarcam ou reservam horário.
-- Só leitura (transação desfeita no fim).
\set ON_ERROR_STOP 1
BEGIN;

DO $$
DECLARE
  v_antigas text;
  v_prof uuid := gen_random_uuid();
  v_h bigint := hashtextextended('booking-professional:' || v_prof::text, 0);
  v_pega int;
BEGIN
  -- 1. nenhuma função de public ou private trava um profissional com a chave
  -- antiga (prof::text, sem o prefixo), fora a exceção declarada abaixo
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY 1)
    INTO v_antigas
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private')
     AND p.proname <> 'reschedule_appointment_authorized'
     AND p.prosrc ~* 'pg_advisory_xact_lock\(\s*hashtextextended\(\s*[a-z_.]*prof[a-z_]*::text';
  IF v_antigas IS NOT NULL THEN
    RAISE EXCEPTION 'trava de profissional com a chave antiga em: %', v_antigas;
  END IF;

  -- 1b. EXCEÇÃO DECLARADA: a remarcação pelo cliente
  -- (reschedule_appointment_authorized) AINDA usa a chave antiga; a migração
  -- 20261124002260 (sessão C11) a recria com a chave 'booking-professional:'.
  -- Este caso AFIRMA o estado atual e falha de propósito quando a 2260 entrar:
  -- aí sai daqui, a função entra na lista da chave escrita direto (item 2) e a
  -- corrida "cliente remarca x painel" entra em agenda-caminhos-concorrencia.sh.
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace
                    AND p.proname = 'reschedule_appointment_authorized'
                    AND p.prosrc ~ 'pg_advisory_xact_lock\(\s*hashtextextended\(\s*_apt\.professional_id::text') THEN
    RAISE EXCEPTION 'reschedule_appointment_authorized mudou de trava (a 2260 entrou?): tire a exceção 1b, ponha a função no item 2 e acrescente a corrida cliente-remarca x painel';
  END IF;

  -- 2. as RPCs da agenda usam a trava única (ou a mesma chave escrita direto)
  SELECT string_agg(f, ', ' ORDER BY f) INTO v_antigas
    FROM unnest(ARRAY[
      'book_appointment_admin', 'book_appointment_safe', 'book_appointment_customer',
      'brizu_mover_atendimento', 'reschedule_appointment', 'reschedule_appointment_safe', 'hold_slot', 'hold_slot_guest', 'brizu_aplicar_bloqueio_google'
    ]) f
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p
                      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f
                        AND p.prosrc LIKE '%private.trava_profissional(%');
  IF v_antigas IS NOT NULL THEN
    RAISE EXCEPTION 'RPC da agenda sem a trava única: %', v_antigas;
  END IF;
  SELECT string_agg(f, ', ' ORDER BY f) INTO v_antigas
    FROM unnest(ARRAY['book_appointment_guest', 'brizu_definir_feriados_fechados']) f
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p
                      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f
                        AND p.prosrc LIKE '%hashtextextended(''booking-professional:'' || %');
  IF v_antigas IS NOT NULL THEN
    RAISE EXCEPTION 'função sem a chave canônica escrita direto: %', v_antigas;
  END IF;

  -- 3. a trava única pega EXATAMENTE a trava da chave escrita direto
  PERFORM private.trava_profissional(v_prof);
  SELECT count(*) INTO v_pega
    FROM pg_locks l
   WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
     AND l.classid::bigint = ((v_h >> 32) & 4294967295)
     AND l.objid::bigint = (v_h & 4294967295);
  IF v_pega <> 1 THEN
    RAISE EXCEPTION 'private.trava_profissional não pegou a trava da chave canônica (%)', v_pega;
  END IF;

  -- 4. só o dono executa a trava única
  IF has_function_privilege('anon', 'private.trava_profissional(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.trava_profissional(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.trava_profissional(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'private.trava_profissional executável por papel de API';
  END IF;

  RAISE NOTICE 'trava única do profissional OK';
END $$;

ROLLBACK;
