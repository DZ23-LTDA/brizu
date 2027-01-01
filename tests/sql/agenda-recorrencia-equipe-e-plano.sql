-- Recorrência pela Agenda (brizu_criar_recorrencia, migração 20261124001940): a
-- função do banco é a barreira, não o servidor. Com o papel e o JWT de cada
-- pessoa (como o navegador chama):
--   * a dona da loja com agenda no plano cria a série;
--   * a dona de OUTRA loja e um usuário sem vínculo recebem NAO_ENCONTRADO;
--   * a dona de uma loja SEM agenda no plano (Vitrine) recebe PLANO_SEM_AGENDA;
--   * nos recusados nada é criado e o atendimento pai não fica marcado;
--   * authenticated continua sem UPDATE direto em appointments.
-- Substitui as conferências por texto de booking-caller-security e
-- vitrine-sem-agendamento, que liam o código do servidor (a regra saiu dele).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();     -- loja A, em teste (com agenda)
  v_dona_b constant uuid := gen_random_uuid();   -- loja B, outra loja
  v_dona_c constant uuid := gen_random_uuid();   -- loja C, sem agenda no plano
  v_fora constant uuid := gen_random_uuid();     -- sem vínculo nenhum
  v_loja uuid; v_loja_b uuid; v_loja_c uuid;
  v_prof uuid; v_prof_c uuid; v_serv uuid; v_serv_c uuid; v_cli uuid; v_cli_c uuid;
  v_pai uuid; v_pai2 uuid; v_pai_c uuid;
  v_ini constant timestamptz := date_trunc('hour', now()) + interval '5 days 10 hours';
  v_r jsonb;
  v_n integer;
BEGIN
  -- montagem sem os gatilhos (a loja sem agenda não aceitaria o atendimento)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-recorrencia-a-' || v_dona || '@teste.invalid'),
    (v_dona_b, 'prova-recorrencia-b-' || v_dona_b || '@teste.invalid'),
    (v_dona_c, 'prova-recorrencia-c-' || v_dona_c || '@teste.invalid'),
    (v_fora, 'prova-recorrencia-fora-' || v_fora || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova recorrência A', 'prova-recorrencia-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova recorrência B', 'prova-recorrencia-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_c, 'Prova recorrência C', 'prova-recorrencia-c-' || replace(v_dona_c::text, '-', ''), NULL)
  RETURNING id INTO v_loja_c;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja_b, v_dona_b, 'owner'), (v_loja_c, v_dona_c, 'owner')
  ON CONFLICT DO NOTHING;
  -- expediente o dia inteiro (fecha à meia-noite seguinte): as repetições caem
  -- dentro dele (o aviso do expediente para a equipe, 20261124002370, não é o
  -- assunto deste teste)
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT l, d, '00:00', '00:00', false FROM unnest(ARRAY[v_loja, v_loja_c]) l, generate_series(0, 6) d;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Ana', true) RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_c, 'Cris', true) RETURNING id INTO v_prof_c;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_c, 'Corte', 80, 60) RETURNING id INTO v_serv_c;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000101') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_c, 'Cliente C', '11900000103') RETURNING id INTO v_cli_c;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '1 hour', 'confirmed', 80) RETURNING id INTO v_pai;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_c, v_prof_c, v_serv_c, v_cli_c, v_ini, v_ini + interval '1 hour', 'confirmed', 80) RETURNING id INTO v_pai_c;
  -- 2º atendimento da loja A, um dia depois (caso 6)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini + interval '1 day', v_ini + interval '1 day 1 hour', 'confirmed', 80) RETURNING id INTO v_pai2;
  SET LOCAL session_replication_role = origin;

  -- A em teste (com agenda); C no plano Vitrine (grátis, sem teste e sem plano
  -- pago), o estado real sem agenda: todo plano pago e o teste incluem a agenda
  -- em plan_entitlements, e o grátis não
  IF public.brizu_recurso_liberado(v_loja, 'agenda') IS NOT TRUE
     OR public.brizu_recurso_liberado(v_loja_c, 'agenda') IS NOT FALSE
     OR (SELECT a.tier || '/' || a.in_trial::text FROM private.brizu_plano_acesso(v_loja_c) a)
        IS DISTINCT FROM 'free/false' THEN
    RAISE EXCEPTION 'montagem: a loja A precisa ter agenda e a C estar na Vitrine (grátis, sem teste)';
  END IF;

  -- 1) a dona de OUTRA loja: recusada, nada criado
  PERFORM pg_temp.como(v_dona_b);
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 2);
  RESET ROLE;
  IF v_r ->> 'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN
    RAISE EXCEPTION 'dona de outra loja deveria receber NAO_ENCONTRADO, veio %', v_r;
  END IF;

  -- 2) usuário sem vínculo: recusado
  PERFORM pg_temp.como(v_fora);
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 2);
  RESET ROLE;
  IF v_r ->> 'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN
    RAISE EXCEPTION 'usuário sem vínculo deveria receber NAO_ENCONTRADO, veio %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments WHERE recurrence_parent_id = v_pai;
  IF v_n <> 0 OR (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai) IS NOT NULL THEN
    RAISE EXCEPTION 'recusados não podem criar repetições nem marcar o pai (% filhos)', v_n;
  END IF;

  -- 3) loja sem agenda no plano: PLANO_SEM_AGENDA, nada criado
  PERFORM pg_temp.como(v_dona_c);
  v_r := public.brizu_criar_recorrencia(v_pai_c, 'WEEKLY', 2);
  RESET ROLE;
  IF v_r ->> 'code' IS DISTINCT FROM 'PLANO_SEM_AGENDA' THEN
    RAISE EXCEPTION 'loja sem agenda no plano deveria receber PLANO_SEM_AGENDA, veio %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments WHERE recurrence_parent_id = v_pai_c;
  IF v_n <> 0 OR (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai_c) IS NOT NULL THEN
    RAISE EXCEPTION 'loja sem agenda não pode ganhar repetições (% filhos)', v_n;
  END IF;

  -- 4) a dona da loja com agenda: cria a série (2 semanas)
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 2);
  RESET ROLE;
  IF (v_r ->> 'ok')::boolean IS NOT TRUE OR (v_r ->> 'created')::int IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'a dona deveria criar 2 repetições, veio %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments WHERE recurrence_parent_id = v_pai;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'esperadas 2 repetições ligadas ao pai, há %', v_n;
  END IF;
  IF (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai) IS DISTINCT FROM 'FREQ=WEEKLY;COUNT=2' THEN
    RAISE EXCEPTION 'o pai da série criada deveria ficar marcado FREQ=WEEKLY;COUNT=2';
  END IF;
  -- as repetições: +7 e +14 dias, mesma duração, profissional, serviço, cliente e preço
  SELECT count(*) INTO v_n FROM public.appointments f
   WHERE f.recurrence_parent_id = v_pai
     AND f.starts_at IN (v_ini + interval '7 days', v_ini + interval '14 days')
     AND f.ends_at = f.starts_at + interval '1 hour'
     AND f.professional_id = v_prof AND f.service_id = v_serv AND f.client_id = v_cli
     AND f.price = 80 AND f.recurrence_rule = 'FREQ=WEEKLY'
     AND f.status IN ('pending', 'confirmed');
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'as 2 repetições deveriam copiar profissional, serviço, cliente, preço e cair em +7 e +14 dias (% conferem)', v_n;
  END IF;

  -- 5) authenticated segue sem escrever direto em appointments, nem no atendimento
  -- da PRÓPRIA loja (sem privilégio ou, se um dia a proteção virar RLS, sem nenhuma
  -- linha alterada)
  PERFORM pg_temp.como(v_dona);
  BEGIN
    UPDATE public.appointments SET notes = 'escrita direta' WHERE id = v_pai;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RESET ROLE;
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'authenticated alterou appointments direto (% linhas)', v_n;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;

  -- 6) corrida com a assinatura: o plano perde a agenda DEPOIS da conferência da
  -- função, no meio das repetições. Um gatilho temporário (desfeito com a
  -- transação) tira a agenda do plano de teste antes do INSERT da 1ª repetição;
  -- o gatilho brizu_agenda_exige_plano confere o plano NA GRAVAÇÃO e recusa
  -- (plan_no_agenda): a série inteira volta, sem filho e sem marcar o pai.
  -- a sequência conta os disparos (nextval não volta com o desfazer interno da
  -- reserva): prova que a revogação aconteceu de fato
  CREATE SEQUENCE pg_temp.prova_disparos;   -- o gatilho de revogação rodou
  CREATE SEQUENCE pg_temp.prova_revogou;    -- e a agenda saiu mesmo do plano da loja
  CREATE SEQUENCE pg_temp.prova_passou;     -- o INSERT passou de todos os BEFORE
  GRANT USAGE ON SEQUENCE pg_temp.prova_disparos, pg_temp.prova_revogou, pg_temp.prova_passou TO PUBLIC;
  CREATE FUNCTION pg_temp.revoga_agenda() RETURNS trigger LANGUAGE plpgsql AS $t$
  DECLARE v_linhas integer;
  BEGIN
    PERFORM nextval('pg_temp.prova_disparos');
    UPDATE public.plan_entitlements SET included = false
     WHERE feature = 'agenda' AND tier = 'trial';
    GET DIAGNOSTICS v_linhas = ROW_COUNT;
    IF v_linhas > 0 AND private.brizu_recurso_liberado(NEW.shop_id, 'agenda') IS FALSE THEN
      PERFORM nextval('pg_temp.prova_revogou');
    END IF;
    RETURN NEW;
  END $t$;
  CREATE FUNCTION pg_temp.passou() RETURNS trigger LANGUAGE plpgsql AS $t$
  BEGIN
    PERFORM nextval('pg_temp.prova_passou');
    RETURN NEW;
  END $t$;
  -- "aaa_" dispara antes de brizu_agenda_exige_plano e "zzz_" depois de todos os
  -- BEFORE (ordem alfabética), em qualquer INSERT (só os desta prova acontecem)
  CREATE TRIGGER aaa_prova_revoga_agenda BEFORE INSERT ON public.appointments
    FOR EACH ROW EXECUTE FUNCTION pg_temp.revoga_agenda();
  CREATE TRIGGER zzz_prova_passou_do_plano BEFORE INSERT ON public.appointments
    FOR EACH ROW EXECUTE FUNCTION pg_temp.passou();
  -- (a reserva da equipe devolve a recusa como erro da repetição: a série pula as
  -- datas e devolve created = 0; se um dia a exceção subir, também serve)
  PERFORM pg_temp.como(v_dona);
  BEGIN
    v_r := public.brizu_criar_recorrencia(v_pai2, 'WEEKLY', 2);
  EXCEPTION WHEN raise_exception THEN
    v_r := jsonb_build_object('excecao', SQLERRM);
  END;
  RESET ROLE;
  DROP TRIGGER aaa_prova_revoga_agenda ON public.appointments;
  DROP TRIGGER zzz_prova_passou_do_plano ON public.appointments;
  -- aceita só um destes dois contratos, com a causa amarrada à barreira do plano:
  --   (a) retorno normal: ok, created = 0 e as 2 datas puladas com o motivo da
  --       reserva (desde a 2450 a reserva da equipe traduz a recusa do gatilho,
  --       plan_no_agenda, para shop_read_only: loja sem agenda no plano), a
  --       revogação EFETIVA nas 2 tentativas e nenhum INSERT passando dos BEFORE;
  --   (b) a exceção subindo: exatamente plan_no_agenda, na 1ª tentativa.
  IF v_r ? 'excecao' THEN
    IF v_r ->> 'excecao' IS DISTINCT FROM 'plan_no_agenda'
       OR (SELECT is_called FROM pg_temp.prova_revogou) IS NOT TRUE THEN
      RAISE EXCEPTION 'plano revogado no meio da série: exceção inesperada %', v_r;
    END IF;
  ELSIF (v_r ->> 'ok')::boolean IS NOT TRUE
     OR (v_r ->> 'created')::int IS DISTINCT FROM 0
     OR jsonb_array_length(coalesce(v_r -> 'skipped', '[]'::jsonb)) <> 2
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_r -> 'skipped') x
                 WHERE x ->> 'reason' IS DISTINCT FROM 'shop_read_only') THEN
    RAISE EXCEPTION 'plano revogado no meio da série: nenhuma repetição podia entrar, veio %', v_r;
  ELSIF (SELECT last_value FROM pg_temp.prova_disparos) < 2
     OR (SELECT is_called FROM pg_temp.prova_disparos) IS NOT TRUE
     OR (SELECT last_value FROM pg_temp.prova_revogou) < 2
     OR (SELECT is_called FROM pg_temp.prova_revogou) IS NOT TRUE THEN
    RAISE EXCEPTION 'a revogação de teste não tirou a agenda nas 2 repetições: a prova não exercitou a barreira';
  END IF;
  IF (SELECT is_called FROM pg_temp.prova_passou) THEN
    RAISE EXCEPTION 'plano revogado no meio da série: um INSERT passou da barreira do plano';
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments WHERE recurrence_parent_id = v_pai2;
  IF v_n <> 0 OR (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai2) IS NOT NULL THEN
    RAISE EXCEPTION 'plano revogado no meio da série: sobrou % repetição(ões) ou o pai ficou marcado', v_n;
  END IF;
  IF public.brizu_recurso_liberado(v_loja, 'agenda') IS NOT TRUE THEN
    RAISE EXCEPTION 'a revogação de teste deveria ter voltado junto com a série';
  END IF;

  RAISE NOTICE 'OK: recorrência só pela equipe e com agenda no plano (6 casos)';
END $$;

ROLLBACK;
