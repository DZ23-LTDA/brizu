-- Preferências de aviso e link de saída do e-mail (20261124003275, F1 do item 3).
-- Prova: quem recebe é a conta de agendado_por e, sem ela, a ficha do atendimento (se A agenda na ficha de
-- B, B não recebe nem vê nada); o e-mail é o confirmado da conta ou o informado pelo próprio cliente (nunca
-- o digitado pela equipe, nem o da ficha quando há agendado_por); o nome só sai quando é o da conta que
-- recebe; a escolha da conta vale mesmo sem ficha; o link de saída acompanha o destinatário, só desliga o
-- e-mail, repete igual e devolve false para token inexistente; anonimizar a ficha e excluir a conta apagam o
-- que é de cada uma; a exportação traz a escolha e nunca o token; as tabelas não abrem para ninguém.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

CREATE FUNCTION pg_temp.ag(_loja uuid, _prof uuid, _serv uuid, _ficha uuid, _por uuid, _h int)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (_loja, _prof, _serv, _ficha, now() + make_interval(days => 3, hours => _h),
          now() + make_interval(days => 3, hours => _h, mins => 30), 'confirmed', 50, _por)
  RETURNING id INTO v;
  RETURN v;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_a constant uuid := gen_random_uuid();   -- agenda logado (confirmado, com nome no perfil)
  v_b constant uuid := gen_random_uuid();   -- dono da ficha em que A agenda
  v_c constant uuid := gen_random_uuid();   -- conta com ficha própria
  v_nc constant uuid := gen_random_uuid();  -- e-mail não confirmado
  v_n constant uuid := gen_random_uuid();   -- conta sem ficha nenhuma
  v_nc2 constant uuid := gen_random_uuid(); -- outra conta não confirmada
  v_loja uuid; v_prof uuid; v_serv uuid;
  v_fb uuid; v_fc uuid; v_fg uuid; v_fe uuid; v_fnc uuid; v_fruim uuid; v_fanon uuid; v_fna uuid;
  v_a_ab uuid; v_a_c uuid; v_a_g uuid; v_a_e uuid; v_a_nc uuid; v_a_ruim uuid; v_a_anon uuid; v_a_nco uuid; v_a_nsem uuid;
  v_j jsonb; v_t text; v_tc text; v_tg text; v_n_linhas integer; v_erro text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'prova-aviso-dona-' || v_dona || '@teste.invalid', now()),
    (v_a, 'a-' || v_a || '@teste.invalid', now()),
    (v_b, 'b-' || v_b || '@teste.invalid', now()),
    (v_c, 'c-' || v_c || '@teste.invalid', now()),
    (v_n, 'n-' || v_n || '@teste.invalid', now());
  INSERT INTO auth.users (id, email) VALUES (v_nc, 'nc-' || v_nc || '@teste.invalid'),
    (v_nc2, 'nc2-' || v_nc2 || '@teste.invalid');
  INSERT INTO public.profiles (id, full_name) VALUES (v_a, 'Alice Agendadora'), (v_b, 'Bruno Dono'), (v_c, 'Carla Conta')
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio Um', 'prova-aviso-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'Bruno ficha', '11900000101', v_b, 'email-da-ficha-b@exemplo.com', true) RETURNING id INTO v_fb;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Carla ficha', '11900000102', v_c) RETURNING id INTO v_fc;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'Nome digitado', '11900000103', 'convidado@exemplo.com', true) RETURNING id INTO v_fg;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'Equipe', '11900000104', 'digitado@exemplo.com', false) RETURNING id INTO v_fe;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Não confirmada', '11900000105', v_nc) RETURNING id INTO v_fnc;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'Ruim', '11900000106', 'sem-arroba', true) RETURNING id INTO v_fruim;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente, anonimizada_em)
  VALUES (v_loja, 'Anon', '11900000107', 'anon@exemplo.com', true, now()) RETURNING id INTO v_fanon;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'Não conf com e-mail', '11900000108', v_nc2, 'informado-nc@exemplo.com', true) RETURNING id INTO v_fna;
  v_a_ab := pg_temp.ag(v_loja, v_prof, v_serv, v_fb, v_a, 0);      -- A agenda na ficha de B
  v_a_c := pg_temp.ag(v_loja, v_prof, v_serv, v_fc, NULL, 1);      -- ficha com conta, sem agendado_por
  v_a_g := pg_temp.ag(v_loja, v_prof, v_serv, v_fg, NULL, 2);      -- convidado
  v_a_e := pg_temp.ag(v_loja, v_prof, v_serv, v_fe, NULL, 3);
  v_a_nc := pg_temp.ag(v_loja, v_prof, v_serv, v_fnc, NULL, 4);
  v_a_ruim := pg_temp.ag(v_loja, v_prof, v_serv, v_fruim, NULL, 5);
  v_a_anon := pg_temp.ag(v_loja, v_prof, v_serv, v_fanon, NULL, 6);
  v_a_nco := pg_temp.ag(v_loja, v_prof, v_serv, v_fb, v_nc, 7);    -- agendado por conta não confirmada, na ficha de B
  v_a_nsem := pg_temp.ag(v_loja, v_prof, v_serv, v_fna, NULL, 8);
  SET LOCAL session_replication_role = origin;

  -- ---- quem executa e tabelas fechadas
  IF has_function_privilege('anon', 'public.brizu_meus_canais_de_aviso()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_definir_canal_de_aviso(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_meus_canais_de_aviso()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_definir_canal_de_aviso(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_aviso_do_atendimento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_aviso_do_atendimento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_link_de_saida_do_atendimento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_sair_pelo_link(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_sair_pelo_link(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_aviso_do_atendimento(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_link_de_saida_do_atendimento(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_sair_pelo_link(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas';
  END IF;
  IF has_table_privilege('authenticated', 'private.brizu_canais_de_aviso', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_canais_de_aviso', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_links_de_saida', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_links_de_saida', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_canais_de_aviso', 'INSERT') THEN
    RAISE EXCEPTION 'tabelas de aviso abertas';
  END IF;

  -- ---- A agenda na ficha de B: tudo é de A, nada de B
  SET LOCAL ROLE service_role;
  v_j := public.brizu_aviso_do_atendimento(v_a_ab);
  RESET ROLE;
  IF (v_j->>'usuario_id')::uuid <> v_a OR v_j->>'email_destino' <> 'a-' || v_a || '@teste.invalid'
     OR v_j->>'nome' <> 'Alice Agendadora' OR v_j::text ILIKE '%Bruno%' OR v_j::text ILIKE '%ficha-b%' THEN
    RAISE EXCEPTION 'com agendado_por o aviso é de A: %', v_j;
  END IF;
  -- A desliga o e-mail; B continua no padrão e não vê nada
  PERFORM pg_temp.como(v_a);
  v_j := public.brizu_definir_canal_de_aviso('email', 'nunca');
  RESET ROLE;
  IF v_j IS DISTINCT FROM '{"whatsapp": "padrao", "push": "padrao", "email": "nunca"}'::jsonb THEN
    RAISE EXCEPTION 'A sem ficha no estabelecimento deveria gravar na conta: %', v_j;
  END IF;
  PERFORM pg_temp.como(v_b);
  v_j := public.brizu_meus_canais_de_aviso();
  RESET ROLE;
  IF v_j IS DISTINCT FROM '{"whatsapp": "padrao", "push": "padrao", "email": "padrao"}'::jsonb THEN
    RAISE EXCEPTION 'B não pode ver a escolha de A: %', v_j;
  END IF;
  SET LOCAL ROLE service_role;
  v_j := public.brizu_aviso_do_atendimento(v_a_ab);
  RESET ROLE;
  IF v_j->'modos'->>'email' <> 'nunca' THEN RAISE EXCEPTION 'o atendimento de A segue a escolha de A: %', v_j; END IF;
  -- B escolher não mexe no atendimento de A
  PERFORM pg_temp.como(v_b);
  PERFORM public.brizu_definir_canal_de_aviso('push', 'nunca');
  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_j := public.brizu_aviso_do_atendimento(v_a_ab);
  RESET ROLE;
  IF v_j->'modos'->>'push' <> 'padrao' THEN RAISE EXCEPTION 'a escolha de B vazou para o atendimento de A: %', v_j; END IF;

  -- conta de agendado_por sem e-mail confirmado: ninguém (nunca o e-mail da ficha de B)
  SET LOCAL ROLE service_role;
  v_j := public.brizu_aviso_do_atendimento(v_a_nco);
  IF v_j->'email_destino' <> 'null'::jsonb OR public.brizu_link_de_saida_do_atendimento(v_a_nco) IS NOT NULL THEN
    RAISE EXCEPTION 'conta não confirmada não pode cair no e-mail da ficha: %', v_j;
  END IF;
  -- ficha com conta, sem agendado_por: a conta da ficha, com o nome do perfil
  v_j := public.brizu_aviso_do_atendimento(v_a_c);
  IF (v_j->>'usuario_id')::uuid <> v_c OR v_j->>'email_destino' <> 'c-' || v_c || '@teste.invalid' OR v_j->>'nome' <> 'Carla Conta' THEN
    RAISE EXCEPTION 'ficha com conta: %', v_j;
  END IF;
  -- convidado: o e-mail informado, SEM nome (o da ficha pode ter sido digitado)
  v_j := public.brizu_aviso_do_atendimento(v_a_g);
  IF v_j->'usuario_id' <> 'null'::jsonb OR v_j->>'email_destino' <> 'convidado@exemplo.com' OR v_j->'nome' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'convidado: %', v_j;
  END IF;
  -- digitado pela equipe, conta não confirmada sem informado, formato ruim: ninguém
  IF public.brizu_aviso_do_atendimento(v_a_e)->'email_destino' <> 'null'::jsonb
     OR public.brizu_aviso_do_atendimento(v_a_nc)->'email_destino' <> 'null'::jsonb
     OR public.brizu_aviso_do_atendimento(v_a_ruim)->'email_destino' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'destinatário indevido';
  END IF;
  -- ficha com conta sem e-mail confirmado: o e-mail da ficha não substitui o da conta
  v_j := public.brizu_aviso_do_atendimento(v_a_nsem);
  IF v_j->'email_destino' <> 'null'::jsonb OR v_j->'nome' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'conta sem e-mail confirmado não recebe o da ficha: %', v_j;
  END IF;
  -- inexistente, nulo e ficha anonimizada
  IF public.brizu_aviso_do_atendimento(gen_random_uuid()) IS NOT NULL
     OR public.brizu_aviso_do_atendimento(NULL) IS NOT NULL
     OR public.brizu_aviso_do_atendimento(v_a_anon) IS NOT NULL
     OR public.brizu_link_de_saida_do_atendimento(v_a_anon) IS NOT NULL
     OR public.brizu_link_de_saida_do_atendimento(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'deveria dar NULL';
  END IF;

  -- ---- o link acompanha o destinatário e é reaproveitado
  v_t := public.brizu_link_de_saida_do_atendimento(v_a_ab);
  v_tc := public.brizu_link_de_saida_do_atendimento(v_a_c);
  v_tg := public.brizu_link_de_saida_do_atendimento(v_a_g);
  IF v_t !~ '^[0-9a-f]{64}$' OR v_tc !~ '^[0-9a-f]{64}$' OR v_tg !~ '^[0-9a-f]{64}$' OR v_t = v_tc OR v_t = v_tg THEN
    RAISE EXCEPTION 'tokens fora do formato ou iguais';
  END IF;
  IF public.brizu_link_de_saida_do_atendimento(v_a_ab) IS DISTINCT FROM v_t THEN
    RAISE EXCEPTION 'o token deveria ser reaproveitado';
  END IF;
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_links_de_saida WHERE token = v_t AND user_id = v_a AND client_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_links_de_saida WHERE token = v_tg AND client_id = v_fg AND user_id IS NULL) THEN
    RAISE EXCEPTION 'o token tem de ser do destinatário';
  END IF;

  -- ---- sair: C sai por link; convidado sai por link; nunca o de outra pessoa
  SET LOCAL ROLE service_role;
  IF public.brizu_sair_pelo_link(v_tc) IS DISTINCT FROM true OR public.brizu_sair_pelo_link(v_tc) IS DISTINCT FROM true
     OR public.brizu_sair_pelo_link(v_tg) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'os links deveriam valer, e repetir';
  END IF;
  IF public.brizu_aviso_do_atendimento(v_a_c)->'modos'->>'email' <> 'nunca'
     OR public.brizu_aviso_do_atendimento(v_a_g)->'modos'->>'email' <> 'nunca' THEN
    RAISE EXCEPTION 'a saída não valeu';
  END IF;
  IF public.brizu_sair_pelo_link(repeat('0', 64)) IS DISTINCT FROM false
     OR public.brizu_sair_pelo_link('curto') IS DISTINCT FROM false
     OR public.brizu_sair_pelo_link(repeat('a', 500)) IS DISTINCT FROM false
     OR public.brizu_sair_pelo_link(NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'token inexistente deveria dar false';
  END IF;
  RESET ROLE;
  SELECT count(*) INTO v_n_linhas FROM private.brizu_canais_de_aviso WHERE canal = 'email' AND (user_id = v_b OR client_id = v_fb);
  IF v_n_linhas <> 0 THEN RAISE EXCEPTION 'nenhum link podia desligar o e-mail de B'; END IF;
  -- o "nunca" do convidado vale depois de criar conta, até a conta escolher
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET auth_user_id = v_n WHERE id = v_fg;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_n);
  v_j := public.brizu_meus_canais_de_aviso();
  IF v_j->>'email' <> 'nunca' THEN RAISE EXCEPTION 'o sair feito como convidado se perdeu: %', v_j; END IF;
  v_j := public.brizu_definir_canal_de_aviso('email', 'padrao');
  RESET ROLE;
  IF v_j->>'email' <> 'padrao' THEN RAISE EXCEPTION 'voltar ao padrão: %', v_j; END IF;

  -- ---- validações e sessão
  PERFORM pg_temp.como(v_a);
  BEGIN
    PERFORM public.brizu_definir_canal_de_aviso('sms', 'nunca');
    RAISE EXCEPTION 'canal inválido deveria falhar';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'canal_invalido' THEN RAISE EXCEPTION 'mensagem errada: %', v_erro; END IF;
  END;
  BEGIN
    PERFORM public.brizu_definir_canal_de_aviso('email', 'talvez');
    RAISE EXCEPTION 'modo inválido deveria falhar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.brizu_meus_canais_de_aviso();
    RESET ROLE;
    RAISE EXCEPTION 'sem sessão deveria falhar';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;

  -- ---- exportação do titular
  v_j := public.exportar_dados_do_titular(v_a, '203.0.113.9', 'teste/1.0');
  IF v_j->>'situacao' <> 'ok'
     OR jsonb_array_length(v_j->'arquivo'->'canais'->'escolhas_de_aviso') <> 1
     OR v_j->'arquivo'->'canais'->'escolhas_de_aviso'->0->>'escolha' <> 'nunca'
     OR v_j::text LIKE '%' || v_t || '%' THEN
    RAISE EXCEPTION 'exportação de A: %', v_j->'arquivo'->'canais'->'escolhas_de_aviso';
  END IF;
  v_j := public.exportar_dados_do_titular(v_b, '203.0.113.9', 'teste/1.0');
  IF jsonb_array_length(v_j->'arquivo'->'canais'->'escolhas_de_aviso') <> 1
     OR v_j->'arquivo'->'canais'->'escolhas_de_aviso'->0->>'canal' <> 'push' THEN
    RAISE EXCEPTION 'exportação de B só tem o que é dele: %', v_j->'arquivo'->'canais'->'escolhas_de_aviso';
  END IF;

  -- ---- anonimizar a ficha apaga o que é da ficha; excluir a conta apaga o que é da conta
  -- como a anonimização de verdade: a ficha perde a conta junto (senão excluir a conta tentaria mudá-la)
  UPDATE public.clients SET anonimizada_em = now(), auth_user_id = NULL WHERE id = v_fg;
  IF EXISTS (SELECT 1 FROM private.brizu_canais_de_aviso WHERE client_id = v_fg)
     OR EXISTS (SELECT 1 FROM private.brizu_links_de_saida WHERE client_id = v_fg) THEN
    RAISE EXCEPTION 'a anonimização deveria apagar o que é da ficha';
  END IF;
  SET LOCAL ROLE service_role;
  IF public.brizu_sair_pelo_link(v_tg) IS DISTINCT FROM false THEN RAISE EXCEPTION 'token apagado deveria dar false'; END IF;
  RESET ROLE;
  DELETE FROM auth.users WHERE id = v_n;
  DELETE FROM auth.users WHERE id = v_a;
  IF EXISTS (SELECT 1 FROM private.brizu_canais_de_aviso WHERE user_id = v_a)
     OR EXISTS (SELECT 1 FROM private.brizu_links_de_saida WHERE user_id = v_a) THEN
    RAISE EXCEPTION 'excluir a conta deveria levar a escolha e o token';
  END IF;
END $$;

ROLLBACK;
