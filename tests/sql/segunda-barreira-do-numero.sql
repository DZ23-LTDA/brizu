-- Segunda barreira do número (20261124003447).
--
-- Prova:
--   * o ATAQUE: quem herda o número de uma conta com e-mail não entra só com o código do WhatsApp; o código do e-mail vale uma vez, tem
--     cinco tentativas e dez minutos; segredo inventado ou parado há mais de 90 dias não vale como aparelho conhecido;
--   * "este e-mail não é meu": o número sai, a conta antiga fica inteira, com sessão, fichas e horários, e o número não recebe mais
--     nada das fichas dela até o estabelecimento confirmar ou trocar; no máximo duas vezes por número em 30 dias;
--   * conta só de WhatsApp: o aparelho mais antigo faz na hora; o novo espera 7 dias, não se aprova e não derruba os outros; "não fui
--     eu" tira o número e mantém só a sessão de quem respondeu;
--   * falando direto com o Auth, quem herdou não troca senha nem e-mail; e não exclui a conta;
--   * o que é legítimo passa: exclusão da própria conta, faxinas, conta com e-mail, papel recusado como antes.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sessao uuid, _sql text) RETURNS jsonb
LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated', 'session_id', _sessao)::text, true);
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
-- o que o Auth faz quando alguém fala direto com ele; desfaz sempre, e devolve o erro ou "passou"
CREATE FUNCTION pg_temp.pelo_auth(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  -- cada pedido é uma transação do Auth: o que ficou de antes é conferido antes
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  BEGIN
    EXECUTE _sql;
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'passou' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN OTHERS THEN v := SQLERRM;
  END;
  RESET SESSION AUTHORIZATION;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.conta(_id uuid, _email text, _fone text, _criada timestamptz DEFAULT now() - interval '1 year') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password, created_at, last_sign_in_at)
  VALUES (_id, _email, now(), _fone, CASE WHEN _fone IS NOT NULL THEN now() END, 'x', _criada, now());
  INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
  VALUES (gen_random_uuid(), _id, 'email', _id::text, jsonb_build_object('email', _email, 'sub', _id), now(), now());
  INSERT INTO public.profiles (id, full_name, phone) VALUES (_id, 'Pessoa Prova', _fone)
    ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name, phone = excluded.phone;
  IF _fone IS NOT NULL THEN
    INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem)
    VALUES (_id, 'phone', private.brizu_cadastro_fone_da_conta(_fone), 'whatsapp');
  END IF;
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.sessao(_conta uuid) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _conta, now(), now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.aparelho(_conta uuid, _segredo text, _estreia interval, _visto interval DEFAULT '0', _provado boolean DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  -- os que a conta usa há mais de 90 dias são os dela: provados (20261124003479)
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, visto_em, provado_em)
  VALUES (_conta, encode(sha256(convert_to(_segredo, 'UTF8')), 'hex'), now() - _estreia, now() - _visto,
          CASE WHEN coalesce(_provado, _estreia > interval '90 days') THEN now() END);
$f$;
CREATE FUNCTION pg_temp.entra(_fone text, _segredo text, _pedido uuid DEFAULT gen_random_uuid()) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brizu_entrada_whatsapp(_fone, _segredo, _pedido, 'certo');
$f$;

DO $$
DECLARE
  v_ana constant uuid := gen_random_uuid(); v_wa constant uuid := gen_random_uuid(); v_nova constant uuid := gen_random_uuid();
  v_papel constant uuid := gen_random_uuid(); v_dona constant uuid := gen_random_uuid(); v_sai constant uuid := gen_random_uuid();
  f_ana constant text := '5511933347701'; f_wa constant text := '5511933347702'; f_papel constant text := '5511933347703'; f_sai constant text := '5511933347704';
  velho constant text := repeat('a', 64); novo constant text := repeat('b', 64); parado constant text := repeat('c', 64);
  v_loja uuid; v_outra uuid; v_ficha uuid; v_solta uuid; v_alheia uuid; v_hora uuid; v_prof uuid; v_serv uuid; v_p uuid; v_j jsonb; v_s uuid; v_s2 uuid; v_n integer; v_e text;
BEGIN
  PERFORM pg_temp.conta(v_ana, 'ana-3447@teste.invalid', f_ana);
  PERFORM pg_temp.conta(v_wa, 'wa_' || f_wa || '@dz23.local', f_wa);
  PERFORM pg_temp.conta(v_papel, 'papel-3447@teste.invalid', f_papel);
  PERFORM pg_temp.conta(v_dona, 'dona-3447@teste.invalid', NULL);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_papel, 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'Prova 3447', 'prova-3447-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'Prova 3447 B', 'prova-3447-b-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_outra;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Ana', '11933347701', v_ana) RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_outra, 'Ana sem conta', '11933347701') RETURNING id INTO v_solta;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Outra pessoa', '11933347799') RETURNING id INTO v_alheia;
  INSERT INTO public.professionals (shop_id, name, commission_pct) VALUES (v_loja, 'Bia', 40) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, created_at)
  VALUES (v_loja, v_ficha, v_prof, v_serv, now() + interval '3 days', now() + interval '3 days 30 minutes', 'confirmed', v_ana, now() - interval '1 day') RETURNING id INTO v_hora;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.aparelho(v_ana, velho, '1 year', '89 days');
  PERFORM pg_temp.aparelho(v_ana, parado, '1 year', '91 days');

  -- ── conta com e-mail
  v_j := pg_temp.entra(f_ana, velho);
  IF v_j ->> 'situacao' <> 'abre' OR v_j ->> 'email' <> 'ana-3447@teste.invalid' THEN RAISE EXCEPTION 'aparelho conhecido não entrou: %', v_j; END IF;
  FOREACH v_e IN ARRAY ARRAY[novo, parado, '', 'x', repeat('A', 64)] LOOP
    v_j := pg_temp.entra(f_ana, v_e);
    IF v_j ->> 'situacao' <> 'confirma' THEN RAISE EXCEPTION 'ATAQUE: segredo "%" abriu a conta', left(v_e, 4); END IF;
  END LOOP;
  IF pg_temp.entra(f_ana, NULL) ->> 'situacao' <> 'confirma' THEN RAISE EXCEPTION 'ATAQUE: sem segredo abriu a conta'; END IF;
  -- o conhecido de uma conta não serve a outra
  PERFORM pg_temp.aparelho(v_wa, novo, '1 day');
  IF pg_temp.entra(f_ana, novo) ->> 'situacao' <> 'confirma' THEN RAISE EXCEPTION 'ATAQUE: aparelho de outra conta abriu esta'; END IF;
  DELETE FROM private.brizu_aparelhos WHERE user_id = v_wa;

  v_p := gen_random_uuid();
  PERFORM pg_temp.entra(f_ana, novo, v_p);
  FOR v_n IN 1..3 LOOP
    IF public.brizu_confirmar_entrada(v_p, 'errado') IS NOT NULL THEN RAISE EXCEPTION 'código errado entrou'; END IF;
  END LOOP;
  v_j := public.brizu_confirmar_entrada(v_p, 'certo');
  IF v_j ->> 'email' <> 'ana-3447@teste.invalid' OR v_j ->> 'telefone' <> f_ana THEN RAISE EXCEPTION 'código certo não entrou: %', v_j; END IF;
  IF public.brizu_confirmar_entrada(v_p, 'certo') IS NOT NULL THEN RAISE EXCEPTION 'o código do e-mail serviu duas vezes'; END IF;
  v_p := gen_random_uuid();
  PERFORM pg_temp.entra(f_ana, novo, v_p);
  FOR v_n IN 1..5 LOOP PERFORM public.brizu_confirmar_entrada(v_p, 'errado'); END LOOP;
  IF public.brizu_confirmar_entrada(v_p, 'certo') IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: sexta tentativa valeu'; END IF;
  v_p := gen_random_uuid();
  PERFORM pg_temp.entra(f_ana, novo, v_p);
  UPDATE private.brizu_entradas_a_confirmar SET expira_em = now() - interval '1 second' WHERE id = v_p;
  IF public.brizu_confirmar_entrada(v_p, 'certo') IS NOT NULL OR public.brizu_comecar_conta_vazia(v_p) IS NOT NULL THEN RAISE EXCEPTION 'pedido vencido valeu'; END IF;
  IF public.brizu_comecar_conta_vazia(gen_random_uuid()) IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: pedido inventado tirou um número'; END IF;

  -- papel: segue como antes, sem pedido de e-mail; quem recusa é a confirmação do telefone
  IF pg_temp.entra(f_papel, novo) ->> 'situacao' <> 'abre' THEN RAISE EXCEPTION 'conta com papel mudou de caminho'; END IF;
  -- número sem conta
  IF pg_temp.entra('5511933347798', novo) ->> 'email' <> 'wa_5511933347798@dz23.local' THEN RAISE EXCEPTION 'número novo não abre conta nova'; END IF;

  -- ── "este e-mail não é meu"
  IF NOT public.brizu_numero_recebe(v_loja, '+55 (11) 93334-7701') THEN RAISE EXCEPTION 'número bloqueado antes da hora'; END IF;
  -- a ficha que já tinha registro de troca antiga também é marcada
  INSERT INTO private.brizu_ficha_numero (client_id, trocado_em) VALUES (v_solta, now() - interval '1 year')
    ON CONFLICT (client_id) DO UPDATE SET trocado_em = EXCLUDED.trocado_em;
  v_s := pg_temp.sessao(v_ana);
  v_p := gen_random_uuid();
  PERFORM pg_temp.entra(f_ana, novo, v_p);
  v_j := public.brizu_comecar_conta_vazia(v_p);
  IF v_j ->> 'situacao' <> 'solto' OR v_j ->> 'telefone' <> f_ana THEN RAISE EXCEPTION 'conta vazia: %', v_j; END IF;
  IF public.brizu_comecar_conta_vazia(v_p) IS NOT NULL THEN RAISE EXCEPTION 'segundo clique valeu'; END IF;
  -- a conta antiga fica inteira
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_ana AND u.phone IS NULL AND u.phone_confirmed_at IS NULL AND u.email = 'ana-3447@teste.invalid' AND u.encrypted_password = 'x')
     OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_s) OR (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS DISTINCT FROM v_ana
     OR (SELECT status FROM public.appointments WHERE id = v_hora) <> 'confirmed'
     OR (SELECT phone FROM public.profiles WHERE id = v_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'a conta antiga perdeu mais que o número';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE user_id = v_ana AND tipo = 'conta.numero_saiu')
     OR NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE target_user_id = v_ana AND action = 'conta.numero_solto') THEN
    RAISE EXCEPTION 'a dona da conta não foi avisada, ou não ficou registro';
  END IF;
  -- o que era dela não vai mais para o número: na loja da ficha ligada e na da ficha sem conta
  IF public.brizu_numero_recebe(v_loja, f_ana) OR public.brizu_numero_recebe(v_outra, '11933347701') THEN RAISE EXCEPTION 'ATAQUE: o novo dono do número recebe o que era da antiga'; END IF;
  IF NOT public.brizu_numero_recebe(v_loja, '11933347799') THEN RAISE EXCEPTION 'bloqueou outro número'; END IF;
  IF private.brizu_ficha_a_conferir_desde(v_ficha) IS NULL THEN RAISE EXCEPTION 'a Sofia ainda diria o nome'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_horarios_a_conferir(ARRAY[v_hora]) h WHERE h = v_hora) THEN RAISE EXCEPTION 'o lembrete do horário antigo sairia com nome e link'; END IF;
  IF (public.exportar_dados_do_titular(v_ana, NULL, NULL))::text NOT LIKE '%' || f_ana || '%' THEN RAISE EXCEPTION 'a exportação não diz que número saiu'; END IF;
  -- a equipe lê o motivo, confirma, e volta a enviar
  v_s2 := pg_temp.sessao(v_dona);
  v_j := pg_temp.como(v_dona, v_s2, format('SELECT public.brizu_numero_da_ficha(%L)', v_ficha));
  IF NOT coalesce((v_j ->> 'saiu')::boolean, false) THEN RAISE EXCEPTION 'a ficha não diz que o número saiu: %', v_j; END IF;
  UPDATE private.brizu_ficha_numero SET trocado_em = now() - interval '1 minute', saiu_em = now() - interval '1 minute' WHERE client_id IN (v_ficha, v_solta);
  v_j := pg_temp.como(v_dona, v_s2, format('SELECT public.brizu_confirmar_numero_da_ficha(%L)', v_ficha));
  IF (v_j ->> 'saiu')::boolean IS NOT FALSE OR NOT public.brizu_numero_recebe(v_loja, f_ana) THEN RAISE EXCEPTION 'confirmar não liberou: %', v_j; END IF;
  -- trocar o telefone também
  UPDATE public.clients SET phone = '11933347788' WHERE id = v_solta;
  IF NOT public.brizu_numero_recebe(v_outra, '11933347788') THEN RAISE EXCEPTION 'telefone novo ficou bloqueado'; END IF;
  -- e o número já abre uma conta vazia
  IF pg_temp.entra(f_ana, novo) ->> 'email' <> 'wa_' || f_ana || '@dz23.local' THEN RAISE EXCEPTION 'o número não começou conta vazia'; END IF;

  -- duas vezes em 30 dias, e só
  FOR v_n IN 1..2 LOOP
    v_e := 'dona' || v_n || '-3447@teste.invalid';
    v_p := gen_random_uuid();
    PERFORM pg_temp.conta(v_p, v_e, f_ana);
    v_s2 := gen_random_uuid();
    PERFORM pg_temp.entra(f_ana, novo, v_s2);
    v_j := public.brizu_comecar_conta_vazia(v_s2);
    PERFORM pg_temp.quer('vez ' || v_n + 1, v_j ->> 'situacao', CASE v_n WHEN 1 THEN 'solto' ELSE 'limite' END);
  END LOOP;
  IF (SELECT phone FROM auth.users WHERE email = 'dona2-3447@teste.invalid') IS DISTINCT FROM f_ana THEN RAISE EXCEPTION 'passou do limite e tirou o número'; END IF;

  -- ── conta só de WhatsApp
  PERFORM pg_temp.quer('senha pelo Auth', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''ladrao'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('e-mail pelo Auth', pg_temp.pelo_auth(format('UPDATE auth.users SET email = ''ladrao-3447@teste.invalid'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('troca de e-mail iniciada', pg_temp.pelo_auth(format('UPDATE auth.users SET email_change = ''ladrao-3447@teste.invalid'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('login', pg_temp.pelo_auth(format('UPDATE auth.users SET last_sign_in_at = now(), updated_at = now() WHERE id = %L', v_wa)), 'passou');
  PERFORM pg_temp.quer('senha de conta com e-mail', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''y'' WHERE id = %L', v_ana)), 'passou');

  BEGIN
    PERFORM public.brizu_liberar_pelo_numero(v_wa, novo, 'email');
    RAISE EXCEPTION 'aparelho que nunca entrou foi aceito';
  EXCEPTION WHEN insufficient_privilege THEN
    PERFORM pg_temp.quer('aparelho desconhecido', SQLERRM, 'aparelho_desconhecido');
  END;
  -- quem herdou: entrou hoje numa conta de um ano, e a pessoa de antes tem um aparelho
  PERFORM pg_temp.aparelho(v_wa, velho, '100 days', '30 days');
  PERFORM pg_temp.aparelho(v_wa, novo, '1 hour');
  v_s := pg_temp.sessao(v_wa); v_s2 := pg_temp.sessao(v_wa);
  -- o tempo não basta enquanto o aparelho dela dá sinal (20261124003497)
  FOREACH v_e IN ARRAY ARRAY['email', 'exclusao'] LOOP
    IF public.brizu_liberar_pelo_numero(v_wa, novo, v_e) IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: % com o aparelho dela em uso', v_e; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa) THEN RAISE EXCEPTION 'a recusa deixou um pedido contando'; END IF;
  -- nem calado há mais de 90 dias (20261124003538)
  UPDATE private.brizu_aparelhos SET visto_em = now() - interval '91 days' WHERE user_id = v_wa AND segredo_hash = private.brizu_hash_do_aparelho(velho);
  IF public.brizu_liberar_pelo_numero(v_wa, novo, 'email') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: aparelho a confirmar pôs e-mail'; END IF;
  -- nem depois de uma semana de uso
  PERFORM pg_temp.aparelho(v_wa, parado, '8 days');
  IF public.brizu_liberar_pelo_numero(v_wa, parado, 'email') IS NULL THEN RAISE EXCEPTION 'ATAQUE: uma semana de uso dispensou a confirmação'; END IF;
  DELETE FROM private.brizu_aparelhos WHERE user_id = v_wa AND segredo_hash = private.brizu_hash_do_aparelho(parado);
  IF EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa) THEN RAISE EXCEPTION 'a recusa abriu uma espera'; END IF;
  -- um pedido de antes desta regra: quem responde continua sendo só o aparelho antigo
  INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em) VALUES (v_wa, 'email', private.brizu_hash_do_aparelho(novo), now() + interval '2 days');
  PERFORM pg_temp.quer('senha durante a espera', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''ladrao'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');
  -- a exclusão não sai pelo tempo, nem com o aparelho dela calado, e não mexe no pedido do e-mail
  IF public.brizu_liberar_pelo_numero(v_wa, novo, 'exclusao') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: a exclusão espera em vez de recusar'; END IF;

  -- quem pediu não se aprova nem derruba os outros; o de antes responde
  v_j := pg_temp.como(v_wa, v_s2, format('SELECT public.brizu_situacao_do_numero(%L)', novo));
  IF NOT (v_j -> 'pedido' ->> 'meu')::boolean OR (v_j -> 'pedido' ->> 'posso_responder')::boolean THEN RAISE EXCEPTION 'quem pediu pode responder: %', v_j; END IF;
  FOREACH v_e IN ARRAY ARRAY['true', 'false'] LOOP
    PERFORM pg_temp.quer('ATAQUE: quem pediu responde', pg_temp.como(v_wa, v_s2, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now(), %s))', novo, v_e)) ->> 'erro', 'aparelho_mais_novo');
    PERFORM pg_temp.quer('ATAQUE: segredo inventado responde', pg_temp.como(v_wa, v_s2, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now(), %s))', repeat('d', 64), v_e)) ->> 'erro', 'aparelho_mais_novo');
  END LOOP;
  v_j := pg_temp.como(v_wa, v_s, format('SELECT public.brizu_situacao_do_numero(%L)', velho));
  IF NOT (v_j -> 'pedido' ->> 'posso_responder')::boolean THEN RAISE EXCEPTION 'o aparelho antigo não pode responder: %', v_j; END IF;

  -- um terceiro aparelho, que entrou depois do pedido, também não aprova
  PERFORM pg_temp.aparelho(v_wa, parado, '10 minutes');
  PERFORM pg_temp.quer('ATAQUE: aparelho mais novo que o do pedido responde', pg_temp.como(v_wa, v_s2, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now(), true))', parado)) ->> 'erro', 'aparelho_mais_novo');
  DELETE FROM private.brizu_aparelhos WHERE user_id = v_wa AND segredo_hash = private.brizu_hash_do_aparelho(parado);

  -- outro pedido tomou o lugar do que a pessoa leu: nada é liberado nem tirado
  FOREACH v_e IN ARRAY ARRAY['true', 'false'] LOOP
    IF pg_temp.como(v_wa, v_s, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now() - interval ''1 minute'', %s))', velho, v_e)) <> to_jsonb('mudou'::text) THEN
      RAISE EXCEPTION 'ATAQUE: a resposta a um pedido valeu para outro';
    END IF;
  END LOOP;
  IF (SELECT libera_em FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa) <> now() + interval '2 days' THEN RAISE EXCEPTION 'o pedido trocado foi liberado'; END IF;

  -- "fui eu" libera só a ação pedida
  IF pg_temp.como(v_wa, v_s, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now(), true))', velho)) <> to_jsonb('liberado'::text) THEN RAISE EXCEPTION 'fui eu não liberou'; END IF;
  IF public.brizu_liberar_pelo_numero(v_wa, novo, 'exclusao') IS DISTINCT FROM '{"a_confirmar": true}' THEN RAISE EXCEPTION 'ATAQUE: a liberação do e-mail valeu para a exclusão'; END IF;

  -- "não fui eu"
  DELETE FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa;
  INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em) VALUES (v_wa, 'email', private.brizu_hash_do_aparelho(novo), now() + interval '2 days');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (v_wa, 'c3447-' || v_wa, 'k', 0);
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (v_wa, 'https://push.invalid/' || v_wa, 'k', 'a');
  SET LOCAL session_replication_role = origin;
  IF pg_temp.como(v_wa, v_s, format('SELECT to_jsonb(public.brizu_responder_pedido_do_numero(%L, now(), false))', velho)) <> to_jsonb('numero_solto'::text) THEN RAISE EXCEPTION 'não fui eu não tirou o número'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_s) OR EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_s2)
     OR EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero WHERE user_id = v_wa) OR EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_wa) OR EXISTS (SELECT 1 FROM public.user_passkeys WHERE user_id = v_wa)
     OR (SELECT count(*) FROM private.brizu_aparelhos WHERE user_id = v_wa) <> 1
     OR (SELECT email FROM auth.users WHERE id = v_wa) <> 'wa_guardada_' || v_wa || '@dz23.local'
     OR EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_wa AND identity_data ->> 'email' = 'wa_' || f_wa || '@dz23.local') THEN
    RAISE EXCEPTION 'não fui eu: sobrou entrada de quem herdou, ou caiu a de quem respondeu';
  END IF;
  -- a tela diz que ela ficou sem porta, e ela põe o e-mail na hora
  v_j := pg_temp.como(v_wa, v_s, format('SELECT public.brizu_situacao_do_numero(%L)', velho));
  IF NOT (v_j ->> 'sem_porta')::boolean OR NOT public.brizu_conta_ficou_sem_porta(v_wa) THEN RAISE EXCEPTION 'a pessoa não foi avisada de que ficou sem porta: %', v_j; END IF;
  IF public.brizu_conta_ficou_sem_porta(v_ana) THEN RAISE EXCEPTION 'conta com e-mail dispensada da entrada recente'; END IF;
  IF public.brizu_liberar_pelo_numero(v_wa, velho, 'email') IS NOT NULL THEN RAISE EXCEPTION 'sem número, ainda espera'; END IF;
  PERFORM pg_temp.quer('primeiro e-mail', public.brizu_pedir_email_da_conta(v_wa, 'ana-nova-3447@teste.invalid', 'h'), 'enviar');
  PERFORM pg_temp.quer('e-mail e senha liberados', pg_temp.pelo_auth(format('UPDATE auth.users SET email = ''ana-nova-3447@teste.invalid'', encrypted_password = ''n'', raw_user_meta_data = %L WHERE id = %L',
    jsonb_build_object('brizu_liberacao', public.brizu_liberar_primeiro_email(v_wa, 'ana-nova-3447@teste.invalid')), v_wa)), 'passou');
  UPDATE private.brizu_pedidos_do_numero SET liberacao_ate = now() - interval '1 second' WHERE user_id = v_wa;
  PERFORM pg_temp.quer('liberação vencida', pg_temp.pelo_auth(format('UPDATE auth.users SET encrypted_password = ''n'' WHERE id = %L', v_wa)), 'confirmacao_do_numero_pendente');

  -- ── o caminho de todo dia: conta que nasceu neste aparelho faz tudo na hora, inclusive ser excluída
  PERFORM pg_temp.conta(v_nova, 'wa_5511933347705@dz23.local', '5511933347705', now());
  PERFORM pg_temp.aparelho(v_nova, novo, '0', '0', true);
  IF public.brizu_liberar_pelo_numero(v_nova, novo, 'email') IS NOT NULL THEN RAISE EXCEPTION 'conta nascida neste aparelho esperou'; END IF;
  PERFORM pg_temp.quer('e-mail na hora', pg_temp.pelo_auth(format('UPDATE auth.users SET email = ''nova-3447@teste.invalid'', encrypted_password = ''n'', raw_user_meta_data = %L WHERE id = %L',
    jsonb_build_object('brizu_liberacao', public.brizu_liberar_primeiro_email(v_nova, 'nova-3447@teste.invalid')), v_nova)), 'passou');
  PERFORM pg_temp.conta(v_sai, 'wa_' || f_sai || '@dz23.local', f_sai);
  INSERT INTO public.account_deletion_requests (user_id, tipo) VALUES (v_sai, 'imediata') RETURNING id INTO v_p;
  PERFORM pg_temp.quer('ATAQUE: exclusão sem liberação', public.excluir_conta_de_cliente(v_sai, v_p), 'confirmacao_do_numero_pendente');
  PERFORM pg_temp.aparelho(v_sai, novo, '8 days', '0', true);
  PERFORM public.brizu_liberar_pelo_numero(v_sai, novo, 'email');
  PERFORM pg_temp.quer('ATAQUE: liberação do e-mail usada na exclusão', public.excluir_conta_de_cliente(v_sai, v_p), 'confirmacao_do_numero_pendente');
  IF public.brizu_liberar_pelo_numero(v_sai, novo, 'exclusao') IS NOT NULL THEN RAISE EXCEPTION 'único aparelho, de 8 dias, esperou'; END IF;
  PERFORM pg_temp.quer('exclusão da própria conta', public.excluir_conta_de_cliente(v_sai, v_p), 'excluida');
  INSERT INTO public.account_deletion_requests (user_id, tipo) VALUES (v_ana, 'imediata') RETURNING id INTO v_p;
  PERFORM pg_temp.quer('exclusão de conta com e-mail', public.excluir_conta_de_cliente(v_ana, v_p), 'excluida');
  -- as rotinas do banco não passam pela barreira
  UPDATE auth.users SET email = 'wa_guardada_x' || v_nova || '@dz23.local' WHERE id = v_nova;
  DELETE FROM auth.users WHERE id = v_nova;
  PERFORM private.brizu_descartar_vencidos(10);

  -- ── quem chama o quê
  FOR v_e, v_n IN
    SELECT p.proname, CASE WHEN has_function_privilege('anon', p.oid, 'EXECUTE') THEN 1
                           WHEN has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                <> (p.proname IN ('brizu_situacao_do_numero', 'brizu_responder_pedido_do_numero')) THEN 2 ELSE 0 END
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('brizu_entrada_whatsapp', 'brizu_confirmar_entrada', 'brizu_comecar_conta_vazia', 'brizu_liberar_pelo_numero',
                         'brizu_conta_ficou_sem_porta', 'brizu_numero_recebe', 'brizu_situacao_do_numero', 'brizu_responder_pedido_do_numero')
  LOOP
    IF v_n <> 0 THEN RAISE EXCEPTION 'papel errado em %', v_e; END IF;
  END LOOP;
END $$;

SELECT 'ok: segunda barreira do número' AS resultado;
ROLLBACK;
