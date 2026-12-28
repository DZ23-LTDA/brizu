-- Cupom não fiscal (migração 20261124003609): um corpo de dados, duas portas.
--   * equipe: dona, sócia, administradora e gerente, qualquer dia; recepção, só a comanda fechada no dia; profissional
--     (do atendimento ou não), ex-membro, outra loja, cliente, estranho, suporte da plataforma e visitante, nada;
--   * cliente: só a conta que fez o agendamento; quem herdou o número e a equipe não passam por essa porta;
--   * conta só de WhatsApp: no aparelho de quem herdou o número o recibo antigo não abre (brizu_sessao_ve, 003479);
--   * o cupom da equipe leva só o primeiro nome do cliente; o do cliente não leva nome;
--   * comanda aberta não tem cupom; o corpo único não é executável por nenhum papel da API.
-- Cada leitura entra com a identidade da pessoa do zero (papel e token) e volta antes da próxima.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;

CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, coalesce(_esperado, 'nulo'), coalesce(_veio, 'nulo');
  END IF;
END $f$;

-- roda uma consulta de um valor só em nome de alguém (nulo = visitante); o erro volta como SQLSTATE
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    IF _quem IS NULL THEN
      PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
      EXECUTE 'SET LOCAL ROLE anon';
    ELSE
      PERFORM set_config('request.jwt.claims',
        json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE;
  END;
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.equipe(_quem text, _comanda text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT public.brizu_cupom_da_comanda(%L)::text', pg_temp.id(_comanda)))::jsonb
$f$;
-- "le", "nada" ou o SQLSTATE da recusa
CREATE FUNCTION pg_temp.porta(_quem text, _sql text) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN r.v IS NULL THEN 'nada' WHEN r.v LIKE '{%' THEN 'le' ELSE r.v END
    FROM (SELECT pg_temp.tenta(_quem, _sql) AS v) r
$f$;

DO $$
DECLARE
  v_loja uuid; v_loja2 uuid; v uuid; q text; v_ficha uuid; v_prof uuid; v_outro_prof uuid;
  v_ag uuid; v_ag_aberta uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'outro_profissional',
                           'ex_membro', 'dona2', 'cliente', 'herdou', 'estranho', 'suporte'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at)
    VALUES (pg_temp.id(q), 'prova-cupom-' || pg_temp.id(q) || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shops (owner_id, name, slug, plan_status, timezone, ramos, legal_name, cnpj)
  VALUES (pg_temp.id('dona'), 'Prova Cupom', 'prova-cupom-' || replace(pg_temp.id('dona')::text, '-', ''), 'canceled',
          'America/Sao_Paulo', '{barbearia}', 'Prova Cupom Ltda', '11222333000181') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, plan_status, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Outra Loja', 'prova-cupom-' || replace(pg_temp.id('dona2')::text, '-', ''), 'canceled',
          'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
  INSERT INTO ids VALUES ('loja', v_loja);
  -- o ex-membro foi recepção e saiu: não tem linha nenhuma
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
         (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
         (v_loja, pg_temp.id('profissional'), 'professional'),
         (v_loja, pg_temp.id('outro_profissional'), 'professional'), (v_loja2, pg_temp.id('dona2'), 'owner');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('suporte'), 'super_admin') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active)
  VALUES (v_loja, 'Ana', pg_temp.id('profissional'), true) RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, user_id, active)
  VALUES (v_loja, 'Bia', pg_temp.id('outro_profissional'), true) RETURNING id INTO v_outro_prof;
  -- a ficha está ligada à conta de quem herdou o número; quem agendou foi a conta "cliente"
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_loja, 'Maria das Dores Prova', '11900000041', pg_temp.id('herdou'), pg_temp.id('herdou'))
  RETURNING id INTO v_ficha;
  INSERT INTO ids VALUES ('ficha', v_ficha);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, gen_random_uuid(), v_ficha, now() - interval '2 hours', now() - interval '1 hour',
          'completed', 80, pg_temp.id('cliente')) RETURNING id INTO v_ag;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, gen_random_uuid(), v_ficha, now() + interval '1 hour', now() + interval '2 hours',
          'confirmed', 80, pg_temp.id('cliente')) RETURNING id INTO v_ag_aberta;
  INSERT INTO ids VALUES ('atendimento', v_ag), ('atendimento_aberto', v_ag_aberta);

  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, status, payment_method,
                               total_cents, discount_cents, pago_online_cents, closed_at)
  VALUES (v_loja, v_ag, v_ficha, v_prof, 'closed', 'pix', 7000, 1000, 0, now()) RETURNING id INTO v;
  INSERT INTO ids VALUES ('de_hoje', v);
  -- o último minuto de ontem no relógio do estabelecimento
  INSERT INTO public.comandas (shop_id, client_id, professional_id, status, payment_method, total_cents, closed_at)
  VALUES (v_loja, v_ficha, v_prof, 'closed', 'cash', 5000,
          public.brizu_inicio_do_dia_da_loja(v_loja) - interval '1 minute') RETURNING id INTO v;
  INSERT INTO ids VALUES ('de_ontem', v);
  -- as bordas da janela da recepção: o primeiro instante de hoje entra; data à frente do relógio não
  INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
  VALUES (v_loja, v_ficha, 'closed', 100, public.brizu_inicio_do_dia_da_loja(v_loja)) RETURNING id INTO v;
  INSERT INTO ids VALUES ('no_inicio', v);
  INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
  VALUES (v_loja, v_ficha, 'closed', 100, now() + interval '1 day') RETURNING id INTO v;
  INSERT INTO ids VALUES ('no_futuro', v);
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, total_cents)
  VALUES (v_loja, v_ag_aberta, v_ficha, 'open', 8000) RETURNING id INTO v;
  INSERT INTO ids VALUES ('aberta', v);
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('de_hoje'), v_loja, 'service', 'Corte', 4000, 2, 8000);
  SET LOCAL session_replication_role = origin;
END $$;

DO $$
DECLARE q text; j jsonb; v_cliente jsonb; v_sql_cliente text; v_sql_equipe text;
BEGIN
  v_sql_cliente := format('SELECT public.brizu_meu_recibo(%L)::text', pg_temp.id('atendimento'));

  -- quem gerencia lê a de hoje e a de ontem
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente'] LOOP
    PERFORM pg_temp.igual(q || ' lê a de hoje', (pg_temp.equipe(q, 'de_hoje') -> 'comanda' ->> 'total_cents'), '7000');
    PERFORM pg_temp.igual(q || ' lê a de ontem', (pg_temp.equipe(q, 'de_ontem') -> 'comanda' ->> 'total_cents'), '5000');
  END LOOP;
  PERFORM pg_temp.igual('recepção lê a de hoje', (pg_temp.equipe('recepcao', 'de_hoje') -> 'comanda' ->> 'total_cents'), '7000');
  PERFORM pg_temp.igual('recepção não lê a de ontem', pg_temp.equipe('recepcao', 'de_ontem')::text, NULL);
  PERFORM pg_temp.igual('recepção lê a do primeiro instante de hoje',
    (pg_temp.equipe('recepcao', 'no_inicio') -> 'comanda' ->> 'total_cents'), '100');
  PERFORM pg_temp.igual('recepção não lê a de data futura', pg_temp.equipe('recepcao', 'no_futuro')::text, NULL);
  -- o resto não lê nem a de hoje
  FOREACH q IN ARRAY ARRAY['profissional', 'outro_profissional', 'ex_membro', 'dona2', 'cliente', 'herdou',
                           'estranho', 'suporte'] LOOP
    PERFORM pg_temp.igual(q || ' não tem a porta da equipe', pg_temp.equipe(q, 'de_hoje')::text, NULL);
  END LOOP;
  v_sql_equipe := format('SELECT public.brizu_cupom_da_comanda(%L)::text', pg_temp.id('de_hoje'));
  PERFORM pg_temp.igual('visitante na porta da equipe', pg_temp.porta(NULL, v_sql_equipe), '42501');
  FOREACH q IN ARRAY ARRAY['dona', 'recepcao'] LOOP
    PERFORM pg_temp.igual(q || ': comanda aberta não tem cupom', pg_temp.equipe(q, 'aberta')::text, NULL);
  END LOOP;

  -- porta do cliente
  PERFORM pg_temp.igual('o cliente que agendou lê', pg_temp.porta('cliente', v_sql_cliente), 'le');
  FOREACH q IN ARRAY ARRAY['herdou', 'estranho', 'dona', 'recepcao', 'profissional', 'ex_membro', 'suporte'] LOOP
    PERFORM pg_temp.igual(q || ' não tem a porta do cliente', pg_temp.porta(q, v_sql_cliente), 'nada');
  END LOOP;
  PERFORM pg_temp.igual('visitante na porta do cliente', pg_temp.porta(NULL, v_sql_cliente), '42501');
  PERFORM pg_temp.igual('atendimento com comanda aberta: nada',
    pg_temp.porta('cliente', format('SELECT public.brizu_meu_recibo(%L)::text', pg_temp.id('atendimento_aberto'))), 'nada');

  -- o mesmo corpo nas duas portas: só o nome do cliente difere
  j := pg_temp.equipe('dona', 'de_hoje');
  v_cliente := pg_temp.tenta('cliente', v_sql_cliente)::jsonb;
  PERFORM pg_temp.igual('mesmos dados nas duas portas', (j - 'cliente')::text, v_cliente::text);
  PERFORM pg_temp.igual('só o primeiro nome', j ->> 'cliente', 'Maria');
  PERFORM pg_temp.igual('o cliente não recebe nome', (v_cliente ? 'cliente')::text, 'false');
  PERFORM pg_temp.igual('preço de cada', j -> 'itens' -> 0 ->> 'unit_price_cents', '4000');
  PERFORM pg_temp.igual('quem atendeu', j -> 'comanda' ->> 'profissional', 'Ana');
  PERFORM pg_temp.igual('nada de telefone', (j::text LIKE '%11900000041%')::text, 'false');

  -- paridade com as funções que o app anterior usa
  PERFORM pg_temp.igual('mesmo emitente de antes',
    jsonb_build_object('estabelecimento', j -> 'estabelecimento', 'razao_social', j -> 'razao_social', 'cnpj', j -> 'cnpj')::text,
    pg_temp.tenta('dona', format('SELECT public.brizu_emitente_da_comanda(%L)::text', pg_temp.id('de_hoje'))));
  PERFORM pg_temp.igual('mesmo pacote de antes', (j ->> 'pacote'),
    pg_temp.tenta('dona', format('SELECT public.brizu_sessao_da_comanda(%L)::text', pg_temp.id('de_hoje'))));
END $$;

-- nome que é telefone ou traz CPF no meio não vai para o papel; CPF no fim é cortado
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
      ('11 90000-0041', NULL::text),
      ('+55 11 90000-0041', NULL),
      ('Joana 123.456.789-09', 'Joana'),
      ('123.456.789-09 Joana', NULL),
      ('  Zé   da Silva ', 'Zé')) AS t(nome, esperado)
  LOOP
    UPDATE public.clients SET name = c.nome WHERE id = pg_temp.id('ficha');
    PERFORM pg_temp.igual('primeiro nome de "' || c.nome || '"',
      pg_temp.equipe('dona', 'de_hoje') ->> 'cliente', c.esperado);
  END LOOP;
END $$;

-- conta só de WhatsApp cujo número trocou de dono: é a MESMA conta que agendou, em outro aparelho
CREATE FUNCTION pg_temp.na_sessao(_sessao uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id('wa'), 'role', 'authenticated', 'session_id', _sessao)::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_wa constant uuid := gen_random_uuid();
  s_dela constant uuid := gen_random_uuid();
  s_dele constant uuid := gen_random_uuid();
  v_loja uuid; v_ficha uuid; v_ag uuid; v_sql text;
BEGIN
  SELECT id INTO v_loja FROM ids WHERE nome = 'loja';
  INSERT INTO ids VALUES ('wa', v_wa);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at)
  VALUES (v_wa, 'wa_5511933300537@dz23.local', now(), '5511933300537', now(), now() - interval '1 year');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at)
  VALUES (v_loja, 'Ela', '11933300537', v_wa, now() - interval '200 days') RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por, created_at)
  VALUES (v_loja, gen_random_uuid(), gen_random_uuid(), v_ficha, now() - interval '30 hours',
          now() - interval '29 hours', 'completed', 80, v_wa, now() - interval '2 days') RETURNING id INTO v_ag;
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, payment_method, total_cents, closed_at)
  VALUES (v_loja, v_ag, v_ficha, 'closed', 'pix', 8000, now() - interval '1 day');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (s_dela, v_wa, now() - interval '1 year', now(), 'aal1'), (s_dele, v_wa, now() - interval '1 hour', now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.na_sessao(s_dela, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', repeat('a', 64)));
  PERFORM pg_temp.na_sessao(s_dele, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', repeat('b', 64)));

  -- sem os dois aparelhos registrados, o "não lê" abaixo passaria à toa
  PERFORM pg_temp.igual('os dois aparelhos se apresentaram',
    (SELECT count(*)::text FROM private.brizu_sessoes_do_aparelho WHERE session_id IN (s_dela, s_dele)), '2');

  v_sql := format('SELECT (public.brizu_meu_recibo(%L) IS NOT NULL)::text', v_ag);
  PERFORM pg_temp.igual('no aparelho dela o recibo abre', pg_temp.na_sessao(s_dela, v_sql), 'true');
  PERFORM pg_temp.igual('quem herdou o número não lê o recibo antigo', pg_temp.na_sessao(s_dele, v_sql), 'false');
END $$;

DO $$
DECLARE p text;
BEGIN
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.igual(p || ' não executa o corpo único',
      has_function_privilege(p, 'private.brizu_cupom_dados(uuid)', 'EXECUTE')::text, 'false');
  END LOOP;
  PERFORM pg_temp.igual('anon não executa a porta da equipe',
    has_function_privilege('anon', 'public.brizu_cupom_da_comanda(uuid)', 'EXECUTE')::text, 'false');
END $$;

ROLLBACK;
