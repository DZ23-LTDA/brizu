-- Conta só de WhatsApp em aparelho que ela não conhece (20261124003479).
--
-- Prova, com o papel do cliente e a sessão no token, como pela API:
--   * o ATAQUE: quem herda o número entra na mesma conta e não lê nem muda nada de antes, nem o que a própria conta marcou;
--   * ele usa a conta: o que cria depois da entrada, ele vê, também entrando de novo no mesmo aparelho;
--   * token sem sessão, com sessão alheia, encerrada ou torta não vê nada de antes;
--   * o aparelho em que a conta nasceu, e os de antes da migração, veem tudo; segredos inventados não o empurram para fora;
--   * e-mail posto por quem herdou não vira prova; posto pela pessoa, não abre a sessão de quem herdou;
--   * dona, sócia, administração, gerência, recepção, profissional, cliente com e-mail, estranho e servidor continuam iguais.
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
CREATE FUNCTION pg_temp.ve(_uid uuid, _sessao text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, _sessao, $q$
    SELECT concat_ws(' ',
      'cadastro=' || (SELECT coalesce(string_agg(name, ',' ORDER BY name), '-') FROM public.clients),
      'pontos=' || (SELECT coalesce(sum(points)::text, '-') FROM public.loyalty_accounts),
      'extrato=' || (SELECT coalesce(string_agg(reason, ',' ORDER BY reason), '-') FROM public.loyalty_transactions),
      'horarios=' || (SELECT coalesce(string_agg(atendido_nome, ',' ORDER BY atendido_nome), '-') FROM public.appointments))
  $q$)
$f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.sessao(_conta uuid, _em timestamptz DEFAULT now()) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _conta, _em, _em, 'aal1');
  SET LOCAL session_replication_role = origin;
  RETURN v::text;
END $f$;
CREATE FUNCTION pg_temp.apresenta(_conta uuid, _sessao text, _segredo text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.quer('apresentar o aparelho', coalesce(pg_temp.como(_conta, _sessao, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', _segredo)), ''), '');
$f$;
CREATE FUNCTION pg_temp.provado(_conta uuid, _segredo text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT provado_em IS NOT NULL FROM private.brizu_aparelhos
   WHERE user_id = _conta AND segredo_hash = encode(sha256(convert_to(_segredo, 'UTF8')), 'hex');
$f$;

DO $$
DECLARE
  -- a conta de WhatsApp, nascida há um ano; a equipe; uma conta com e-mail
  v_wa constant uuid := gen_random_uuid(); v_dona constant uuid := gen_random_uuid(); v_socia constant uuid := gen_random_uuid();
  v_adm constant uuid := gen_random_uuid(); v_ger constant uuid := gen_random_uuid(); v_rec constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid(); v_mail constant uuid := gen_random_uuid(); v_estranho constant uuid := gen_random_uuid();
  dela constant text := repeat('a', 64); dele constant text := repeat('b', 64); outro constant text := repeat('c', 64);
  v_loja uuid; v_pro uuid; v_serv uuid; v_ficha uuid; v_ficha_mail uuid; v_marcou uuid; v_equipe uuid; v_novo uuid;
  s_dela text; s_dele text; s_volta text; s text; v_c uuid; v_n integer;
  tudo constant text := 'cadastro=ANTIGA pontos=77 extrato=antes horarios=ELA MARCOU,EQUIPE MARCOU';
  nada constant text := 'cadastro=- pontos=- extrato=- horarios=-';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
  SELECT u, 'ac-' || u || '@teste.invalid', now(), now() - interval '1 year'
    FROM unnest(ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_mail, v_estranho]) u;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at)
  VALUES (v_wa, 'wa_5511933347901@dz23.local', now(), '5511933347901', now(), now() - interval '1 year');
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem) VALUES (v_wa, 'phone', private.brizu_cadastro_fone_da_conta('5511933347901'), 'whatsapp');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova AC', 'prova-ac-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner'), (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'),
    (v_loja, v_ger, 'manager'), (v_loja, v_rec, 'reception'), (v_loja, v_prof, 'professional') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active, user_id) VALUES (v_loja, 'P', true, v_prof) RETURNING id INTO v_pro;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'ANTIGA', '11933347901', v_wa, now() - interval '200 days') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'COM EMAIL', '11933347902', v_mail, now() - interval '200 days') RETURNING id INTO v_ficha_mail;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points) VALUES (v_loja, v_ficha, 77);
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason, created_at) VALUES (v_loja, v_ficha, 'earn_points', 77, 'antes', now() - interval '100 days');
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', v_wa, 'ELA MARCOU', now() - interval '2 days') RETURNING id INTO v_marcou;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, atendido_nome, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, now() + interval '4 days', now() + interval '4 days 1 hour', 'confirmed', 'EQUIPE MARCOU', now() - interval '2 days') RETURNING id INTO v_equipe;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha_mail, v_pro, v_serv, now() + interval '5 days', now() + interval '5 days 1 hour', 'confirmed', v_mail, 'COM EMAIL', now() - interval '2 days');
  -- a ficha é da conta, sem dúvida: o que se prova aqui é só o aparelho
  DELETE FROM private.brizu_ficha_ligada WHERE client_id = v_ficha;
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone, confirmada_em) VALUES (v_ficha, v_wa, now() - interval '200 days', true, now() - interval '199 days');
  SET LOCAL session_replication_role = origin;

  -- a conta nasceu no aparelho dela
  s_dela := pg_temp.sessao(v_wa, now() - interval '1 year');
  PERFORM pg_temp.apresenta(v_wa, s_dela, dela);
  IF NOT pg_temp.provado(v_wa, dela) THEN RAISE EXCEPTION 'o aparelho em que a conta nasceu não ficou provado'; END IF;
  PERFORM pg_temp.quer('aparelho dela', pg_temp.ve(v_wa, s_dela), tudo);

  -- ── o ataque: entra na mesma conta, antes e depois de apresentar o aparelho
  s_dele := pg_temp.sessao(v_wa, now() - interval '1 hour');
  PERFORM pg_temp.quer('ATAQUE: herdou, aparelho não apresentado', pg_temp.ve(v_wa, s_dele), nada);
  PERFORM pg_temp.apresenta(v_wa, s_dele, dele);
  IF pg_temp.provado(v_wa, dele) THEN RAISE EXCEPTION 'ATAQUE: aparelho de quem herdou ficou provado'; END IF;
  PERFORM pg_temp.quer('ATAQUE: herdou', pg_temp.ve(v_wa, s_dele), nada);
  -- token sem sessão, com sessão que não existe, alheia ou torta
  FOREACH s IN ARRAY ARRAY[NULL, gen_random_uuid()::text, pg_temp.sessao(v_mail), 'x', ''' or true'] LOOP
    PERFORM pg_temp.quer('ATAQUE: sessão ' || coalesce(s, 'ausente'), pg_temp.ve(v_wa, s), nada);
  END LOOP;
  -- nem muda o que já existia, marcado por ela ou pela equipe
  FOREACH v_c IN ARRAY ARRAY[v_marcou, v_equipe] LOOP
    PERFORM pg_temp.quer('ATAQUE: cancela o que não vê', pg_temp.como(v_wa, s_dele, format('SELECT public.cancel_appointment(%L, NULL)::text', v_c)), '(f,%');
    IF (SELECT status FROM public.appointments WHERE id = v_c) <> 'confirmed' THEN RAISE EXCEPTION 'ATAQUE: cancelou'; END IF;
  END LOOP;
  -- não se prova apresentando o mesmo segredo outra vez, nem com muitos; e não tira o dela da lista
  FOR v_n IN 1..25 LOOP PERFORM pg_temp.apresenta(v_wa, s_dele, lpad(to_hex(v_n), 64, '0')); END LOOP;
  PERFORM pg_temp.apresenta(v_wa, s_dele, dele);
  IF NOT coalesce(pg_temp.provado(v_wa, dela), false) THEN RAISE EXCEPTION 'ATAQUE: segredos inventados tiraram o aparelho dela'; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_aparelhos WHERE user_id = v_wa AND provado_em IS NOT NULL AND segredo_hash <> encode(sha256(convert_to(dela, 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'ATAQUE: insistir provou um aparelho';
  END IF;
  PERFORM pg_temp.quer('ATAQUE: depois de insistir', pg_temp.ve(v_wa, s_dele), nada);
  -- uma segunda sessão dele, noutro aparelho, também não
  s := pg_temp.sessao(v_wa, now() - interval '10 minutes');
  PERFORM pg_temp.apresenta(v_wa, s, outro);
  PERFORM pg_temp.quer('ATAQUE: segundo aparelho', pg_temp.ve(v_wa, s), nada);

  -- ── ele usa a conta: vê o que criou, e também quando entra de novo no mesmo aparelho
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, now() + interval '6 days', now() + interval '6 days 1 hour', 'confirmed', v_wa, 'DELE', now() - interval '30 minutes') RETURNING id INTO v_novo;
  SET LOCAL session_replication_role = origin;
  DELETE FROM private.brizu_aparelhos WHERE user_id = v_wa AND segredo_hash <> encode(sha256(convert_to(dela, 'UTF8')), 'hex');
  s_dele := pg_temp.sessao(v_wa, now() - interval '1 hour');
  PERFORM pg_temp.apresenta(v_wa, s_dele, dele);
  PERFORM pg_temp.quer('herdou e marcou', pg_temp.ve(v_wa, s_dele), 'cadastro=- pontos=- extrato=- horarios=DELE');
  s_volta := pg_temp.sessao(v_wa);
  PERFORM pg_temp.quer('entrou de novo, ainda sem apresentar', pg_temp.ve(v_wa, s_volta), nada);
  PERFORM pg_temp.apresenta(v_wa, s_volta, dele);
  PERFORM pg_temp.quer('entrou de novo no mesmo aparelho', pg_temp.ve(v_wa, s_volta), 'cadastro=- pontos=- extrato=- horarios=DELE');
  -- o que ele marcou, ele muda
  PERFORM pg_temp.quer('muda o que marcou', coalesce(pg_temp.como(v_wa, s_dele, format('SELECT public.brizu_horario_mostra(%L)::text', v_novo)), ''), 'true');
  UPDATE public.appointments SET atendido_nome = 'DELE' WHERE id = v_novo;
  -- e ela continua vendo tudo, inclusive entrando de novo no aparelho dela
  s := pg_temp.sessao(v_wa);
  PERFORM pg_temp.apresenta(v_wa, s, dela);
  PERFORM pg_temp.quer('ela de novo', pg_temp.ve(v_wa, s), 'cadastro=ANTIGA pontos=77 extrato=antes horarios=DELE,ELA MARCOU,EQUIPE MARCOU');
  -- a sessão não troca de aparelho: o segredo dela, sozinho, não abre uma sessão já ligada ao dele
  PERFORM pg_temp.apresenta(v_wa, s_dele, dela);
  PERFORM pg_temp.quer('sessão ligada não troca de aparelho', pg_temp.ve(v_wa, s_dele), 'cadastro=- pontos=- extrato=- horarios=DELE');

  -- ── só aparelho provado responde pelo número
  IF public.brizu_liberar_pelo_numero(v_wa, dele, 'email') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: e-mail com o aparelho dela em uso'; END IF;
  INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em)
  VALUES (v_wa, 'email', encode(sha256(convert_to(dele, 'UTF8')), 'hex'), now() + interval '7 days');
  PERFORM pg_temp.apresenta(v_wa, pg_temp.sessao(v_wa, now() - interval '2 hours'), outro);
  IF private.brizu_responde_pelo_numero(v_wa, outro) IS NOT FALSE THEN RAISE EXCEPTION 'ATAQUE: dois aparelhos de quem herdou se avalizam'; END IF;
  IF private.brizu_responde_pelo_numero(v_wa, dela) IS NOT TRUE THEN RAISE EXCEPTION 'o aparelho dela não responde'; END IF;

  -- ── o primeiro e-mail
  -- de quem herdou, depois da espera: a conta continua com o corte, também para quem entra depois com a senha
  BEGIN
    UPDATE private.brizu_pedidos_do_numero SET libera_em = now(), liberacao_ate = now() + interval '5 minutes' WHERE user_id = v_wa;
    UPDATE auth.users SET email = 'dele-3479@teste.invalid' WHERE id = v_wa;
    PERFORM pg_temp.quer('ATAQUE: pôs e-mail', pg_temp.ve(v_wa, s_dele), 'cadastro=- pontos=- extrato=- horarios=DELE');
    s := pg_temp.sessao(v_wa, clock_timestamp() + interval '1 second');
    PERFORM pg_temp.apresenta(v_wa, s, dele);
    PERFORM pg_temp.quer('ATAQUE: entrou com a senha nova', pg_temp.ve(v_wa, s), 'cadastro=- pontos=- extrato=- horarios=DELE');
    PERFORM pg_temp.quer('o aparelho dela não perdeu nada', pg_temp.ve(v_wa, s_dela), 'cadastro=ANTIGA %EQUIPE MARCOU');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  -- dela: quem entra depois passou pelo e-mail ou pela senha. A sessão dele, aberta antes, cai na hora (20261124003538), e o aparelho dele não basta
  BEGIN
    DELETE FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa;
    IF public.brizu_liberar_pelo_numero(v_wa, dela, 'email') IS NOT NULL THEN RAISE EXCEPTION 'o aparelho dela esperou'; END IF;
    UPDATE auth.users SET email = 'dela-3479@teste.invalid' WHERE id = v_wa;
    PERFORM pg_temp.quer('ATAQUE: ela pôs e-mail, ele já estava dentro', pg_temp.ve(v_wa, s_dele), 'cadastro=- pontos=- extrato=- horarios=-');
    PERFORM pg_temp.quer('ATAQUE: o aparelho dele entra só com o código', public.brizu_entrada_whatsapp('5511933347901', dele, gen_random_uuid(), 'h') ->> 'situacao', 'confirma');
    PERFORM pg_temp.quer('o dela entra', public.brizu_entrada_whatsapp('5511933347901', dela, gen_random_uuid(), 'h') ->> 'situacao', 'abre');
    s := pg_temp.sessao(v_wa, clock_timestamp() + interval '1 second');
    PERFORM pg_temp.quer('entrou depois do e-mail', pg_temp.ve(v_wa, s), 'cadastro=ANTIGA %EQUIPE MARCOU');
    PERFORM pg_temp.apresenta(v_wa, s, repeat('e', 64));
    IF NOT pg_temp.provado(v_wa, repeat('e', 64)) THEN RAISE EXCEPTION 'entrou pelo e-mail e o aparelho não ficou provado'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- ── conta que já existia no dia da migração: a sessão aberta antes vê tudo; a de depois, não
  INSERT INTO private.brizu_contas_por_aparelho (user_id, livre_ate) VALUES (v_wa, now() - interval '30 minutes')
    ON CONFLICT (user_id) DO UPDATE SET livre_ate = EXCLUDED.livre_ate, livre_desde = NULL;
  PERFORM pg_temp.quer('sessão de antes da migração', pg_temp.ve(v_wa, pg_temp.sessao(v_wa, now() - interval '40 minutes')), 'cadastro=ANTIGA %');
  PERFORM pg_temp.quer('sessão de depois da migração', pg_temp.ve(v_wa, pg_temp.sessao(v_wa)), nada);

  -- ── quem não muda: conta com e-mail, sem sessão no token; a equipe inteira; o estranho; o servidor
  PERFORM pg_temp.quer('cliente com e-mail', pg_temp.ve(v_mail, NULL), 'cadastro=COM EMAIL %horarios=COM EMAIL');
  FOREACH v_c IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec] LOOP
    PERFORM pg_temp.quer('equipe ' || v_c, pg_temp.ve(v_c, NULL), 'cadastro=ANTIGA,COM EMAIL %horarios=COM EMAIL,DELE,ELA MARCOU,EQUIPE MARCOU');
  END LOOP;
  PERFORM pg_temp.quer('profissional', pg_temp.ve(v_prof, NULL), '%horarios=COM EMAIL,DELE,ELA MARCOU,EQUIPE MARCOU');
  PERFORM pg_temp.quer('estranho', pg_temp.ve(v_estranho, NULL), nada);
  FOREACH v_c IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_ger, v_rec, v_prof, v_mail, v_estranho] LOOP
    PERFORM pg_temp.quer('sem corte', pg_temp.como(v_c, NULL, 'SELECT public.brizu_sessao_ve_desde()::text'), '-infinity');
  END LOOP;
  IF public.brizu_sessao_ve_desde() <> '-infinity' THEN RAISE EXCEPTION 'o servidor perdeu leitura'; END IF;
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_equipe;
  IF (SELECT status FROM public.appointments WHERE id = v_equipe) <> 'canceled' THEN RAISE EXCEPTION 'o servidor não muda o horário'; END IF;

  -- o fim da conta leva tudo
  DELETE FROM auth.users WHERE id = v_wa;
  IF EXISTS (SELECT 1 FROM private.brizu_sessoes_do_aparelho WHERE user_id = v_wa) OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho WHERE user_id = v_wa) THEN
    RAISE EXCEPTION 'sobrou registro da conta apagada';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_sessao_ve_desde()', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.brizu_sessoes_do_aparelho', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_contas_por_aparelho', 'SELECT') THEN
    RAISE EXCEPTION 'o corte ficou aberto à API';
  END IF;
END $$;

SELECT 'ok: aparelho a confirmar' AS resultado;
ROLLBACK;
