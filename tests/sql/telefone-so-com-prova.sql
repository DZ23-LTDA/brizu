-- Telefone confirmado só com a prova gravada (migração 20261124003588, item 1.319):
--   fora de banco de teste, o Auth não troca nem confirma telefone sem código, em conta nenhuma (cliente, dona, recepção, profissional,
--     segundo fator, só de WhatsApp), e nada muda na conta; um SET na sessão não abre a exceção, nem uma marca sozinha;
--   com o código, a troca passa e a prova é gravada; tirar o telefone, excluir a conta e mexer no e-mail continuam passando;
--   banco de teste (as duas marcas gravadas) continua aceitando, sem prova;
--   a entrada pelo WhatsApp com o desarme falhando não deixa nada; a tentativa seguinte prova e confirma.
-- Roda como supabase_admin (simula o Auth com SET SESSION AUTHORIZATION supabase_auth_admin). As marcas do banco de teste são tiradas só
-- dentro desta transação, que é DESFEITA no fim. Só em banco local: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- o que o Auth grava; devolve 'passou' ou o erro
CREATE FUNCTION pg_temp.auth_faz(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := 'passou';
BEGIN
  SET SESSION AUTHORIZATION supabase_auth_admin;
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN v := SQLERRM;
  END;
  RESET SESSION AUTHORIZATION;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.troca_sem_codigo(_conta uuid, _fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth_faz(format('UPDATE auth.users SET phone = %L, phone_confirmed_at = now() WHERE id = %L', _fone, _conta)) $f$;
CREATE FUNCTION pg_temp.troca_com_codigo(_conta uuid, _fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.auth_faz(format('UPDATE auth.users SET phone_change = %L, phone_change_sent_at = now() - interval ''1 minute'' WHERE id = %L;
    UPDATE auth.users SET phone = %1$L, phone_change = '''', phone_confirmed_at = now() WHERE id = %2$L', _fone, _conta)) $f$;
CREATE FUNCTION pg_temp.retrato(_conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(u.phone, '-') || '/' || (u.phone_confirmed_at IS NOT NULL) || '/' || coalesce((
           SELECT p.valor FROM private.brizu_cadastro_prova_canal p WHERE p.user_id = u.id AND p.canal = 'phone'), '-') || '/' || coalesce((
           SELECT l.marca FROM private.brizu_cadastro_ligacao_pendente l WHERE l.user_id = u.id AND l.canal = 'phone'), '-')
    FROM auth.users u WHERE u.id = _conta $f$;
CREATE FUNCTION pg_temp.conta(_email text, _fone text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at)
  VALUES (gen_random_uuid(), _email, now(), _fone, CASE WHEN _fone IS NOT NULL THEN now() END) RETURNING id $f$;

DO $$
DECLARE
  v_tag constant text := left(replace(gen_random_uuid()::text, '-', ''), 12);
  v_banco constant text := current_database();
  v_cliente uuid; v_com_fone uuid; v_dona uuid; v_recepcao uuid; v_profissional uuid; v_fator uuid; v_wa uuid; v_loja uuid;
  c record;
  v_antes text;
BEGIN
  v_cliente := pg_temp.conta('p3588-cliente-' || v_tag || '@teste.invalid');
  v_com_fone := pg_temp.conta('p3588-com-fone-' || v_tag || '@teste.invalid', '5511935880001');
  v_dona := pg_temp.conta('p3588-dona-' || v_tag || '@teste.invalid');
  v_recepcao := pg_temp.conta('p3588-recepcao-' || v_tag || '@teste.invalid');
  v_profissional := pg_temp.conta('p3588-prof-' || v_tag || '@teste.invalid');
  v_fator := pg_temp.conta('p3588-fator-' || v_tag || '@teste.invalid');
  v_wa := pg_temp.conta('wa_5511935880002@dz23.local', '5511935880002');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_dona, 'P3588', 'p3588-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_recepcao, 'reception'), (v_loja, v_profissional, 'professional');
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'P', v_profissional);
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
  VALUES (gen_random_uuid(), v_fator, 'p3588', 'totp', 'verified', 's', now(), now());

  -- banco de teste, com as duas marcas: a troca passa, sem prova
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_cliente, '5511935880010') = 'passou', 'o banco de teste recusou a troca');
  PERFORM pg_temp.confere(pg_temp.retrato(v_cliente) LIKE '5511935880010/true/-/troca%', 'banco de teste: ' || pg_temp.retrato(v_cliente));
  UPDATE auth.users SET phone = NULL, phone_confirmed_at = NULL WHERE id = v_cliente;
  DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_cliente;

  -- uma marca só não basta, e a da sessão não conta
  EXECUTE format('ALTER DATABASE %I RESET app.ambiente', v_banco);
  PERFORM set_config('app.ambiente', 'local', true);
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_cliente, '5511935880011') = 'telefone_sem_codigo', 'SET na sessão abriu a exceção');
  EXECUTE format('ALTER ROLE supabase_auth_admin IN DATABASE %I SET app.ambiente = ''local''', v_banco);
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_cliente, '5511935880011') = 'telefone_sem_codigo', 'marca num papel só abriu a exceção');
  EXECUTE format('ALTER DATABASE %I SET app.ambiente = ''local''', v_banco);
  ALTER TABLE private.ambiente_local RENAME TO ambiente_local_p3588;
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_cliente, '5511935880011') = 'telefone_sem_codigo', 'a marca sem a tabela abriu a exceção');
  EXECUTE format('ALTER DATABASE %I RESET app.ambiente', v_banco);

  -- como em produção: ninguém ganha telefone sem código, e a conta fica igual
  FOR c IN SELECT * FROM (VALUES ('cliente', v_cliente), ('cliente com telefone', v_com_fone), ('dona', v_dona), ('recepção', v_recepcao),
                                 ('profissional', v_profissional)) AS t(quem, id) LOOP
    v_antes := pg_temp.retrato(c.id);
    PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(c.id, '5511935880020') = 'telefone_sem_codigo', c.quem || ': trocou sem código');
    PERFORM pg_temp.confere(pg_temp.retrato(c.id) = v_antes, c.quem || ': a recusa mudou a conta');
  END LOOP;
  -- só de WhatsApp: as guardas que já existem recusam antes desta. Segundo fator: a liberação (20261124003572), e sem ela a trava nova segura
  v_antes := pg_temp.retrato(v_wa);
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_wa, '5511935880020') <> 'passou' AND pg_temp.retrato(v_wa) = v_antes,
    'só de WhatsApp: trocou sem código');
  v_antes := pg_temp.retrato(v_fator);
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_fator, '5511935880020') NOT IN ('passou', 'telefone_sem_codigo'),
    'segundo fator: a liberação não agiu');
  ALTER TABLE auth.users DISABLE TRIGGER ab_brizu_exige_liberacao;
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_fator, '5511935880020') = 'telefone_sem_codigo', 'segundo fator: só a liberação segurava');
  ALTER TABLE auth.users ENABLE TRIGGER ab_brizu_exige_liberacao;
  PERFORM pg_temp.confere(pg_temp.retrato(v_fator) = v_antes, 'segundo fator: a recusa mudou a conta');

  -- em dois passos, como o painel do Supabase: o número entra sem confirmar, e a confirmação é recusada
  PERFORM pg_temp.confere(pg_temp.auth_faz(format('UPDATE auth.users SET phone = ''5511935880021'' WHERE id = %L', v_dona)) = 'passou',
    'número sem confirmar deveria passar');
  PERFORM pg_temp.confere(pg_temp.auth_faz(format('UPDATE auth.users SET phone_confirmed_at = now() WHERE id = %L', v_dona)) = 'telefone_sem_codigo',
    'painel: confirmou em dois passos');
  PERFORM pg_temp.confere(pg_temp.retrato(v_dona) = '5511935880021/false/-/-', 'painel: ' || pg_temp.retrato(v_dona));

  -- com o código, passa e a prova fica
  PERFORM pg_temp.confere(pg_temp.troca_com_codigo(v_cliente, '5511935880030') = 'passou', 'cliente: a troca com código foi recusada');
  PERFORM pg_temp.confere(pg_temp.retrato(v_cliente) = '5511935880030/true/11935880030/-', 'cliente com código: ' || pg_temp.retrato(v_cliente));
  PERFORM pg_temp.confere(pg_temp.troca_com_codigo(v_recepcao, '5511935880031') = 'passou'
    AND pg_temp.retrato(v_recepcao) = '5511935880031/true/11935880031/-', 'recepção com código: ' || pg_temp.retrato(v_recepcao));

  -- o que não é telefone novo continua passando
  PERFORM pg_temp.confere(pg_temp.troca_sem_codigo(v_cliente, '+55 11 93588-0030') = 'passou', 'o mesmo número em outro formato foi recusado');
  PERFORM pg_temp.confere(pg_temp.auth_faz(format('UPDATE auth.users SET email = %L, email_confirmed_at = now() WHERE id = %L',
    'p3588-outro-' || v_tag || '@teste.invalid', v_com_fone)) = 'passou', 'a troca de e-mail foi recusada');
  PERFORM pg_temp.confere(pg_temp.auth_faz(format('UPDATE auth.users SET phone = NULL WHERE id = %L', v_com_fone)) = 'passou',
    'tirar o telefone foi recusado');
  PERFORM pg_temp.confere(pg_temp.auth_faz(format('UPDATE auth.users SET phone = ''a1b2c3d4e5f6a7b'', deleted_at = now() WHERE id = %L', v_recepcao)) = 'passou',
    'a exclusão da conta foi recusada');
END $$;

-- ── a entrada pelo WhatsApp com o desarme falhando ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_conta uuid := pg_temp.conta('wa_5511935880040@dz23.local');
  v_segura uuid := gen_random_uuid();
  v_def constant text := pg_get_functiondef('private.brizu_cadastro_desarmar_conta(uuid)'::regprocedure);
  v_erro text := 'passou';
BEGIN
  -- outra conta só segurava o número, sem confirmar: a falha também não o tira dela
  INSERT INTO auth.users (id, email, email_confirmed_at, phone) VALUES (v_segura, 'p3588-segura-' || v_segura || '@teste.invalid', now(), '5511935880040');
  EXECUTE $f$CREATE OR REPLACE FUNCTION private.brizu_cadastro_desarmar_conta(_user_id uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
    AS $g$ BEGIN RAISE EXCEPTION 'falha simulada do desarme' USING ERRCODE = '55P03'; END $g$ $f$;
  BEGIN
    PERFORM public.brizu_confirmar_telefone_whatsapp(v_conta, '5511935880040');
  EXCEPTION WHEN object_not_in_prerequisite_state THEN v_erro := SQLERRM;
  END;
  PERFORM pg_temp.confere(v_erro = 'sem_desarme', 'o desarme que falha deveria dar erro: ' || v_erro);
  PERFORM pg_temp.confere(pg_temp.retrato(v_conta) = '-/false/-/-', 'a falha deixou sobra: ' || pg_temp.retrato(v_conta));
  PERFORM pg_temp.confere(pg_temp.retrato(v_segura) LIKE '5511935880040/false/%', 'a falha mexeu na outra conta: ' || pg_temp.retrato(v_segura));

  EXECUTE v_def;
  PERFORM pg_temp.confere(public.brizu_confirmar_telefone_whatsapp(v_conta, '5511935880040') = 'confirmado', 'a segunda tentativa não entrou');
  PERFORM pg_temp.confere(pg_temp.retrato(v_conta) = '5511935880040/true/11935880040/-', 'segunda tentativa: ' || pg_temp.retrato(v_conta));
END $$;

ROLLBACK;
