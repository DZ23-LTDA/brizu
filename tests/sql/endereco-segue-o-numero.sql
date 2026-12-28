-- O número que saiu da conta não abre mais a conta (20261124003513).
--
-- Prova, pela conexão do Auth (supabase_auth_admin) e com as mesmas gravações que ele faz na troca de telefone:
--   * o ATAQUE: a pessoa trocou de número; quem recebe o antigo pede o código. Antes, abria a conta dela e devolvia o telefone para o
--     número antigo. Agora a entrada manda criar uma conta nova, e a confirmação na conta dela é recusada;
--   * a sessão que trocou continua; aparelho e sessão que só provaram o número antigo, e o link ainda não usado, saem;
--   * a pessoa entra pelo WhatsApp com o número novo, e pode voltar ao antigo enquanto ele estiver livre;
--   * o mesmo pela chave de serviço, e na conta que já tem e-mail; conta comum de e-mail, da dona, da profissional e de um estranho não muda;
--   * código pedido e não conferido não solta o número antigo; nenhum aviso de e-mail sai por causa do endereço interno;
--   * número novo que já é de outra conta: a troca não acontece, a tela sabe antes, e as contas não se misturam;
--   * conta que já tinha trocado antes da migração é consertada pela mesma gravação que a migração faz.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION 'FALHOU: %: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_uid uuid, _sessao text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated', 'session_id', _sessao)::text, true);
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
CREATE FUNCTION pg_temp.sessao(_conta uuid, _em timestamptz, _segredo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  -- em uso: conta parada há 90 dias solta o número por outra regra (20261124003378), e não é o que se prova aqui
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, refreshed_at, aal) VALUES (v, _conta, _em, now(), now() AT TIME ZONE 'UTC', 'aal1');
  SET LOCAL session_replication_role = origin;
  IF _segredo IS NOT NULL THEN
    PERFORM pg_temp.como(_conta, v::text, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', _segredo));
  END IF;
  RETURN v::text;
END $f$;
-- as duas gravações do Auth: pedir o código e conferi-lo
-- a tela pede a liberação deste número antes de falar com o Auth (20261124003572)
CREATE FUNCTION pg_temp.pede(_para text) RETURNS text LANGUAGE sql AS $f$
  SELECT format('SELECT public.brizu_liberar_credencial(''telefone'', %L) ->> ''situacao''', _para); $f$;
CREATE FUNCTION pg_temp.troca(_conta uuid, _para text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_change = _para, phone_change_sent_at = now() WHERE id = _conta;
  UPDATE auth.users SET phone = _para, phone_change = '', phone_confirmed_at = now() WHERE id = _conta;
  -- o fim da transação do Auth, com a conferência adiada (20261124003572)
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RESET SESSION AUTHORIZATION;
  RETURN 'trocou';
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN 'ERRO ' || SQLERRM;
END $f$;
-- a chave de serviço grava o telefone sem código
CREATE FUNCTION pg_temp.troca_pelo_servico(_conta uuid, _para text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone = _para WHERE id = _conta;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = _conta;
  -- o fim da transação do Auth, com a conferência adiada (20261124003572)
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RESET SESSION AUTHORIZATION;
  RETURN 'trocou';
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN 'ERRO ' || SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.entra(_fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT public.brizu_entrada_whatsapp(_fone, repeat('e', 64), gen_random_uuid(), 'resumo') ->> 'email';
$f$;
CREATE FUNCTION pg_temp.confirma(_conta uuid, _fone text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN public.brizu_confirmar_telefone_whatsapp(_conta, _fone);
EXCEPTION WHEN OTHERS THEN
  RETURN 'ERRO ' || SQLERRM;
END $f$;

DO $$
DECLARE
  v_wa constant uuid := gen_random_uuid(); v_serv constant uuid := gen_random_uuid(); v_mail constant uuid := gen_random_uuid();
  v_ocupa constant uuid := gen_random_uuid(); v_muda constant uuid := gen_random_uuid(); v_antes constant uuid := gen_random_uuid();
  v_dona constant uuid := gen_random_uuid(); v_prof constant uuid := gen_random_uuid(); v_estranho constant uuid := gen_random_uuid(); v_sem_fone constant uuid := gen_random_uuid();
  a1 constant text := '5511933513001'; a2 constant text := '5511933513002'; b1 constant text := '5511933513003'; b2 constant text := '5511933513004';
  c1 constant text := '5511933513005'; c2 constant text := '5511933513006'; d1 constant text := '5511933513007'; d2 constant text := '5511933513008';
  f1 constant text := '5511933513009'; f2 constant text := '5511933513010';
  s_dela text; s_dele text; s_solta text; v_u record; v_n integer; v_avisos integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at, encrypted_password, recovery_token) VALUES
    (v_wa, 'wa_' || a1 || '@dz23.local', now(), a1, now(), now() - interval '1 year', '', 'link-do-numero-antigo'),
    (v_serv, 'wa_' || b1 || '@dz23.local', now(), b1, now(), now() - interval '1 year', '', ''),
    (v_mail, 'mail-3513@teste.invalid', now(), c1, now(), now() - interval '1 year', '', 'link'),
    (v_ocupa, 'wa_' || d2 || '@dz23.local', now(), NULL, NULL, now() - interval '1 year', '', ''),
    (v_muda, 'wa_' || d1 || '@dz23.local', now(), d1, now(), now() - interval '1 year', '', ''),
    (v_antes, 'wa_' || f1 || '@dz23.local', now(), f2, now(), now() - interval '1 year', '', ''),
    (v_dona, 'dona-3513@teste.invalid', now(), '5511933513021', now(), now() - interval '1 year', '', 'dela-dona'),
    (v_prof, 'prof-3513@teste.invalid', now(), '5511933513022', now(), now() - interval '1 year', '', 'dela-prof'),
    (v_estranho, 'est-3513@teste.invalid', now(), '5511933513023', now(), now() - interval '1 year', '', 'dela-estranho');
  INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
  SELECT gen_random_uuid(), u.id, 'email', u.id::text, jsonb_build_object('sub', u.id, 'email', u.email), now(), now()
    FROM auth.users u WHERE u.id IN (v_wa, v_antes);
  INSERT INTO auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to, created_at, updated_at)
  VALUES (gen_random_uuid(), v_wa, 'recovery_token', 'link-do-numero-antigo', 'x', now(), now());
  INSERT INTO private.brizu_contas_por_aparelho (user_id) VALUES (v_mail);
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem)
  VALUES (v_wa, 'phone', '11933513001', 'whatsapp'), (v_mail, 'phone', '11933513005', 'whatsapp');
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em)
  VALUES (v_wa, private.brizu_hash_do_aparelho(repeat('a', 64)), now() - interval '300 days', now()),
         (v_mail, private.brizu_hash_do_aparelho(repeat('a', 64)), now() - interval '300 days', now());
  SET LOCAL session_replication_role = origin;

  -- 1. antes da troca: ela no aparelho de sempre, alguém com o número noutro aparelho, e uma sessão que não se apresentou
  s_dela := pg_temp.sessao(v_wa, now() - interval '200 days', repeat('a', 64));
  s_dele := pg_temp.sessao(v_wa, now() - interval '1 day', repeat('b', 64));
  s_solta := pg_temp.sessao(v_wa, now() - interval '1 hour', NULL);
  PERFORM pg_temp.quer('o número abre a conta dela', pg_temp.entra(a1), 'wa_' || a1 || '@dz23.local');
  -- sem a liberação do aparelho provado, o Auth não troca
  PERFORM pg_temp.quer('troca sem liberação', pg_temp.troca(v_wa, a2), 'ERRO confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('aparelho a confirmar não libera', pg_temp.como(v_wa, s_dele, pg_temp.pede(a2)), 'aparelho');
  PERFORM pg_temp.quer('o dela libera', pg_temp.como(v_wa, s_dela, pg_temp.pede(a2)), 'liberada');
  UPDATE auth.users SET phone_change = a2, phone_change_sent_at = now() WHERE id = v_wa;
  PERFORM pg_temp.quer('pedida e não conferida: o antigo ainda é dela', private.brizu_conta_da_entrada_whatsapp(a1)::text, v_wa::text);
  PERFORM pg_temp.quer('pedida e não conferida: ninguém sai', (SELECT count(*)::text FROM auth.sessions WHERE user_id = v_wa), '3');
  SELECT count(*) INTO v_avisos FROM private.brizu_avisos_por_email WHERE user_id = v_wa;
  PERFORM pg_temp.quer('troca', pg_temp.troca(v_wa, a2), 'trocou');
  PERFORM pg_temp.quer('aviso de e-mail pela troca do endereço', (SELECT (count(*) - v_avisos)::text FROM private.brizu_avisos_por_email WHERE user_id = v_wa), '0');

  -- 2. o ataque: quem recebeu o número antigo
  PERFORM pg_temp.quer('número antigo acha a conta', coalesce(private.brizu_conta_da_entrada_whatsapp(a1)::text, 'ninguém'), 'ninguém');
  PERFORM pg_temp.quer('entrada com o número antigo', pg_temp.entra(a1), 'wa_' || a1 || '@dz23.local');
  PERFORM pg_temp.quer('ninguém tem mais esse endereço', (SELECT count(*)::text FROM auth.users WHERE email = 'wa_' || a1 || '@dz23.local'), '0');
  PERFORM pg_temp.quer('confirmar o antigo na conta dela', pg_temp.confirma(v_wa, a1), 'ERRO conta não é a do WhatsApp%');
  SELECT * INTO v_u FROM auth.users WHERE id = v_wa;
  PERFORM pg_temp.quer('conta dela', v_u.email || ' ' || v_u.phone || ' [' || v_u.recovery_token || ']', 'wa_' || a2 || '@dz23.local ' || a2 || ' []');
  PERFORM pg_temp.quer('identidade', (SELECT identity_data ->> 'email' FROM auth.identities WHERE user_id = v_wa AND provider = 'email'), 'wa_' || a2 || '@dz23.local');
  PERFORM pg_temp.quer('link não usado', (SELECT count(*)::text FROM auth.one_time_tokens WHERE user_id = v_wa AND token_type = 'recovery_token'), '0');

  -- 3. quem fica e quem sai
  PERFORM pg_temp.quer('sessão que trocou', (SELECT count(*)::text FROM auth.sessions WHERE id::text = s_dela), '1');
  PERFORM pg_temp.quer('ela continua vendo tudo', pg_temp.como(v_wa, s_dela, 'SELECT public.brizu_sessao_ve_desde()::text'), '-infinity');
  PERFORM pg_temp.quer('as outras', (SELECT count(*)::text FROM auth.sessions WHERE id::text IN (s_dele, s_solta)), '0');
  PERFORM pg_temp.quer('aparelho a confirmar', (SELECT count(*)::text FROM private.brizu_aparelhos WHERE user_id = v_wa), '1');
  PERFORM pg_temp.quer('fica na auditoria, sem número', (SELECT metadata::text FROM public.platform_audit_log
    WHERE action = 'conta.telefone_trocado' AND target_user_id = v_wa), '{"sessoes_encerradas": 2}');

  -- 4. ela entra com o número novo, no aparelho de sempre, e volta ao antigo
  PERFORM pg_temp.quer('entra com o novo', pg_temp.entra(a2), 'wa_' || a2 || '@dz23.local');
  PERFORM pg_temp.quer('confirma o novo', pg_temp.confirma(v_wa, a2), 'confirmado');
  PERFORM pg_temp.quer('sessão nova no aparelho dela vê tudo',
    pg_temp.como(v_wa, pg_temp.sessao(v_wa, now(), repeat('a', 64)), 'SELECT public.brizu_sessao_ve_desde()::text'), '-infinity');
  PERFORM pg_temp.quer('libera a volta', pg_temp.como(v_wa, s_dela, pg_temp.pede(a1)), 'liberada');
  PERFORM pg_temp.quer('volta ao antigo', pg_temp.troca(v_wa, a1), 'trocou');
  PERFORM pg_temp.quer('o antigo abre a conta dela outra vez', private.brizu_conta_da_entrada_whatsapp(a1)::text, v_wa::text);
  PERFORM pg_temp.quer('e o outro ficou livre', coalesce(private.brizu_conta_da_entrada_whatsapp(a2)::text, 'ninguém'), 'ninguém');

  -- 5. pela chave de serviço, conta que nunca passou pelo Perfil
  -- o app de antes desta série não pede a liberação: a conta só de WhatsApp espera o app novo (20261124003497), e nada muda nela.
  -- A conta com e-mail troca sem pedir nada: caso 8
  PERFORM pg_temp.quer('app de antes, só WhatsApp', pg_temp.troca(v_serv, b2), 'ERRO confirmacao_do_numero_pendente');
  PERFORM pg_temp.quer('app de antes: nada mudou', (SELECT email || ' ' || phone || ' ' || coalesce(phone_change, '') FROM auth.users WHERE id = v_serv), 'wa_' || b1 || '@dz23.local ' || b1 || ' ');
  PERFORM private.brizu_nova_liberacao(v_serv, NULL, 'telefone', b2, '1 hour', false);
  PERFORM pg_temp.quer('troca pelo serviço', pg_temp.troca_pelo_servico(v_serv, b2), 'trocou');
  PERFORM pg_temp.quer('serviço: antigo', coalesce(private.brizu_conta_da_entrada_whatsapp(b1)::text, 'ninguém'), 'ninguém');
  PERFORM pg_temp.quer('serviço: novo', private.brizu_conta_da_entrada_whatsapp(b2)::text, v_serv::text);

  -- 6. conta de WhatsApp que já tem e-mail
  s_dela := pg_temp.sessao(v_mail, now() - interval '200 days', repeat('a', 64));
  s_dele := pg_temp.sessao(v_mail, now() - interval '1 day', repeat('b', 64));
  PERFORM pg_temp.quer('com e-mail: libera', pg_temp.como(v_mail, s_dela, pg_temp.pede(c2)), 'liberada');
  PERFORM pg_temp.quer('com e-mail: troca', pg_temp.troca(v_mail, c2), 'trocou');
  PERFORM pg_temp.quer('com e-mail: antigo', coalesce(private.brizu_conta_da_entrada_whatsapp(c1)::text, 'ninguém'), 'ninguém');
  PERFORM pg_temp.quer('com e-mail: o endereço não muda', (SELECT email || '[' || recovery_token || ']' FROM auth.users WHERE id = v_mail), 'mail-3513@teste.invalid[]');
  PERFORM pg_temp.quer('com e-mail: o WhatsApp acompanha', private.brizu_conta_da_entrada_whatsapp(c2)::text, v_mail::text);
  PERFORM pg_temp.quer('com e-mail: sessões', (SELECT string_agg(id::text, ',') FROM auth.sessions WHERE user_id = v_mail), s_dela);

  -- 7. o número novo já é de outra conta: nada muda em nenhuma das duas. As trocas daqui não perguntam antes, como o app de antes desta
  -- migração: quem segura é o banco
  PERFORM private.brizu_nova_liberacao(v_muda, NULL, 'telefone', d2, '1 hour', false);
  PERFORM pg_temp.quer('número de outra conta', public.brizu_numero_serve_para_troca(v_muda, d2, '203.0.113.1'), 'nao_serve');
  PERFORM pg_temp.quer('livre', public.brizu_numero_serve_para_troca(v_muda, '5511933513099', '203.0.113.1'), 'serve');
  PERFORM pg_temp.quer('inválido: a mesma resposta', public.brizu_numero_serve_para_troca(v_muda, '1', '203.0.113.1'), 'nao_serve');
  PERFORM pg_temp.quer('inválido: a mesma resposta', coalesce(public.brizu_numero_serve_para_troca(v_muda, NULL, '203.0.113.1'), 'nulo'), 'nao_serve');
  PERFORM pg_temp.quer('número que é telefone de conta com e-mail', public.brizu_numero_serve_para_troca(v_estranho, '5511933513021', '203.0.113.2'), 'nao_serve');
  PERFORM pg_temp.quer('conta de e-mail', public.brizu_numero_serve_para_troca(v_dona, d2, '203.0.113.2'), 'nao_serve');
  PERFORM pg_temp.quer('conta de e-mail: a troca também não acontece', pg_temp.troca(v_dona, d2), 'ERRO numero_indisponivel');
  -- e a conta de e-mail que ainda não tem telefone nenhum ("Vincular meus cadastros")
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at, encrypted_password) VALUES (v_sem_fone, 'sem-fone-3513@teste.invalid', now(), now(), '');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('conta de e-mail sem telefone: não ganha o número da outra', pg_temp.troca(v_sem_fone, d2), 'ERRO numero_indisponivel');
  -- por conta: já foram 4; da 5ª à 10ª respondem, de endereços diferentes, e a 11ª não
  FOR v_n IN 5..10 LOOP
    PERFORM pg_temp.quer('por conta, pergunta ' || v_n, public.brizu_numero_serve_para_troca(v_muda, '5511933513099', '198.51.100.' || v_n), 'serve');
  END LOOP;
  PERFORM pg_temp.quer('por conta, a 11ª', public.brizu_numero_serve_para_troca(v_muda, '5511933513099', '198.51.100.11'), 'muitas_tentativas');
  -- por endereço: contas diferentes na mesma internet, como num salão. São 200, e não 10
  FOR v_n IN 1..200 LOOP
    PERFORM pg_temp.quer('por internet, pergunta ' || v_n, public.brizu_numero_serve_para_troca(gen_random_uuid(), '5511933513099', '192.0.2.7'), 'serve');
  END LOOP;
  PERFORM pg_temp.quer('por internet, a 201ª', public.brizu_numero_serve_para_troca(gen_random_uuid(), '5511933513099', '192.0.2.7'), 'muitas_tentativas');
  PERFORM pg_temp.quer('outra conta, outra internet: responde', public.brizu_numero_serve_para_troca(gen_random_uuid(), '5511933513099', '192.0.2.8'), 'serve');
  -- o proxy não informou o endereço: ninguém é barrado pelas perguntas dos outros
  FOR v_n IN 1..201 LOOP
    PERFORM pg_temp.quer('sem endereço, pergunta ' || v_n, public.brizu_numero_serve_para_troca(gen_random_uuid(), '5511933513099', CASE WHEN v_n % 2 = 0 THEN '' END), 'serve');
  END LOOP;
  -- e o limite da conta continua valendo: a 10ª passa, a 11ª não
  FOR v_n IN 1..10 LOOP
    PERFORM pg_temp.quer('sem endereço, a mesma conta, pergunta ' || v_n, public.brizu_numero_serve_para_troca(v_prof, '5511933513099', NULL), 'serve');
  END LOOP;
  PERFORM pg_temp.quer('sem endereço, a mesma conta, a 11ª', public.brizu_numero_serve_para_troca(v_prof, '5511933513099', NULL), 'muitas_tentativas');
  FOREACH s_solta IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.quer(s_solta || ' chama direto', has_function_privilege(s_solta, 'public.brizu_numero_serve_para_troca(uuid,text,text)', 'EXECUTE')::text, 'false');
  END LOOP;
  PERFORM pg_temp.quer('ocupado: troca', pg_temp.troca(v_muda, d2), 'ERRO numero_indisponivel');
  PERFORM pg_temp.quer('ocupado: continua no número dela', private.brizu_conta_da_entrada_whatsapp(d1)::text, v_muda::text);
  PERFORM pg_temp.quer('ocupado: a outra', (SELECT email FROM auth.users WHERE id = v_ocupa), 'wa_' || d2 || '@dz23.local');
  -- a mesma situação, de antes da migração: o conserto tira o número antigo sem juntar as duas
  SET LOCAL session_replication_role = replica;
  UPDATE auth.users SET phone = d2 WHERE id = v_muda;
  SET LOCAL session_replication_role = origin;
  UPDATE auth.users u SET phone = u.phone WHERE u.id = v_muda;
  PERFORM pg_temp.quer('ocupado, de antes', (SELECT email FROM auth.users WHERE id = v_muda), 'wa_guardada_' || v_muda || '@dz23.local');
  PERFORM pg_temp.quer('ocupado, de antes: o novo é da outra', private.brizu_conta_da_entrada_whatsapp(d2)::text, v_ocupa::text);

  -- 8. dona, profissional e estranho, com e-mail: trocar o telefone não encerra sessão nem apaga link
  FOR v_u IN SELECT u.id, u.phone FROM auth.users u WHERE u.id IN (v_dona, v_prof, v_estranho) LOOP
    s_dela := pg_temp.sessao(v_u.id, now() - interval '1 day', NULL);
    PERFORM pg_temp.quer('conta comum: troca', pg_temp.troca(v_u.id, overlay(v_u.phone placing '34' from 6 for 2)), 'trocou');
    PERFORM pg_temp.quer('conta comum: nada muda', (SELECT left(recovery_token, 4) || ' ' || (SELECT count(*) FROM auth.sessions WHERE user_id = v_u.id)
      FROM auth.users WHERE id = v_u.id), 'dela 1');
  END LOOP;

  -- 9. quem trocou antes da migração: a mesma gravação que ela faz
  PERFORM pg_temp.quer('de antes: o ataque ainda possível', private.brizu_conta_da_entrada_whatsapp(f1)::text, v_antes::text);
  s_dela := pg_temp.sessao(v_antes, now() - interval '1 day', NULL);
  UPDATE auth.users u SET phone = u.phone WHERE u.id = v_antes;
  PERFORM pg_temp.quer('de antes: o conserto não tira ninguém', (SELECT count(*)::text FROM auth.sessions WHERE id = s_dela::uuid), '1');
  PERFORM pg_temp.quer('de antes: antigo', coalesce(private.brizu_conta_da_entrada_whatsapp(f1)::text, 'ninguém'), 'ninguém');
  PERFORM pg_temp.quer('de antes: novo', private.brizu_conta_da_entrada_whatsapp(f2)::text, v_antes::text);
  PERFORM pg_temp.quer('de antes: identidade', (SELECT identity_data ->> 'email' FROM auth.identities WHERE user_id = v_antes), 'wa_' || f2 || '@dz23.local');

  -- 10. ninguém chama as funções dos gatilhos
  SELECT count(*) INTO v_n FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
    unnest(ARRAY['private.brizu_endereco_segue_o_numero()', 'private.brizu_troca_solta_o_numero_antigo()']) f WHERE has_function_privilege(r, f, 'EXECUTE');
  PERFORM pg_temp.quer('execução', v_n::text, '0');
  RAISE NOTICE 'ok: o número que saiu da conta não abre mais a conta';
END $$;

ROLLBACK;
