-- O prazo para aceitar os termos (20261124003533), pela API de verdade (roda como supabase_admin; ver scripts/test-db-local.mjs).
--
-- Prova:
--   * com a versão 1, que não traz a cláusula da contestação, ninguém tem prazo e nenhuma venda para;
--   * com a cláusula, os 30 dias correm da versão, do estabelecimento novo ou da dona nova, o que vier por último; outra versão no meio
--     não recomeça o prazo de quem nunca aceitou, e dá 30 dias a quem tinha aceitado a anterior;
--   * vencido: o horário é marcado, sem ficar preso à espera de pagamento; o aceite libera na hora, e só o da dona;
--   * vencido, continuam: estorno, contestação, falta em cobrança, comanda e exportação. Só três funções do banco consultam a regra;
--   * cada papel vê o que é dele: dona, sócia, administração, gerência e recepção veem o prazo; profissional, cliente e estranha, não;
--   * um e-mail 7 dias antes e um no dia, uma vez cada; o aceite e a troca de dona tiram da fila o que não saiu.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- a chamada como a pessoa, pela porta da API. Devolve o valor ou {"erro": ...}
CREATE FUNCTION pg_temp.como(_nome text, _sql text, _aal text DEFAULT 'aal1') RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
  v_claims constant text := json_build_object('sub', pg_temp.id(_nome), 'role', 'authenticated', 'session_id', pg_temp.id('s:' || _nome), 'aal', _aal,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch FROM clock_timestamp())::bigint - 60)))::text;
BEGIN
  PERFORM set_config('request.jwt.claims', v_claims, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.servidor(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'erro: ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.conta(_nome text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_id constant uuid := gen_random_uuid(); v_sessao constant uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password, created_at)
  VALUES (v_id, _nome || '-3533-' || v_id || '@teste.invalid', now(), 'x', now());
  INSERT INTO public.profiles (id, full_name) VALUES (v_id, _nome) ON CONFLICT (id) DO NOTHING;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_sessao, v_id, now(), now(), CASE _nome WHEN 'plat' THEN 'aal2' ELSE 'aal1' END::auth.aal_level);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v_id), ('s:' || _nome, v_sessao);
END $f$;
-- versões e datas são imutáveis: só o teste, com os gatilhos desligados, anda com o relógio
CREATE FUNCTION pg_temp.versao(_numero integer, _ha interval, _clausula boolean, _exige boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brizu_termos_versoes (numero, vale_desde, resumo, texto, exige_novo_aceite, clausula_contestacao)
  VALUES (_numero, now() - _ha, 'Versão de prova.', repeat('Texto de prova dos termos. ', 12), _exige, _clausula)
  ON CONFLICT (numero) DO UPDATE SET vale_desde = EXCLUDED.vale_desde, clausula_contestacao = EXCLUDED.clausula_contestacao, exige_novo_aceite = EXCLUDED.exige_novo_aceite;
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.sem_versao(_numero integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM private.brizu_termos_aceites WHERE versao >= _numero;
  DELETE FROM public.brizu_termos_versoes WHERE numero >= _numero;
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.aceita(_nome text, _versao integer, _loja text DEFAULT 'loja') RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(pg_temp.como(_nome, format('WITH a AS (SELECT public.brizu_aceitar_termos(%L, ''versao_nova'', %L)) SELECT to_jsonb(count(*)) FROM a', _versao, pg_temp.id(_loja))) ->> 'erro', 'ok');
$f$;
CREATE FUNCTION pg_temp.liberada(_loja text DEFAULT 'loja') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT public.brizu_venda_online_liberada(%L)', pg_temp.id(_loja)));
$f$;
-- em quantos dias a venda para (negativo: já parou)
CREATE FUNCTION pg_temp.dias(_loja text DEFAULT 'loja') RETURNS numeric LANGUAGE sql AS $f$
  SELECT round(extract(epoch FROM private.brizu_termos_prazo(pg_temp.id(_loja)) - now()) / 86400, 1);
$f$;

DO $$
DECLARE v_loja uuid; v_nome text;
BEGIN
  FOREACH v_nome IN ARRAY ARRAY['dona', 'socia', 'adm', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranha', 'plat'] LOOP
    PERFORM pg_temp.conta(v_nome);
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3533', 'prova-3533-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  -- a dona já é dona, mesmo com os gatilhos que registram a troca
  PERFORM pg_temp.confere((SELECT desde = now() FROM private.brizu_termos_dona_desde WHERE shop_id = v_loja), 'o estabelecimento novo não guardou desde quando é da dona');
  SET LOCAL session_replication_role = replica;
  UPDATE private.brizu_termos_dona_desde SET desde = now() - interval '400 days' WHERE shop_id = v_loja;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plat'), 'super_admin');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('adm'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
         (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional') ON CONFLICT DO NOTHING;
  INSERT INTO public.tenant_payment_accounts (shop_id, stripe_connected_account_id, stripe_status, card_enabled, pix_enabled, policy_type)
  VALUES (v_loja, 'acct_prova_3533', 'ACTIVE', true, true, 'FULL')
  ON CONFLICT (shop_id) DO UPDATE SET stripe_connected_account_id = 'acct_prova_3533', stripe_status = 'ACTIVE', card_enabled = true, pix_enabled = true, policy_type = 'FULL';
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. quem pode chamar o quê
DO $$
BEGIN
  PERFORM pg_temp.confere(has_function_privilege('service_role', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE'), f || ' não é só do servidor')
    FROM unnest(ARRAY['public.brizu_venda_online_liberada(uuid)', 'public.brizu_avisar_prazo_dos_termos()']) AS f;
  PERFORM pg_temp.confere(has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('anon', f, 'EXECUTE'), f || ' não é só de quem entrou')
    FROM unnest(ARRAY['public.brizu_termos_da_loja(uuid)', 'public.brizu_termos_situacao(integer)']) AS f;
  PERFORM pg_temp.confere(NOT has_table_privilege(p, t, 'SELECT') AND NOT has_table_privilege(p, t, 'INSERT'), p || ' alcança ' || t)
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS p, unnest(ARRAY['private.brizu_termos_dona_desde', 'private.brizu_termos_avisos']) AS t;
END $$;

-- 2. o prazo
DO $$
DECLARE v_j jsonb; v_outra uuid;
BEGIN
  PERFORM pg_temp.confere(pg_temp.dias() IS NULL AND pg_temp.liberada() = 'true', 'a versão 1 deu prazo a quem não aceitou');
  PERFORM pg_temp.confere(pg_temp.servidor('SELECT public.brizu_venda_online_liberada(NULL)') = 'false'
    AND pg_temp.servidor(format('SELECT public.brizu_venda_online_liberada(%L)', gen_random_uuid())) = 'false', 'estabelecimento que não existe vende');

  -- publicada e ainda não em vigor: não corre
  PERFORM pg_temp.versao(2, interval '-5 days', true);
  PERFORM pg_temp.confere(pg_temp.dias() IS NULL, 'versão que ainda não vale já deu prazo');
  PERFORM pg_temp.versao(2, interval '10 days', true);
  PERFORM pg_temp.confere(pg_temp.dias() = 20 AND pg_temp.liberada() = 'true', 'dez dias depois, o prazo é ' || pg_temp.dias());
  -- outra versão no meio não recomeça o prazo de quem nunca aceitou
  PERFORM pg_temp.versao(3, interval '1 day', true);
  PERFORM pg_temp.confere(pg_temp.dias() = 20, 'a versão seguinte recomeçou o prazo: ' || pg_temp.dias());
  -- quem tinha aceitado a anterior ganha 30 dias da nova
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela) VALUES (pg_temp.id('dona'), 2, pg_temp.id('loja'), 'versao_nova');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.dias() = 29, 'quem aceitou a anterior não ganhou 30 dias: ' || pg_temp.dias());
  -- a versão em vigor sem a cláusula encerra a cobrança do aceite; a cláusula que volta conta do zero
  PERFORM pg_temp.versao(3, interval '20 days', false);
  PERFORM pg_temp.confere(pg_temp.dias() IS NULL, 'versão sem a cláusula manteve o prazo');
  PERFORM pg_temp.versao(4, interval '2 days', true);
  PERFORM pg_temp.confere(pg_temp.dias() = 28, 'a cláusula que voltou não contou do zero: ' || pg_temp.dias());
  PERFORM pg_temp.sem_versao(3);

  -- estabelecimento novo e dona nova: os dias correm dela
  PERFORM pg_temp.sem_versao(2);
  PERFORM pg_temp.versao(2, interval '90 days', true);
  PERFORM pg_temp.confere(pg_temp.dias() = -60 AND pg_temp.liberada() = 'false', 'prazo vencido não parou a venda: ' || pg_temp.dias());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('estranha'), 'Prova 3533 B', 'prova-3533-b-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_outra;
  INSERT INTO ids VALUES ('outra', v_outra);
  PERFORM pg_temp.confere(pg_temp.dias('outra') = 30 AND pg_temp.liberada('outra') = 'true', 'estabelecimento novo não teve 30 dias: ' || pg_temp.dias('outra'));
  SET LOCAL session_replication_role = replica;
  UPDATE private.brizu_termos_dona_desde SET desde = now() - interval '50 days' WHERE shop_id = v_outra;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.liberada('outra') = 'false', 'a venda da outra não parou');
  -- mexer em outra coisa, ou regravar a mesma dona, não dá prazo novo
  UPDATE public.shops SET name = 'Prova 3533 C', owner_id = owner_id WHERE id = v_outra;
  PERFORM pg_temp.confere(pg_temp.liberada('outra') = 'false', 'ATAQUE: regravar a mesma dona recomeçou o prazo');
  UPDATE public.shops SET owner_id = pg_temp.id('socia') WHERE id = v_outra;
  PERFORM pg_temp.confere(pg_temp.dias('outra') = 30, 'a dona nova não teve 30 dias: ' || coalesce(pg_temp.dias('outra')::text, 'nulo'));
END $$;

-- 3. cada papel vê o que é dele, com o prazo vencido
DO $$
DECLARE v_j jsonb; v_nome text; v_sql constant text := format('SELECT public.brizu_termos_da_loja(%L)', pg_temp.id('loja'));
BEGIN
  FOREACH v_nome IN ARRAY ARRAY['dona', 'socia', 'adm', 'gerente', 'recepcao'] LOOP
    v_j := pg_temp.como(v_nome, v_sql);
    PERFORM pg_temp.confere((v_j ->> 'parada')::boolean AND (v_j ->> 'sou_a_dona')::boolean = (v_nome = 'dona'), v_nome || ' na tela de recebimentos: ' || coalesce(v_j::text, 'nulo'));
  END LOOP;
  FOREACH v_nome IN ARRAY ARRAY['profissional', 'cliente', 'estranha', 'plat'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(v_nome, v_sql) IS NULL, 'ATAQUE: ' || v_nome || ' vê o prazo do estabelecimento');
  END LOOP;
  -- entrar como: vê o que a tela mostra, e não é tratado como a dona que aceita
  INSERT INTO private.brizu_sessao_confirmada (session_id, user_id, meio) VALUES (pg_temp.id('s:dona'), pg_temp.id('dona'), 'suporte');
  PERFORM pg_temp.confere(NOT (pg_temp.como('dona', v_sql) ->> 'sou_a_dona')::boolean, 'ATAQUE: entrar como aparece como a dona');
  DELETE FROM private.brizu_sessao_confirmada WHERE session_id = pg_temp.id('s:dona');

  -- a faixa da dona traz a data; a de quem não vende online, não
  v_j := pg_temp.como('dona', 'SELECT public.brizu_meus_termos()');
  PERFORM pg_temp.confere((v_j -> 'faltam_lojas' -> 0 ->> 'venda_para_em')::timestamptz = private.brizu_termos_prazo(pg_temp.id('loja'))
    AND v_j -> 'faltam_lojas' -> 0 ->> 'fuso' = 'America/Sao_Paulo', 'a faixa da dona não traz a data: ' || v_j::text);
  SET LOCAL session_replication_role = replica;
  UPDATE public.tenant_payment_accounts SET policy_type = 'NONE' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  v_j := pg_temp.como('dona', 'SELECT public.brizu_meus_termos()');
  PERFORM pg_temp.confere(v_j -> 'faltam_lojas' -> 0 ->> 'venda_para_em' IS NULL AND jsonb_array_length(v_j -> 'faltam_lojas') = 1, 'quem não vende online viu a ameaça: ' || v_j::text);
  SET LOCAL session_replication_role = replica;
  UPDATE public.tenant_payment_accounts SET policy_type = 'FULL' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;

  -- a lista da plataforma
  FOREACH v_nome IN ARRAY ARRAY['dona', 'socia', 'cliente', 'estranha'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(v_nome, 'SELECT public.brizu_termos_situacao()', 'aal2') ->> 'erro' = 'forbidden', 'ATAQUE: ' || v_nome || ' vê a lista da plataforma');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.como('plat', 'SELECT public.brizu_termos_situacao()') ->> 'erro' = 'forbidden', 'ATAQUE: plataforma sem segundo fator vê a lista');
  v_j := pg_temp.como('plat', 'SELECT public.brizu_termos_situacao()', 'aal2');
  PERFORM pg_temp.confere((v_j ->> 'exigida')::integer = 2 AND (v_j ->> 'faltam')::integer >= 1 AND (v_j ->> 'paradas')::integer >= 1
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'estabelecimentos') e WHERE e ->> 'id' = pg_temp.id('loja')::text AND (e ->> 'vende_online')::boolean), 'a lista da plataforma: ' || left(v_j::text, 400));
  PERFORM pg_temp.confere(v_j::text NOT LIKE '%teste.invalid%' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'estabelecimentos') e WHERE e ? 'owner_id'), 'a lista traz dado pessoal da dona');
  PERFORM pg_temp.confere(pg_temp.como('plat', 'SELECT public.brizu_termos_situacao(100000)', 'aal2') -> 'estabelecimentos' = '[]'::jsonb
    AND NOT pg_temp.como('plat', 'SELECT public.brizu_termos_situacao(-1)', 'aal2') ? 'erro', 'página fora da lista');
END $$;

-- 4. com o prazo vencido, o dinheiro que já existe segue o caminho de sempre
DO $$
DECLARE v_cli uuid; v_prof uuid; v_serv uuid; v_ag uuid := gen_random_uuid(); v_ag2 uuid := gen_random_uuid(); v_ag3 uuid := gen_random_uuid(); v_pag uuid; v_pag2 uuid; v_est uuid; v_falta uuid; v_t text; v_j jsonb;
BEGIN
  PERFORM pg_temp.confere(pg_temp.liberada() = 'false', 'o preparo não está com o prazo vencido');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente Prova', '61900000033') RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Ana Prova') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja'), 'Corte Prova', 60, 30) RETURNING id INTO v_serv;
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 1000, 'open');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status) VALUES
    (v_ag, pg_temp.id('loja'), v_cli, v_prof, v_serv, now() - interval '3 hours', now() - interval '2 hours', 60, 'confirmed'),
    (v_ag2, pg_temp.id('loja'), v_cli, v_prof, v_serv, now() - interval '6 hours', now() - interval '5 hours', 60, 'confirmed'),
    (v_ag3, pg_temp.id('loja'), v_cli, v_prof, v_serv, now() - interval '9 hours', now() - interval '8 hours', 60, 'no_show');
  SET LOCAL session_replication_role = origin;

  -- devolver dinheiro
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), v_ag, v_cli, 6000, 0, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova3533a') RETURNING id INTO v_pag;
  v_t := pg_temp.servidor(format('SELECT id FROM public.brizu_reservar_estorno(%L, 6000, %L, %L, true)', v_pag, 'prova-3533-' || v_pag, pg_temp.id('dona')));
  PERFORM pg_temp.confere(v_t ~ '^[0-9a-f-]{36}$', 'vencido: não reservou o estorno: ' || coalesce(v_t, 'nulo'));
  v_est := v_t::uuid;
  v_t := pg_temp.servidor(format('SELECT public.brizu_aplicar_estorno(%L, %L, ''succeeded'', NULL, NULL, ''pi_prova3533a'')', v_est, 're_prova3533'));
  PERFORM pg_temp.confere((SELECT status = 'REFUNDED' AND refunded_cents = 6000 FROM public.customer_payments WHERE id = v_pag), 'vencido: não devolveu: ' || coalesce(v_t, 'nulo'));

  -- tratar contestação
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), v_ag2, v_cli, 6000, 0, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova3533b') RETURNING id INTO v_pag2;
  v_t := pg_temp.servidor('SELECT situacao FROM public.brizu_registrar_contestacao(''dp_prova3533'', ''pi_prova3533b'', NULL, 6000, ''needs_response'', now() + interval ''10 days'', now() - interval ''1 day'', clock_timestamp())');
  PERFORM pg_temp.confere(v_t = 'aberta' AND (SELECT status = 'CHARGEBACK' FROM public.customer_payments WHERE id = v_pag2), 'vencido: não registrou a contestação: ' || coalesce(v_t, 'nulo'));
  v_t := pg_temp.servidor('SELECT situacao FROM public.brizu_registrar_contestacao(''dp_prova3533'', ''pi_prova3533b'', NULL, 6000, ''won'', now() + interval ''10 days'', now() - interval ''1 day'', clock_timestamp())');
  PERFORM pg_temp.confere(v_t = 'ganha' AND (SELECT status = 'PAID' FROM public.customer_payments WHERE id = v_pag2), 'vencido: não encerrou a contestação: ' || coalesce(v_t, 'nulo'));

  -- receber a falta combinada: o servidor leva a falta para "em cobrança" e para "paga"
  INSERT INTO public.barber_no_show_events (shop_id, appointment_id, scheduled_at, client_id, professional_id, charge_status, service_value, charge_percent, charge_amount)
  VALUES (pg_temp.id('loja'), v_ag3, now() - interval '9 hours', v_cli, v_prof, 'failed', 60, 50, 30) RETURNING id INTO v_falta;
  v_t := pg_temp.servidor(format('UPDATE public.barber_no_show_events SET charge_status = ''pending'' WHERE id = %L RETURNING charge_status', v_falta));
  PERFORM pg_temp.confere(v_t = 'pending', 'vencido: a falta não entrou em cobrança: ' || coalesce(v_t, 'nulo'));
  v_t := pg_temp.servidor(format('UPDATE public.barber_no_show_events SET charge_status = ''paid'', stripe_payment_intent_id = ''pi_prova3533c'' WHERE id = %L RETURNING charge_status', v_falta));
  PERFORM pg_temp.confere(v_t = 'paid', 'vencido: a falta não foi recebida: ' || coalesce(v_t, 'nulo'));

  -- fechar a comanda e levar os dados embora
  v_j := pg_temp.como('recepcao', format('SELECT to_jsonb(r) FROM public.brizu_abrir_comanda_do_atendimento(%L, %L) r', pg_temp.id('loja'), v_ag2));
  PERFORM pg_temp.confere((v_j ->> 'ok')::boolean, 'vencido: não abriu a comanda: ' || v_j::text);
  v_j := pg_temp.como('recepcao', format('SELECT to_jsonb(r) FROM public.dz23_close_comanda(%L, %L, ''cash'', 0, NULL, NULL, 6000) r', pg_temp.id('loja'), v_j ->> 'comanda_id'));
  PERFORM pg_temp.confere((v_j ->> 'ok')::boolean, 'vencido: não fechou a comanda: ' || v_j::text);
  v_j := pg_temp.como('dona', format('SELECT public.brizu_exportar_clientes(%L, false)', pg_temp.id('loja')));
  PERFORM pg_temp.confere((v_j ->> 'quantidade')::integer = 1, 'vencido: não exportou: ' || v_j::text);

  -- e ninguém mais passou a consultar a regra: uma função nova que a use precisa ser decidida aqui
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.proname) INTO v_t
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prosrc LIKE '%brizu_venda_online_liberada%';
  PERFORM pg_temp.confere(v_t LIKE 'book_appointment_guest_com_reserva(%' AND v_t NOT LIKE '%), %', 'quem consulta a venda liberada: ' || coalesce(v_t, 'ninguém'));
  SELECT string_agg(p.proname, ',' ORDER BY p.proname) INTO v_t
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prosrc LIKE '%brizu_termos_prazo%';
  PERFORM pg_temp.confere(v_t = 'brizu_avisar_prazo_dos_termos,brizu_meus_termos,brizu_termos_da_loja,brizu_termos_situacao,brizu_venda_online_liberada', 'quem consulta o prazo: ' || coalesce(v_t, 'ninguém'));
END $$;

-- 5. só a dona libera, e na hora
DO $$
DECLARE v_nome text;
BEGIN
  FOREACH v_nome IN ARRAY ARRAY['socia', 'adm', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranha', 'plat'] LOOP
    PERFORM pg_temp.confere(pg_temp.aceita(v_nome, 2) LIKE '%só a dona%' AND pg_temp.liberada() = 'false', 'ATAQUE: ' || v_nome || ' liberou a venda');
  END LOOP;
  v_nome := pg_temp.aceita('dona', 2);
  PERFORM pg_temp.confere(v_nome = 'ok', 'a dona não conseguiu aceitar: ' || v_nome);
  PERFORM pg_temp.confere(pg_temp.liberada() = 'true' AND pg_temp.dias() IS NULL, 'o aceite da dona não liberou');
  PERFORM pg_temp.confere(NOT (pg_temp.como('gerente', format('SELECT public.brizu_termos_da_loja(%L)', pg_temp.id('loja'))) ->> 'parada')::boolean, 'a tela ainda diz que parou');
END $$;

-- 6. os e-mails: 7 dias antes e no dia, um de cada
CREATE FUNCTION pg_temp.fila() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(split_part(tipo, '.', 2) || ':' || estado || CASE user_id WHEN pg_temp.id('dona') THEN '' ELSE ':outra' END, ',' ORDER BY criado_em, tipo, estado), 'nada')
    FROM private.brizu_avisos_por_email WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
$f$;
CREATE FUNCTION pg_temp.avisa(_ha interval) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.versao(2, _ha, true);
  v := pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  IF v LIKE 'erro%' THEN RETURN v; END IF;
  RETURN pg_temp.fila();
END $f$;
DO $$
DECLARE v_t text; v_prazo timestamptz;
BEGIN
  PERFORM pg_temp.sem_versao(2);
  PERFORM pg_temp.confere(pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()') = '0', 'avisou sem versão com a cláusula');
  PERFORM pg_temp.confere(pg_temp.avisa(interval '22 days') = 'nada', 'avisou com 8 dias pela frente: ' || pg_temp.fila());
  PERFORM pg_temp.confere(pg_temp.avisa(interval '23 days') = 'venda_vai_parar:pendente', 'não avisou 7 dias antes: ' || pg_temp.fila());
  PERFORM pg_temp.confere(pg_temp.avisa(interval '23 days') = 'venda_vai_parar:pendente', 'avisou duas vezes: ' || pg_temp.fila());
  SELECT private.brizu_termos_prazo(pg_temp.id('loja')) INTO v_prazo;
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE dados ->> 'loja' = pg_temp.id('loja')::text
    AND dados ->> 'estabelecimento' = 'Prova 3533' AND dados ->> 'fuso' = 'America/Sao_Paulo' AND (dados ->> 'prazo')::timestamptz = v_prazo), 'o aviso não leva o que o texto precisa');

  -- aceitou no meio: o que já começou a sair termina; o que não saiu não sai, e o do dia não nasce
  UPDATE private.brizu_avisos_por_email SET primeira_tentativa_em = now() WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  PERFORM pg_temp.confere(pg_temp.aceita('dona', 2) = 'ok', 'a dona não aceitou');
  PERFORM pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  PERFORM pg_temp.confere(pg_temp.fila() = 'venda_vai_parar:pendente', 'o aceite mexeu no aviso em envio: ' || pg_temp.fila());
  UPDATE private.brizu_avisos_por_email SET primeira_tentativa_em = NULL WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  PERFORM pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  PERFORM pg_temp.confere(pg_temp.fila() = 'venda_vai_parar:desistido', 'o aviso sobreviveu ao aceite: ' || pg_temp.fila());
  PERFORM pg_temp.confere(pg_temp.avisa(interval '31 days') = 'venda_vai_parar:desistido', 'avisou que parou quem aceitou: ' || pg_temp.fila());

  -- não aceitou: no dia, o segundo; de novo, nada
  PERFORM pg_temp.sem_versao(2);
  DELETE FROM private.brizu_avisos_por_email WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  PERFORM pg_temp.confere(pg_temp.avisa(interval '30 days') = 'venda_parou:pendente', 'não avisou no dia: ' || pg_temp.fila());
  PERFORM pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  PERFORM pg_temp.confere(pg_temp.fila() = 'venda_parou:pendente', 'avisou o dia duas vezes: ' || pg_temp.fila());
  UPDATE private.brizu_avisos_por_email SET primeira_tentativa_em = now(), reservado_ate = now() + interval '5 minutes' WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  -- dona nova: prazo dela. O aviso da antiga não vai para a nova, nem é tentado de novo para a antiga
  UPDATE public.shops SET owner_id = pg_temp.id('socia') WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  PERFORM pg_temp.confere(pg_temp.fila() = 'venda_parou:pendente' AND pg_temp.liberada() = 'true', 'a troca de dona mexeu no aviso em envio ou não deu prazo: ' || pg_temp.fila());
  UPDATE private.brizu_avisos_por_email SET reservado_ate = now() - interval '1 second' WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  PERFORM pg_temp.servidor('SELECT public.brizu_avisar_prazo_dos_termos()');
  PERFORM pg_temp.confere(pg_temp.fila() = 'venda_parou:desistido', 'ATAQUE: a dona antiga ainda recebe: ' || pg_temp.fila());

  -- a rotina atrasou e o dia chegou com o "vai parar" na fila: só sai o "parou"
  PERFORM pg_temp.sem_versao(2);
  DELETE FROM private.brizu_avisos_por_email WHERE dados ->> 'loja' = pg_temp.id('loja')::text;
  SET LOCAL session_replication_role = replica;
  UPDATE private.brizu_termos_dona_desde SET desde = now() - interval '31 days' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  v_prazo := now() - interval '31 days' + interval '30 days';
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados) VALUES (pg_temp.id('socia'), 'termos.venda_vai_parar',
    jsonb_build_object('loja', pg_temp.id('loja'), 'estabelecimento', 'Prova 3533', 'fuso', 'America/Sao_Paulo', 'prazo', v_prazo));
  PERFORM pg_temp.confere(pg_temp.avisa(interval '40 days') LIKE '%venda_vai_parar:desistido:outra%' AND pg_temp.fila() LIKE '%venda_parou:pendente:outra%',
    'o aviso de antes ainda sai depois do dia: ' || pg_temp.fila());
  DELETE FROM private.brizu_avisos_por_email WHERE dados ->> 'loja' = pg_temp.id('loja')::text AND tipo = 'termos.venda_vai_parar';
  UPDATE private.brizu_avisos_por_email SET estado = 'desistido', user_id = pg_temp.id('dona') WHERE dados ->> 'loja' = pg_temp.id('loja')::text;

  -- parou há muito tempo, ou não vende online: sem e-mail
  SET LOCAL session_replication_role = replica;
  UPDATE private.brizu_termos_dona_desde SET desde = now() - interval '400 days' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.avisa(interval '40 days') = 'venda_parou:desistido', 'avisou dez dias depois: ' || pg_temp.fila());
  SET LOCAL session_replication_role = replica;
  UPDATE public.tenant_payment_accounts SET policy_type = 'NONE' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.avisa(interval '25 days') = 'venda_parou:desistido', 'avisou quem não vende online: ' || pg_temp.fila());
END $$;

-- 7. o cliente marca de qualquer jeito; vencido, o horário não fica à espera de pagamento
DO $$
DECLARE v_loja uuid; v_prof uuid; v_serv uuid; v_dur int; v_dona uuid; v_ini timestamptz; v_r record; v_preso timestamptz; v_fase text;
BEGIN
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes, s.owner_id INTO v_loja, v_prof, v_serv, v_dur, v_dona
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active AND sv.price >= 1
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE s.owner_id IS NOT NULL AND public.dz23_shop_ready_for_booking(s.id)
   ORDER BY s.created_at LIMIT 1;
  PERFORM pg_temp.confere(v_loja IS NOT NULL, 'sem estabelecimento pronto para agendar no banco de teste');
  PERFORM pg_temp.sem_versao(2);
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja AND regexp_replace(phone, '[^0-9]', '', 'g') = '11922235330';
  UPDATE private.brizu_termos_dona_desde SET desde = now() - interval '400 days' WHERE shop_id = v_loja;
  INSERT INTO public.tenant_payment_accounts (shop_id, stripe_connected_account_id, stripe_status, card_enabled, pix_enabled, policy_type)
  VALUES (v_loja, 'acct_prova_3533s', 'ACTIVE', true, true, 'FULL')
  ON CONFLICT (shop_id) DO UPDATE SET stripe_connected_account_id = 'acct_prova_3533s', stripe_status = 'ACTIVE', card_enabled = true, pix_enabled = true, policy_type = 'FULL';
  SET LOCAL session_replication_role = origin;
  FOREACH v_fase IN ARRAY ARRAY['no prazo', 'vencido', 'aceito'] LOOP
    IF v_fase = 'no prazo' THEN PERFORM pg_temp.versao(2, interval '10 days', true); ELSE PERFORM pg_temp.versao(2, interval '31 days', true); END IF;
    IF v_fase = 'aceito' THEN
      INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela) VALUES (v_dona, 2, v_loja, 'versao_nova');
    END IF;
    FOR v_ini IN SELECT g FROM generate_series(date_trunc('day', now() + interval '40 days') + interval '9 hours',
                                               date_trunc('day', now() + interval '43 days') + interval '17 hours', interval '15 minutes') g LOOP
      SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(v_loja, v_prof, v_serv, v_ini, v_ini + make_interval(mins => v_dur),
        'Cliente 3533', '11922235330', NULL, NULL, 'prazo-3533-' || md5(random()::text), NULL);
      EXIT WHEN v_r.ok;
      PERFORM pg_temp.confere(v_r.error IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar'), v_fase || ': ' || coalesce(v_r.error, 'sem motivo'));
    END LOOP;
    PERFORM pg_temp.confere(coalesce(v_r.ok, false), v_fase || ': o cliente não conseguiu marcar');
    SELECT payment_hold_until INTO v_preso FROM public.appointments WHERE id = v_r.appointment_id;
    PERFORM pg_temp.confere((v_preso IS NULL) = (v_fase = 'vencido'), v_fase || ': reserva à espera de pagamento = ' || coalesce(v_preso::text, 'nenhuma'));
    DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  END LOOP;
END $$;

SELECT 'ok: prazo dos termos' AS resultado;
ROLLBACK;
