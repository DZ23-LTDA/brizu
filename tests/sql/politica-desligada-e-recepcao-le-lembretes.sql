-- Política de cancelamento nasce desligada e a recepção lê os lembretes
-- (20261124002710).
--
-- Pela API de verdade: session_user = authenticator (SET SESSION
-- AUTHORIZATION), papel authenticated e o JWT de cada pessoa. Os testes como
-- postgres não pegam: dz23_can_write e is_shop_* liberam session_user postgres.
-- Prova:
--   * a dona cria a política de cancelamento sem dizer enabled (como a tela de
--     Proteção de receita fazia ao ser aberta): ela nasce desligada;
--   * lembretes, loja A em teste grátis (TRIAL): dona, gerente e recepção leem;
--     profissional, cliente sem vínculo e dona de outra loja não leem;
--   * a recepção não cria, não muda e não apaga lembrete; a gerente muda;
--   * loja B sem plano (RESTRICTED): a recepção e a dona continuam lendo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
END $f$;

CREATE FUNCTION pg_temp.volta() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
END $f$;

-- quantos lembretes da loja a pessoa vê
CREATE FUNCTION pg_temp.le(_uid uuid, _loja uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  PERFORM pg_temp.como(_uid);
  SELECT count(*) INTO n FROM public.appointment_reminders WHERE shop_id = _loja;
  PERFORM pg_temp.volta();
  RETURN n;
END $f$;

-- tenta incluir um lembrete novo, mudar e apagar o 'Lembrete 2710' que já existe;
-- devolve 'incluir,mudou,apagou'. INSERT barrado pela RLS levanta 42501 (a API
-- devolve 403); UPDATE/DELETE filtrados pela RLS só afetam 0 linhas.
CREATE FUNCTION pg_temp.escreve(_uid uuid, _loja uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_incluiu text;
  v_mudou int;
  v_apagou int;
BEGIN
  PERFORM pg_temp.como(_uid);
  BEGIN
    INSERT INTO public.appointment_reminders (shop_id, name, template)
    VALUES (_loja, 'Prova 2710 novo', 'x');
    v_incluiu := 'incluiu';
  EXCEPTION WHEN insufficient_privilege THEN
    v_incluiu := 'barrado';
  END;
  UPDATE public.appointment_reminders SET template = 'mudado 2710'
   WHERE shop_id = _loja AND name = 'Lembrete 2710';
  GET DIAGNOSTICS v_mudou = ROW_COUNT;
  DELETE FROM public.appointment_reminders WHERE shop_id = _loja AND name = 'Lembrete 2710';
  GET DIAGNOSTICS v_apagou = ROW_COUNT;
  PERFORM pg_temp.volta();
  RETURN v_incluiu || ',' || v_mudou || ',' || v_apagou;
END $f$;

DO $$
DECLARE
  v_dona_a constant uuid := gen_random_uuid();
  v_gerente_a constant uuid := gen_random_uuid();
  v_recepcao_a constant uuid := gen_random_uuid();
  v_prof_a constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_recepcao_b constant uuid := gen_random_uuid();
  v_loja_a uuid; v_loja_b uuid;
  v_res text;
  v_ligada boolean;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-2710-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona_a, v_gerente_a, v_recepcao_a, v_prof_a, v_cliente, v_dona_b, v_recepcao_b]) AS u;
  -- A: teste grátis vigente (TRIAL); B: teste vencido, sem plano (RESTRICTED)
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova 2710 A', 'prova-2710-a-' || replace(v_dona_a::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova 2710 B', 'prova-2710-b-' || replace(v_dona_b::text, '-', ''),
          'active', now() - interval '1 day', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja_a, v_gerente_a, 'manager'),
    (v_loja_a, v_recepcao_a, 'reception'),
    (v_loja_a, v_prof_a, 'professional'),
    (v_loja_b, v_recepcao_b, 'reception');
  INSERT INTO public.appointment_reminders (shop_id, name, template) VALUES
    (v_loja_a, 'Lembrete 2710', 'Oi, {cliente}'),
    (v_loja_b, 'Lembrete 2710', 'Oi, {cliente}');
  SET LOCAL session_replication_role = origin;

  IF (SELECT access FROM private.brizu_plano_acesso(v_loja_a)) <> 'TRIAL'
     OR (SELECT access FROM private.brizu_plano_acesso(v_loja_b)) <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'arranjo errado: A devia estar em TRIAL e B em RESTRICTED';
  END IF;

  -- 1) a dona cria a política sem dizer enabled: nasce desligada
  PERFORM pg_temp.como(v_dona_a);
  INSERT INTO public.barber_cancellation_policies (shop_id) VALUES (v_loja_a);
  PERFORM pg_temp.volta();
  SELECT enabled INTO v_ligada FROM public.barber_cancellation_policies WHERE shop_id = v_loja_a;
  IF v_ligada IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a política criada sem enabled devia nascer desligada, veio %', v_ligada;
  END IF;

  -- 2) leitura dos lembretes por papel (loja A, ativa)
  v_res := concat_ws(',', pg_temp.le(v_dona_a, v_loja_a), pg_temp.le(v_gerente_a, v_loja_a),
                     pg_temp.le(v_recepcao_a, v_loja_a), pg_temp.le(v_prof_a, v_loja_a),
                     pg_temp.le(v_cliente, v_loja_a), pg_temp.le(v_dona_b, v_loja_a));
  IF v_res <> '1,1,1,0,0,0' THEN
    RAISE EXCEPTION 'leitura (dona,gerente,recepção,profissional,cliente,dona de outra loja) devia ser 1,1,1,0,0,0, veio %', v_res;
  END IF;

  -- 3) a recepção não edita; a gerente edita
  v_res := pg_temp.escreve(v_recepcao_a, v_loja_a);
  IF v_res <> 'barrado,0,0' THEN
    RAISE EXCEPTION 'a recepção não podia incluir, mudar nem apagar lembrete (barrado,0,0), veio %', v_res;
  END IF;
  IF (SELECT count(*) FROM public.appointment_reminders WHERE shop_id = v_loja_a) <> 1
     OR (SELECT template FROM public.appointment_reminders WHERE shop_id = v_loja_a AND name = 'Lembrete 2710')
        IS DISTINCT FROM 'Oi, {cliente}' THEN
    RAISE EXCEPTION 'a recepção não podia criar, mudar nem apagar lembrete: a loja devia ter só o original intacto';
  END IF;
  v_res := pg_temp.escreve(v_gerente_a, v_loja_a);
  IF v_res <> 'incluiu,1,1' THEN
    RAISE EXCEPTION 'a gerente devia incluir, mudar e apagar (incluiu,1,1), veio %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointment_reminders WHERE shop_id = v_loja_a AND name = 'Lembrete 2710')
     OR NOT EXISTS (SELECT 1 FROM public.appointment_reminders WHERE shop_id = v_loja_a AND name = 'Prova 2710 novo') THEN
    RAISE EXCEPTION 'a gerente devia ter apagado o original e criado o novo';
  END IF;

  -- 4) loja sem plano: a recepção e a dona continuam lendo; a dona não edita
  v_res := concat_ws(',', pg_temp.le(v_recepcao_b, v_loja_b), pg_temp.le(v_dona_b, v_loja_b));
  IF v_res <> '1,1' THEN
    RAISE EXCEPTION 'loja em modo de leitura: recepção e dona deviam ler 1,1, veio %', v_res;
  END IF;
  v_res := pg_temp.escreve(v_dona_b, v_loja_b);
  IF v_res <> 'barrado,0,0' THEN
    RAISE EXCEPTION 'loja em modo de leitura: a dona não podia editar lembrete (barrado,0,0), veio %', v_res;
  END IF;
  IF (SELECT count(*) FROM public.appointment_reminders WHERE shop_id = v_loja_b) <> 1
     OR (SELECT template FROM public.appointment_reminders WHERE shop_id = v_loja_b AND name = 'Lembrete 2710')
        IS DISTINCT FROM 'Oi, {cliente}' THEN
    RAISE EXCEPTION 'loja em modo de leitura: o lembrete devia continuar intacto';
  END IF;

  RAISE NOTICE 'politica-desligada-e-recepcao-le-lembretes: OK';
END $$;

ROLLBACK;
