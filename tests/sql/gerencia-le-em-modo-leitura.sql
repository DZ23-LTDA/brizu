-- A gerência lê cinco cadastros com a loja em modo de leitura (20261124002690).
--
-- O defeito: appointment_reminders, equipment, service_categories,
-- service_packages e shop_news só tinham a política FOR ALL com
-- dz23_can_write no USING; com a loja em modo de leitura a dona e a gerência
-- viam as cinco listas vazias. Os testes como postgres não pegam: dz23_can_write
-- libera qualquer session_user postgres.
--
-- Aqui a leitura é a da API de verdade: session_user = authenticator (SET
-- SESSION AUTHORIZATION), papel authenticated e o JWT de cada pessoa. Prova:
--   * loja B sem plano (RESTRICTED): a dona e a gerente leem uma linha de cada
--     tabela (antes da 2690: zero), inclusive a promoção inativa;
--   * a recepção da loja B lê só os lembretes (20261124002710: a recepção lê
--     os lembretes e só a gestão edita) e continua sem ler os outros quatro;
--   * a dona da loja A (outra loja) não lê nada da loja B;
--   * no modo de leitura a escrita continua barrada: a dona da loja B não cria
--     equipamento nem muda o nome do que existe;
--   * na loja A (teste grátis, TRIAL) a dona continua criando e renomeando
--     equipamento.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- quantas linhas da loja a pessoa vê em cada tabela, como a API lê
CREATE FUNCTION pg_temp.conta_como(_uid uuid, _loja uuid)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  SELECT concat_ws(',',
    (SELECT count(*) FROM public.appointment_reminders WHERE shop_id = _loja),
    (SELECT count(*) FROM public.equipment WHERE shop_id = _loja),
    (SELECT count(*) FROM public.service_categories WHERE shop_id = _loja),
    (SELECT count(*) FROM public.service_packages WHERE shop_id = _loja),
    (SELECT count(*) FROM public.shop_news WHERE shop_id = _loja))
    INTO v;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

-- tenta criar um equipamento e renomear os da loja; devolve o que aconteceu
CREATE FUNCTION pg_temp.escreve_como(_uid uuid, _loja uuid)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_criou text;
  v_mudou int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO public.equipment (shop_id, name) VALUES (_loja, 'Prova 2690 novo');
    v_criou := 'criou';
  EXCEPTION WHEN insufficient_privilege THEN
    v_criou := 'barrado';
  END;
  UPDATE public.equipment SET name = 'Prova 2690 renomeado'
   WHERE shop_id = _loja AND name <> 'Prova 2690 novo';
  GET DIAGNOSTICS v_mudou = ROW_COUNT;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v_criou || ',' || v_mudou;
END $f$;

DO $$
DECLARE
  v_dona_a constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_gerente_b constant uuid := gen_random_uuid();
  v_recepcao_b constant uuid := gen_random_uuid();
  v_loja_a uuid; v_loja_b uuid;
  v_res text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona_a, 'prova-2690-dona-a-' || v_dona_a || '@teste.invalid'),
    (v_dona_b, 'prova-2690-dona-b-' || v_dona_b || '@teste.invalid'),
    (v_gerente_b, 'prova-2690-gerente-b-' || v_gerente_b || '@teste.invalid'),
    (v_recepcao_b, 'prova-2690-recepcao-b-' || v_recepcao_b || '@teste.invalid');
  -- A: teste grátis vigente (TRIAL); B: teste vencido, sem plano (RESTRICTED)
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova 2690 A', 'prova-2690-a-' || replace(v_dona_a::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova 2690 B', 'prova-2690-b-' || replace(v_dona_b::text, '-', ''),
          'active', now() - interval '1 day', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja_b, v_gerente_b, 'manager'),
    (v_loja_b, v_recepcao_b, 'reception');
  INSERT INTO public.appointment_reminders (shop_id, name, template)
  VALUES (v_loja_b, 'Lembrete 2690', 'Oi, {nome}');
  INSERT INTO public.equipment (shop_id, name) VALUES (v_loja_b, 'Cadeira 2690'), (v_loja_a, 'Cadeira A 2690');
  INSERT INTO public.service_categories (shop_id, name) VALUES (v_loja_b, 'Cortes 2690');
  INSERT INTO public.service_packages (shop_id, name) VALUES (v_loja_b, 'Pacote 2690');
  -- inativa: a leitura pública não a mostra; a gerência tem de ver
  INSERT INTO public.shop_news (shop_id, title, active) VALUES (v_loja_b, 'Promoção 2690', false);
  SET LOCAL session_replication_role = origin;

  -- o arranjo é o que o teste diz: A em teste grátis, B sem plano
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja_a)) <> 'TRIAL'
     OR (SELECT access FROM private.brizu_plano_acesso(v_loja_b)) <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'arranjo errado: A devia estar em TRIAL e B em RESTRICTED';
  END IF;

  -- modo de leitura: a dona e a gerente leem as cinco (antes da 2690: 0,0,0,0,0)
  v_res := pg_temp.conta_como(v_dona_b, v_loja_b);
  IF v_res <> '1,1,1,1,1' THEN
    RAISE EXCEPTION 'loja em modo de leitura: a dona devia ler 1,1,1,1,1, leu %', v_res;
  END IF;
  v_res := pg_temp.conta_como(v_gerente_b, v_loja_b);
  IF v_res <> '1,1,1,1,1' THEN
    RAISE EXCEPTION 'loja em modo de leitura: a gerente devia ler 1,1,1,1,1, leu %', v_res;
  END IF;

  -- a recepção lê os lembretes (20261124002710) e não lê os outros quatro
  v_res := pg_temp.conta_como(v_recepcao_b, v_loja_b);
  IF v_res <> '1,0,0,0,0' THEN
    RAISE EXCEPTION 'a recepção devia ler só os lembretes (1,0,0,0,0), leu %', v_res;
  END IF;

  -- a dona de outra loja não lê nada da loja B
  v_res := pg_temp.conta_como(v_dona_a, v_loja_b);
  IF v_res <> '0,0,0,0,0' THEN
    RAISE EXCEPTION 'a dona de outra loja não podia ler a loja B, leu %', v_res;
  END IF;

  -- modo de leitura: a escrita continua barrada (não cria, não renomeia)
  v_res := pg_temp.escreve_como(v_dona_b, v_loja_b);
  IF v_res <> 'barrado,0' THEN
    RAISE EXCEPTION 'loja em modo de leitura: a escrita devia ficar barrada (barrado,0), veio %', v_res;
  END IF;
  IF (SELECT count(*) FROM public.equipment WHERE shop_id = v_loja_b) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.equipment WHERE shop_id = v_loja_b AND name = 'Cadeira 2690') THEN
    RAISE EXCEPTION 'loja em modo de leitura: o equipamento não podia mudar';
  END IF;

  -- loja ativa: a dona continua criando e renomeando (a política de escrita de antes vale)
  v_res := pg_temp.escreve_como(v_dona_a, v_loja_a);
  IF v_res <> 'criou,1' THEN
    RAISE EXCEPTION 'loja ativa: a dona devia criar um equipamento e renomear o outro (criou,1), veio %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.equipment WHERE shop_id = v_loja_a AND name = 'Prova 2690 renomeado') THEN
    RAISE EXCEPTION 'loja ativa: o equipamento devia ter sido renomeado';
  END IF;

  RAISE NOTICE 'gerencia-le-em-modo-leitura: OK';
END $$;

ROLLBACK;
