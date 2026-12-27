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
--   * 20261124003151: a função brizu_confirmar_presenca_do_cliente confirma SEM link: dono
--     da ficha e quem agendou logado confirmam ('confirmada'; repetir dá 'ja_confirmada' sem mudar
--     a data); equipe e outro cliente recebem 'nao_encontrado' e nada muda; passado, cancelado,
--     falta e concluído dão 'encerrado'; anônimo não executa; nenhum link é criado; e o descarte
--     dos links órfãos revoga só o criado até 5 s antes da própria confirmação (link de lembrete
--     antigo fica).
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
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova presença', 'prova-presenca-' || replace(v_dona::text, '-', ''))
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

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();
  v_u2 constant uuid := gen_random_uuid();
  v_u3 constant uuid := gen_random_uuid();
  v_loja uuid; v_prof uuid; v_serv uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_a1 uuid; v_a3 uuid; v_ap uuid; v_ca uuid; v_nc uuid; v_cc uuid; v_ja uuid; v_ro uuid;
  v_ini constant timestamptz := now() + interval '3 days';
  v_conf timestamptz;
  v_r text;
  v_links_antes integer;
  v_h1 constant bytea := decode(md5('orfao-1') || md5('orfao-1'), 'hex');
  v_h2 constant bytea := decode(md5('lembrete-1') || md5('lembrete-1'), 'hex');
  v_h3 constant bytea := decode(md5('orfao-2') || md5('orfao-2'), 'hex');
  v_h4 constant bytea := decode(md5('revogado-1') || md5('revogado-1'), 'hex');
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-pres2-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-pres2-u1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'prova-pres2-u2-' || v_u2 || '@teste.invalid'),
    (v_u3, 'prova-pres2-u3-' || v_u3 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova presença 2', 'prova-presenca2-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Serviço', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 1', '11900000021', v_u1)
  RETURNING id INTO v_c1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 2', '11900000022', v_u2)
  RETURNING id INTO v_c2;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente 3', '11900000023')
  RETURNING id INTO v_c3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80) RETURNING id INTO v_a1;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_c3, v_ini + interval '2 hours', v_ini + interval '3 hours', 'pending', 80, v_u3) RETURNING id INTO v_a3;
  -- encerrados: passado, cancelado, falta e concluído (todos da conta u1)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, now() - interval '5 hours', now() - interval '4 hours', 'confirmed', 80) RETURNING id INTO v_ap;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '5 hours', v_ini + interval '6 hours', 'canceled', 80) RETURNING id INTO v_ca;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '7 hours', v_ini + interval '8 hours', 'no_show', 80) RETURNING id INTO v_nc;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '9 hours', v_ini + interval '10 hours', 'completed', 80) RETURNING id INTO v_cc;
  -- já confirmado antes (pelo WhatsApp, por exemplo)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, client_confirmed_at)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '11 hours', v_ini + interval '12 hours', 'confirmed', 80, now() - interval '1 day')
  RETURNING id INTO v_ja;
  -- ainda por confirmar, para a prova da loja em modo somente leitura
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '13 hours', v_ini + interval '14 hours', 'confirmed', 80)
  RETURNING id INTO v_ro;
  SET LOCAL session_replication_role = origin;
  SELECT count(*) INTO v_links_antes FROM private.brizu_links_do_horario;

  IF has_function_privilege('anon', 'public.brizu_confirmar_presenca_do_cliente(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_confirmar_presenca_do_cliente(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_descartar_links_orfaos_de_presenca()', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas na função de presença';
  END IF;

  -- equipe (a dona) e outro cliente: nao_encontrado, nada muda
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_a1);
  IF v_r <> 'nao_encontrado' THEN RAISE EXCEPTION 'equipe deveria receber nao_encontrado, veio %', v_r; END IF;
  RESET ROLE;
  PERFORM pg_temp.como(v_u2);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_a1);
  IF v_r <> 'nao_encontrado' THEN RAISE EXCEPTION 'outro cliente deveria receber nao_encontrado, veio %', v_r; END IF;
  -- inexistente dá a mesma resposta de "não é seu"
  v_r := public.brizu_confirmar_presenca_do_cliente(gen_random_uuid());
  IF v_r <> 'nao_encontrado' THEN RAISE EXCEPTION 'inexistente deveria dar nao_encontrado, veio %', v_r; END IF;
  RESET ROLE;
  IF (SELECT client_confirmed_at FROM public.appointments WHERE id = v_a1) IS NOT NULL THEN
    RAISE EXCEPTION 'recusa não pode gravar a confirmação';
  END IF;

  -- dono da ficha confirma; repetir não muda a data
  PERFORM pg_temp.como(v_u1);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_a1);
  IF v_r <> 'confirmada' THEN RAISE EXCEPTION 'dono da ficha deveria confirmar, veio %', v_r; END IF;
  RESET ROLE;
  SELECT client_confirmed_at INTO v_conf FROM public.appointments WHERE id = v_a1;
  IF v_conf IS NULL THEN RAISE EXCEPTION 'a confirmação não foi gravada'; END IF;
  PERFORM pg_temp.como(v_u1);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_a1);
  IF v_r <> 'ja_confirmada' THEN RAISE EXCEPTION 'repetir deveria dar ja_confirmada, veio %', v_r; END IF;
  -- já confirmado antes por outro caminho: ja_confirmada, data intocada
  v_r := public.brizu_confirmar_presenca_do_cliente(v_ja);
  IF v_r <> 'ja_confirmada' THEN RAISE EXCEPTION 'confirmado antes deveria dar ja_confirmada, veio %', v_r; END IF;
  -- encerrados
  FOR v_r IN SELECT public.brizu_confirmar_presenca_do_cliente(x) FROM unnest(ARRAY[v_ap, v_ca, v_nc, v_cc]) AS x LOOP
    IF v_r <> 'encerrado' THEN RAISE EXCEPTION 'horário encerrado deveria dar encerrado, veio %', v_r; END IF;
  END LOOP;
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.appointments WHERE id IN (v_ap, v_ca, v_nc, v_cc) AND client_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'encerrado não pode ser confirmado';
  END IF;
  IF (SELECT client_confirmed_at FROM public.appointments WHERE id = v_a1) IS DISTINCT FROM v_conf THEN
    RAISE EXCEPTION 'repetir não pode mudar a data da confirmação';
  END IF;

  -- anônimo não executa (papel anon, não só a ACL)
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM public.brizu_confirmar_presenca_do_cliente(v_a1);
    RESET ROLE;
    RAISE EXCEPTION 'anon não deveria executar a função de presença';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  -- o servidor (service_role) também executa a função (ACL), mas sem sessão de usuário não há posse
  IF NOT has_function_privilege('service_role', 'public.brizu_confirmar_presenca_do_cliente(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role deveria executar a função de presença';
  END IF;

  -- quem agendou logado (ficha de outra pessoa) confirma; o pendente também
  PERFORM pg_temp.como(v_u3);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_a3);
  IF v_r <> 'confirmada' THEN RAISE EXCEPTION 'quem agendou deveria confirmar, veio %', v_r; END IF;
  RESET ROLE;

  -- nenhum link foi criado por nenhuma dessas chamadas
  IF (SELECT count(*) FROM private.brizu_links_do_horario) <> v_links_antes THEN
    RAISE EXCEPTION 'confirmar pela conta não pode criar link do horário';
  END IF;

  -- loja em modo somente leitura (plano vencido): a conta recebe somente_leitura e nada é gravado.
  -- A função do plano é trocada SÓ nesta transação (desfeita no fim), como em
  -- tests/sql/cliente-remarca-e-politica.sql; o caminho real com a sessão da API está em
  -- tests/sql/cliente-remarca-loja-ativa.sql. Antes, com a loja ATIVA, a conta confirma (provado acima).
  EXECUTE format($q$CREATE OR REPLACE FUNCTION private.brizu_loja_aceita_escrita(_shop_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
    AS $b$ SELECT _shop_id IS DISTINCT FROM %L::uuid $b$ $q$, v_loja);
  PERFORM pg_temp.como(v_u1);
  v_r := public.brizu_confirmar_presenca_do_cliente(v_ro);
  IF v_r <> 'somente_leitura' THEN RAISE EXCEPTION 'loja em modo leitura deveria dar somente_leitura, veio %', v_r; END IF;
  RESET ROLE;
  IF (SELECT client_confirmed_at FROM public.appointments WHERE id = v_ro) IS NOT NULL THEN
    RAISE EXCEPTION 'modo somente leitura não pode gravar a confirmação';
  END IF;

  -- descarte dos órfãos: o criado 1 s antes da confirmação é revogado; o de lembrete (dias antes) e o
  -- criado 10 s antes ficam; um já revogado não é tocado
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em, revogado_em)
  VALUES (v_h4, v_a1, v_conf - interval '1 second', v_conf - interval '1 hour');
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em)
  VALUES (v_h1, v_a1, v_conf - interval '1 second'),
         (v_h2, v_a1, v_conf - interval '2 days'),
         (v_h3, v_a1, v_conf - interval '10 seconds');
  IF private.brizu_descartar_links_orfaos_de_presenca() <> 1 THEN
    RAISE EXCEPTION 'o descarte deveria revogar exatamente 1 link órfão';
  END IF;
  IF (SELECT revogado_em IS NULL FROM private.brizu_links_do_horario WHERE token_hash = v_h1)
     OR (SELECT revogado_em IS NOT NULL FROM private.brizu_links_do_horario WHERE token_hash = v_h2)
     OR (SELECT revogado_em IS NOT NULL FROM private.brizu_links_do_horario WHERE token_hash = v_h3)
     OR (SELECT revogado_em IS DISTINCT FROM (v_conf - interval '1 hour') FROM private.brizu_links_do_horario WHERE token_hash = v_h4) THEN
    RAISE EXCEPTION 'descarte revogou o link errado';
  END IF;
  IF private.brizu_descartar_links_orfaos_de_presenca() <> 0 THEN
    RAISE EXCEPTION 'o descarte deveria ser idempotente';
  END IF;
END $$;

ROLLBACK;
