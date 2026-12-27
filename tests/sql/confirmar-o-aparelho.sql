-- Como um aparelho a confirmar passa a ver a conta, e o que ele não faz antes disso (20261124003497).
--
-- Prova, com o papel de cada pessoa e a sessão no token, como pela API:
--   * o ATAQUE: quem herdou o número não se confirma, não vê os outros aparelhos, não exclui a conta, não troca o telefone dela e não gasta
--     pontos nem pacote; "apagar o que fiz aqui" não toca no que é de antes;
--   * "Fui eu" abre a conta toda; "Não fui eu" tira o número e os outros aparelhos;
--   * a gerência abre só a ficha dela, com o código; desfazer fecha de novo;
--   * quem perdeu o chip leva a ficha para a conta nova, e a antiga fica sabendo;
--   * dona, sócia, administração e gerência confirmam; recepção, profissional, cliente, estranho e a própria pessoa, não;
--   * o nome de quem marcou vai no horário novo, e não na ficha.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sessao text, _sql text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', 'authenticated', 'session_id', _sessao))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO ' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.pelo_auth(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET SESSION AUTHORIZATION supabase_auth_admin;
  EXECUTE _sql;
  RESET SESSION AUTHORIZATION;
  RETURN 'passou';
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.sessao(_conta uuid, _em timestamptz, _segredo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _conta, _em, now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(_conta, v::text, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', _segredo));
  RETURN v::text;
END $f$;
CREATE FUNCTION pg_temp.codigo(_conta uuid, _sessao text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_conta, _sessao, 'SELECT public.brizu_codigo_deste_aparelho() ->> ''codigo''');
$f$;
CREATE FUNCTION pg_temp.confirma(_quem uuid, _ficha uuid, _codigo text, _passar boolean DEFAULT false) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, NULL, format('SELECT public.brizu_confirmar_pelo_codigo(%L, %L, %L)', _ficha, _codigo, _passar));
$f$;
-- as fichas que a pessoa lê, e os horários
CREATE FUNCTION pg_temp.ve(_conta uuid, _sessao text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_conta, _sessao, $q$
    SELECT coalesce((SELECT string_agg(name, ',' ORDER BY name) FROM public.clients), '-') || ' | '
        || coalesce((SELECT string_agg(atendido_nome, ',' ORDER BY atendido_nome) FROM public.appointments), '-')$q$);
$f$;

DO $$
DECLARE
  v_wa constant uuid := gen_random_uuid(); v_nova constant uuid := gen_random_uuid();
  v_dona constant uuid := gen_random_uuid(); v_socia constant uuid := gen_random_uuid(); v_adm constant uuid := gen_random_uuid();
  v_ger constant uuid := gen_random_uuid(); v_rec constant uuid := gen_random_uuid(); v_prof constant uuid := gen_random_uuid();
  v_cli constant uuid := gen_random_uuid(); v_estranho constant uuid := gen_random_uuid(); v_alheia constant uuid := gen_random_uuid();
  dela constant text := repeat('a', 64); dele constant text := repeat('b', 64); novo constant text := repeat('c', 64);
  s_dela text; s_dele text; s_nova text;
  v_loja uuid; v_loja2 uuid; v_pro uuid; v_serv uuid; v_f1 uuid; v_f2 uuid; v_f_nova uuid; v_hora uuid; v_id uuid; v_quem uuid; v_cod text; v_j jsonb; v_n integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
  SELECT u, 'ca-' || u || '@teste.invalid', now(), now() - interval '1 year'
    FROM unnest(ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_cli, v_estranho, v_alheia]) u;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at) VALUES
    (v_wa, 'wa_5511933347921@dz23.local', now(), '5511933347921', now(), now() - interval '1 year'),
    (v_nova, 'wa_5511933347922@dz23.local', now(), '5511933347922', now(), now() - interval '10 minutes');
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem) VALUES
    (v_wa, 'phone', private.brizu_cadastro_fone_da_conta('5511933347921'), 'whatsapp'), (v_nova, 'phone', private.brizu_cadastro_fone_da_conta('5511933347922'), 'whatsapp');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CA', 'prova-ca-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_alheia, 'Prova CA 2', 'prova-ca2-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner'), (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'),
    (v_loja, v_ger, 'manager'), (v_loja, v_rec, 'reception'), (v_loja, v_prof, 'professional'), (v_loja2, v_alheia, 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active, user_id) VALUES (v_loja, 'P', true, v_prof) RETURNING id INTO v_pro;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, loyalty_points, created_at) VALUES (v_loja, 'ANTIGA', '11933347921', v_wa, 77, now() - interval '200 days') RETURNING id INTO v_f1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja2, 'ANTIGA 2', '11933347921', v_wa, now() - interval '200 days') RETURNING id INTO v_f2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'CLIENTE', '11933347923', v_cli, now() - interval '200 days');
  DELETE FROM private.brizu_ficha_ligada WHERE client_id IN (v_f1, v_f2);
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone, confirmada_em)
  SELECT f, v_wa, now() - interval '200 days', true, now() - interval '199 days' FROM unnest(ARRAY[v_f1, v_f2]) f;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points) VALUES (v_loja, v_f1, 77);
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_f1, v_pro, v_serv, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', v_wa, 'ELA MARCOU', now() - interval '2 days') RETURNING id INTO v_hora;
  INSERT INTO public.sofia_threads (user_id, shop_id, title, created_at) VALUES (v_wa, v_loja, 'DE ANTES', now() - interval '2 days'), (v_wa, v_loja, 'DELE', now() - interval '10 minutes');
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (v_wa, 'https://push.invalid/' || v_wa, 'k', 'a');
  SET LOCAL session_replication_role = origin;
  -- a conta e o aparelho dela têm um ano
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_wa, private.brizu_hash_do_aparelho(dela), now() - interval '1 year', now());
  s_dela := pg_temp.sessao(v_wa, now() - interval '1 year', dela);
  IF NOT public.brizu_aparelho_novo_na_conta(v_wa, dele) OR public.brizu_aparelho_novo_na_conta(v_wa, dela) OR public.brizu_aparelho_novo_na_conta(v_cli, dele) THEN
    RAISE EXCEPTION 'o aviso de aparelho novo sairia para quem não deve, ou não sairia';
  END IF;
  s_dele := pg_temp.sessao(v_wa, now() - interval '1 hour', dele);
  IF public.brizu_aparelho_novo_na_conta(v_wa, dele) THEN RAISE EXCEPTION 'aparelho já conhecido avisaria de novo'; END IF;

  -- ── o que cada um sabe
  PERFORM pg_temp.quer('a confirmar', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_meu_aparelho()::text'), '%"novos": [], "a_confirmar": true%');
  v_j := pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_meu_aparelho()::text')::jsonb;
  IF (v_j ->> 'a_confirmar')::boolean OR jsonb_array_length(v_j -> 'novos') <> 1 THEN RAISE EXCEPTION 'ela não vê o aparelho novo: %', v_j; END IF;
  v_id := (v_j #>> '{novos,0,id}')::uuid;
  PERFORM pg_temp.quer('conta com e-mail', pg_temp.como(v_cli, NULL, 'SELECT public.brizu_meu_aparelho()::text'), '%"novos": [], "a_confirmar": false%');

  -- ── o ataque
  PERFORM pg_temp.quer('ATAQUE: confirma a si mesmo', pg_temp.como(v_wa, s_dele, format('SELECT public.brizu_responder_aparelho(%L, true)', v_id)), 'ERRO aparelho_a_confirmar');
  PERFORM pg_temp.quer('ATAQUE: tira o número dela', pg_temp.como(v_wa, s_dele, format('SELECT public.brizu_responder_aparelho(%L, false)', v_id)), 'ERRO aparelho_a_confirmar');
  PERFORM pg_temp.quer('ATAQUE: responde por outra conta', pg_temp.como(v_cli, NULL, format('SELECT public.brizu_responder_aparelho(%L, true)', v_id)), 'ERRO %');
  IF public.brizu_liberar_pelo_numero(v_wa, dele, 'exclusao') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: exclui a conta dela'; END IF;
  -- a sessão dela, aberta há meses e só renovada, conta como sinal
  UPDATE private.brizu_aparelhos SET visto_em = now() - interval '200 days' WHERE user_id = v_wa AND provado_em IS NOT NULL;
  IF public.brizu_liberar_pelo_numero(v_wa, dele, 'email') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: e-mail com a sessão dela em uso'; END IF;
  -- sem sinal dela há 90 dias: o e-mail entra na espera de 7 dias, e a exclusão continua fechada
  BEGIN
    UPDATE auth.sessions SET updated_at = now() - interval '200 days' WHERE id::text = s_dela;
    IF public.brizu_liberar_pelo_numero(v_wa, dele, 'exclusao') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: sem sinal dela, exclui a conta'; END IF;
    IF (public.brizu_liberar_pelo_numero(v_wa, dele, 'email') ->> 'libera_em')::timestamptz IS DISTINCT FROM now() + interval '7 days' THEN RAISE EXCEPTION 'o e-mail não entrou na espera'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  PERFORM pg_temp.quer('ATAQUE: troca o telefone', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_liberar_troca_de_telefone()::text'), 'false');
  PERFORM pg_temp.quer('ATAQUE: troca pelo Auth', pg_temp.pelo_auth(format('UPDATE auth.users SET phone_change = ''5511933347999'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('ATAQUE: gasta os pontos', pg_temp.como(v_wa, s_dele, 'WITH u AS (UPDATE public.clients SET loyalty_points = 0 RETURNING 1) SELECT count(*)::text FROM u'), '0');
  PERFORM pg_temp.quer('ATAQUE: gasta o saldo', pg_temp.como(v_wa, s_dele, 'WITH u AS (UPDATE public.loyalty_accounts SET points = 0 RETURNING 1) SELECT count(*)::text FROM u'), '%');
  IF (SELECT loyalty_points FROM public.clients WHERE id = v_f1) <> 77 OR (SELECT points FROM public.loyalty_accounts WHERE client_id = v_f1) <> 77 THEN RAISE EXCEPTION 'ATAQUE: pontos gastos'; END IF;
  -- ela troca, por uma hora; login e o resto não pedem nada
  PERFORM pg_temp.quer('ela libera a troca', pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_liberar_troca_de_telefone()::text'), 'true');
  PERFORM pg_temp.quer('ela troca', pg_temp.pelo_auth(format('UPDATE auth.users SET phone_change = ''5511933347999'' WHERE id = %L', v_wa)), 'passou');
  UPDATE private.brizu_contas_por_aparelho SET troca_de_telefone_ate = now() WHERE user_id = v_wa;
  PERFORM pg_temp.quer('passada a hora', pg_temp.pelo_auth(format('UPDATE auth.users SET phone = ''5511933347999'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('conta com e-mail troca', pg_temp.pelo_auth(format('UPDATE auth.users SET phone_change = ''5511933347998'' WHERE id = %L', v_cli)), 'passou');

  -- ── "Fui eu": tudo aparece no novo, e ele exclui e troca
  BEGIN
    PERFORM pg_temp.quer('fui eu', pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_responder_aparelho(%L, true)', v_id)), 'confirmado');
    PERFORM pg_temp.quer('o novo vê tudo', pg_temp.ve(v_wa, s_dele), 'ANTIGA,ANTIGA 2 | ELA MARCOU');
    PERFORM pg_temp.quer('de novo', pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_responder_aparelho(%L, true)', v_id)), 'terminou');
    IF public.brizu_liberar_pelo_numero(v_wa, dele, 'exclusao') IS NOT NULL THEN RAISE EXCEPTION 'confirmado, e ainda não exclui'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- ── "Não fui eu": o número e o outro aparelho saem; ela fica
  BEGIN
    PERFORM pg_temp.quer('não fui eu', pg_temp.como(v_wa, s_dela, format('SELECT public.brizu_responder_aparelho(%L, false)', v_id)), 'numero_solto');
    IF EXISTS (SELECT 1 FROM auth.sessions WHERE id::text = s_dele) OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id::text = s_dela)
       OR (SELECT count(*) FROM private.brizu_aparelhos WHERE user_id = v_wa) <> 1 OR EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_wa)
       OR (SELECT phone FROM auth.users WHERE id = v_wa) IS NOT NULL THEN
      RAISE EXCEPTION 'não fui eu: sobrou entrada de quem herdou, ou caiu a dela';
    END IF;
    PERFORM pg_temp.quer('ela continua vendo', pg_temp.ve(v_wa, s_dela), 'ANTIGA,ANTIGA 2 | ELA MARCOU');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- ── o código: quem confirma, e só a própria ficha
  v_cod := pg_temp.codigo(v_wa, s_dele);
  IF v_cod !~ '^[A-HJKMNP-Z2-9]{6}$' OR pg_temp.codigo(v_wa, s_dele) <> v_cod THEN RAISE EXCEPTION 'código fora do padrão, ou outro a cada toque: %', v_cod; END IF;
  PERFORM pg_temp.quer('sem sessão não há código', pg_temp.codigo(v_wa, NULL), 'ERRO aparelho_desconhecido');
  FOREACH v_quem IN ARRAY ARRAY[v_rec, v_prof, v_cli, v_estranho, v_alheia, v_wa] LOOP
    PERFORM pg_temp.quer('ATAQUE: confirma sem poder', pg_temp.confirma(v_quem, v_f1, v_cod), 'ERRO sem_permissao');
  END LOOP;
  PERFORM pg_temp.quer('sem login', pg_temp.confirma(NULL, v_f1, v_cod), 'ERRO sem_permissao');
  PERFORM pg_temp.quer('código errado', pg_temp.confirma(v_ger, v_f1, 'AAAAAA'), 'codigo_invalido');
  BEGIN
    FOR v_n IN 1..20 LOOP PERFORM pg_temp.confirma(v_adm, v_f1, 'AAAAA' || chr(64 + v_n)); END LOOP;
    PERFORM pg_temp.quer('ATAQUE: procura o código tentando', pg_temp.confirma(v_adm, v_f1, v_cod), 'muitas_tentativas');
    PERFORM pg_temp.quer('a outra pessoa da gerência não paga por isso', pg_temp.confirma(v_ger, v_f1, v_cod), 'aberta');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  PERFORM pg_temp.quer('código vazio', pg_temp.confirma(v_ger, v_f1, ''), 'codigo_invalido');
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger] LOOP
    BEGIN
      -- como a pessoa lê: minúsculas e com o traço
      PERFORM pg_temp.quer('confirma', pg_temp.confirma(v_quem, v_f1, lower(left(v_cod, 3) || '-' || right(v_cod, 3))), 'aberta');
      PERFORM pg_temp.quer('só esta ficha abre', pg_temp.ve(v_wa, s_dele), 'ANTIGA | ELA MARCOU');
      PERFORM pg_temp.quer('o código vale uma vez', pg_temp.confirma(v_quem, v_f1, v_cod), 'codigo_invalido');
      PERFORM pg_temp.quer('a conta segue a confirmar', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_meu_aparelho()::text'), '%"a_confirmar": true%');
      IF public.brizu_liberar_pelo_numero(v_wa, dele, 'exclusao') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: uma ficha aberta excluiu a conta'; END IF;
      PERFORM pg_temp.quer('desfazer', pg_temp.como(v_quem, NULL, format('SELECT public.brizu_desfazer_confirmacao_do_titular(%L)::text', v_f1)), '%"aparelhos": 0%');
      PERFORM pg_temp.quer('fechou', pg_temp.ve(v_wa, s_dele), '- | -');
      RAISE EXCEPTION USING ERRCODE = 'P0098';
    EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
    END;
  END LOOP;
  UPDATE private.brizu_codigos_do_aparelho SET vence_em = now();
  PERFORM pg_temp.quer('código vencido', pg_temp.confirma(v_ger, v_f1, v_cod), 'codigo_invalido');

  -- ── o nome de quem marcou, na ficha de antes
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por)
  VALUES (v_loja, v_f1, v_pro, v_serv, now() + interval '6 days', now() + interval '6 days 1 hour', 'confirmed', v_wa) RETURNING id INTO v_id;
  SET LOCAL session_replication_role = origin;
  IF public.brizu_nome_neste_horario(v_id, v_wa, s_dela, 'Outra') OR public.brizu_nome_neste_horario(v_id, v_cli, s_dele, 'Outra')
     OR public.brizu_nome_neste_horario(v_id, v_wa, s_dele, 'antiga') OR public.brizu_nome_neste_horario(v_id, v_wa, s_dele, '<b>') THEN
    RAISE EXCEPTION 'nome gravado sem motivo';
  END IF;
  IF NOT public.brizu_nome_neste_horario(v_id, v_wa, s_dele, ' João  da Silva ') OR (SELECT atendido_nome FROM public.appointments WHERE id = v_id) <> 'João da Silva'
     OR (SELECT name FROM public.clients WHERE id = v_f1) <> 'ANTIGA' THEN
    RAISE EXCEPTION 'o nome de quem marcou não foi para o horário, ou foi para a ficha';
  END IF;

  -- ── o WhatsApp de quem herdou: sem pagamento, cancela (a agenda mostra que foi por lá); com sinal pago online, nem cancela nem remarca
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    IF public.brizu_whatsapp_cancelar(v_loja, '5511933347921', v_id) <> 'cancelado' OR (SELECT cancellation_reason FROM public.appointments WHERE id = v_id) <> 'cliente_whatsapp' THEN
      RAISE EXCEPTION 'o cancelamento pelo WhatsApp não aparece como tal';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  BEGIN
    INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
    VALUES (v_loja, v_id, v_f1, 3000, 3000, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(v_id::text, '-', ''));
    PERFORM pg_temp.quer('ATAQUE: cancela com sinal', public.brizu_whatsapp_cancelar(v_loja, '5511933347921', v_id), 'pago_online');
    PERFORM pg_temp.quer('ATAQUE: remarca com sinal', public.brizu_whatsapp_remarcar(v_loja, '5511933347921', v_id, now() + interval '7 days'), 'pago_online');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);

  -- ── apagar o que fez aqui: com horário marcado, não; depois, só o dele
  PERFORM pg_temp.quer('ela não usa esta saída', pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_apagar_deste_aparelho()'), 'ERRO nao_se_aplica');
  PERFORM pg_temp.quer('com horário', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_apagar_deste_aparelho()'), 'tem_horario');
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_id;
  BEGIN
    UPDATE private.brizu_aparelhos SET visto_em = now() WHERE user_id = v_wa;
    PERFORM pg_temp.quer('ela também usou: só sai', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_apagar_deste_aparelho()'), 'saiu');
    IF (SELECT count(*) FROM public.sofia_threads WHERE user_id = v_wa) < 2 THEN RAISE EXCEPTION 'ATAQUE: apagou conversa que pode ser dela'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  BEGIN
    UPDATE private.brizu_aparelhos SET visto_em = now() - interval '30 days' WHERE user_id = v_wa;
    UPDATE auth.sessions SET updated_at = now() - interval '30 days' WHERE user_id = v_wa AND id::text <> s_dele;
    PERFORM pg_temp.quer('apagar', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_apagar_deste_aparelho()'), 'apagado');
    IF (SELECT string_agg(title, ',') FROM public.sofia_threads WHERE user_id = v_wa) IS DISTINCT FROM 'DE ANTES' OR EXISTS (SELECT 1 FROM auth.sessions WHERE id::text = s_dele)
       OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id::text = s_dela) OR (SELECT status FROM public.appointments WHERE id = v_hora) <> 'confirmed' THEN
      RAISE EXCEPTION 'ATAQUE: apagou o que é dela, ou deixou o dele';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- ── perdeu o chip: a ficha vai para a conta nova
  s_nova := pg_temp.sessao(v_nova, now() - interval '9 minutes', novo);
  v_cod := pg_temp.codigo(v_nova, s_nova);
  PERFORM pg_temp.quer('pergunta antes', pg_temp.confirma(v_ger, v_f1, v_cod), 'outra_conta');
  IF (SELECT auth_user_id FROM public.clients WHERE id = v_f1) <> v_wa THEN RAISE EXCEPTION 'mudou sem perguntar'; END IF;
  FOREACH v_quem IN ARRAY ARRAY[v_rec, v_prof, v_cli, v_estranho, v_alheia, v_nova] LOOP
    PERFORM pg_temp.quer('ATAQUE: passa a ficha sem poder', pg_temp.confirma(v_quem, v_f1, v_cod, true), 'ERRO sem_permissao');
  END LOOP;
  BEGIN
    PERFORM pg_temp.quer('passa', pg_temp.confirma(v_ger, v_f1, v_cod, true), 'passada');
    IF (SELECT auth_user_id IS DISTINCT FROM v_nova OR user_id IS NOT NULL OR phone <> '11933347922' OR loyalty_points <> 77 FROM public.clients WHERE id = v_f1) THEN RAISE EXCEPTION 'a ficha não passou inteira'; END IF;
    PERFORM pg_temp.quer('a conta nova vê', pg_temp.ve(v_nova, s_nova), 'ANTIGA | ELA MARCOU,João da Silva');
    PERFORM pg_temp.quer('a de outro estabelecimento fica', pg_temp.ve(v_wa, s_dela), 'ANTIGA 2 | %');
    PERFORM pg_temp.quer('a conta antiga é avisada', pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_meu_aparelho()::text'), '%"loja": "Prova CA"%');
    PERFORM pg_temp.quer('quem herdou não fica sabendo', pg_temp.como(v_wa, s_dele, 'SELECT public.brizu_meu_aparelho()::text'), '%"fichas_passadas": []%');
    IF NOT public.brizu_numero_recebe(v_loja, '5511933347922') THEN RAISE EXCEPTION 'o número novo não recebe'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- com ficha já aberta pelo número novo: as duas são dela, e o número antigo cala
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'NOVA', '11933347922', v_nova) RETURNING id INTO v_f_nova;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('passa com duas fichas', pg_temp.confirma(v_dona, v_f1, v_cod, true), 'passada_sem_telefone');
  PERFORM pg_temp.quer('vê as duas', pg_temp.ve(v_nova, s_nova), 'ANTIGA,NOVA | ELA MARCOU,João da Silva');
  IF public.brizu_numero_recebe(v_loja, '5511933347921') OR (SELECT user_id FROM public.clients WHERE id = v_f_nova) IS DISTINCT FROM v_nova THEN
    RAISE EXCEPTION 'o número antigo ainda recebe, ou a ficha nova se soltou';
  END IF;

  -- ── ficha anonimizada: nada a abrir, e nada guardado
  UPDATE public.clients SET anonimizada_em = now() WHERE id = v_f1;
  IF EXISTS (SELECT 1 FROM private.brizu_fichas_do_aparelho WHERE client_id = v_f1) THEN RAISE EXCEPTION 'sobrou abertura de ficha anonimizada'; END IF;
  PERFORM pg_temp.quer('anonimizada', pg_temp.confirma(v_dona, v_f1, pg_temp.codigo(v_nova, s_nova), true), 'ERRO sem_permissao');

  IF has_table_privilege('authenticated', 'private.brizu_codigos_do_aparelho', 'SELECT') OR has_table_privilege('service_role', 'private.brizu_codigos_do_aparelho', 'SELECT')
     OR has_function_privilege('anon', 'public.brizu_confirmar_pelo_codigo(uuid,text,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_nome_neste_horario(uuid,uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'código ou nome aberto à API';
  END IF;
END $$;

SELECT 'ok: confirmar o aparelho' AS resultado;
ROLLBACK;
