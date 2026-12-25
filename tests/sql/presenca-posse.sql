-- "Vou comparecer" pela conta do cliente: a posse. O servidor lê o agendamento
-- com a sessão do usuário (RLS) e decide pelo predicado ÚNICO do banco,
-- public.eh_agendamento_do_usuario (20261124002330). Com o papel e o JWT de cada
-- pessoa (como o navegador chama):
--   * dono da ficha (auth_user_id) e quem agendou logado (agendado_por): o
--     predicado vale;
--   * equipe da loja (a dona) e outro cliente da mesma loja: o predicado NÃO vale
--     (a RLS da equipe também lê o agendamento: ela sozinha não prova posse);
--   * outro cliente não enxerga o agendamento do primeiro;
--   * anônimo não executa o predicado.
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
  v_dona constant uuid := gen_random_uuid();   -- equipe: dona da loja
  v_u1 constant uuid := gen_random_uuid();     -- dono da ficha
  v_u2 constant uuid := gen_random_uuid();     -- outro cliente da mesma loja
  v_u3 constant uuid := gen_random_uuid();     -- agendou logado numa ficha que não é dele
  v_loja uuid; v_prof uuid; v_serv uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_a1 uuid; v_a3 uuid;
  v_ini constant timestamptz := now() + interval '3 days';
  v_n integer;
  v_ok boolean;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-presenca-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-presenca-u1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'prova-presenca-u2-' || v_u2 || '@teste.invalid'),
    (v_u3, 'prova-presenca-u3-' || v_u3 || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug)
  VALUES (v_dona, 'Prova presença', 'prova-presenca-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Serviço', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 1', '11900000011', v_u1)
  RETURNING id INTO v_c1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 2', '11900000012', v_u2)
  RETURNING id INTO v_c2;
  -- ficha sem conta, de um terceiro: o agendamento foi feito pela conta u3 (agendado_por)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente 3', '11900000013')
  RETURNING id INTO v_c3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_a1;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_c3, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80, v_u3)
  RETURNING id INTO v_a3;
  SET LOCAL session_replication_role = origin;

  -- anônimo não executa o predicado; o usuário logado, sim
  IF has_function_privilege('anon', 'public.eh_agendamento_do_usuario(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.eh_agendamento_do_usuario(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões de eh_agendamento_do_usuario erradas';
  END IF;

  -- dono da ficha: enxerga o agendamento (RLS) e é dele
  PERFORM pg_temp.como(v_u1);
  SELECT count(*) INTO v_n FROM public.appointments WHERE id = v_a1;
  IF v_n <> 1 THEN RAISE EXCEPTION 'o dono da ficha deveria enxergar o próprio agendamento'; END IF;
  IF NOT public.eh_agendamento_do_usuario(v_c1, NULL) THEN
    RAISE EXCEPTION 'o dono da ficha deveria passar no predicado de posse';
  END IF;
  RESET ROLE;

  -- quem agendou logado (agendado_por) passa, mesmo sem ser dono da ficha
  PERFORM pg_temp.como(v_u3);
  SELECT count(*) INTO v_n FROM public.appointments WHERE id = v_a3;
  IF v_n <> 1 THEN RAISE EXCEPTION 'quem agendou deveria enxergar o agendamento'; END IF;
  IF NOT public.eh_agendamento_do_usuario(v_c3, v_u3) THEN
    RAISE EXCEPTION 'quem agendou logado deveria passar no predicado de posse';
  END IF;
  RESET ROLE;

  -- outro cliente da mesma loja: não enxerga e não passa
  PERFORM pg_temp.como(v_u2);
  SELECT count(*) INTO v_n FROM public.appointments WHERE id = v_a1;
  IF v_n <> 0 THEN RAISE EXCEPTION 'outro cliente não deveria enxergar o agendamento alheio'; END IF;
  IF public.eh_agendamento_do_usuario(v_c1, NULL) OR public.eh_agendamento_do_usuario(v_c3, v_u3) THEN
    RAISE EXCEPTION 'outro cliente não deveria passar no predicado de posse';
  END IF;
  RESET ROLE;

  -- equipe (a dona): a RLS deixa ler, mas o predicado de posse NÃO vale
  PERFORM pg_temp.como(v_dona);
  SELECT count(*) INTO v_n FROM public.appointments WHERE id = v_a1;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'a RLS da equipe deveria deixar a dona ler o agendamento (o servidor não pode confiar só nela)';
  END IF;
  IF public.eh_agendamento_do_usuario(v_c1, NULL) OR public.eh_agendamento_do_usuario(v_c3, v_u3) THEN
    RAISE EXCEPTION 'a equipe da loja não deveria passar no predicado de posse do cliente';
  END IF;
  RESET ROLE;
END $$;

ROLLBACK;
