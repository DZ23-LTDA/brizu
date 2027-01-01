-- Conta com segundo fator: cadastrar e remover chave de acesso pedem a conferência da sessão (20261124003575).
--
-- Prova, chamando como o servidor (service_role):
--   * o ATAQUE: sessão aberta agora, só com a senha, não cadastra nem remove chave de dona, sócia, administração, gerência, recepção,
--     profissional, cliente final e super administração que tenham o código por e-mail ou o aplicativo; e nada fica gravado;
--   * também não vale: conferência de 20 minutos, a de outra sessão da conta, a sessão de outra conta, a encerrada, a do suporte e nenhuma;
--   * quem provou o fator nesta sessão, por qualquer meio, cadastra e remove; conta sem segundo fator não muda;
--   * a primeira chave de quem só usa o código por e-mail: com ou sem ela, a pessoa entra, e tira a chave quando quiser;
--   * com o suporte aberto, ninguém mexe nas chaves, com ou sem segundo fator;
--   * não há outra porta: nem o servidor grava, apaga ou troca a chave direto na tabela, e a API não chama as funções.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
-- um pedido do servidor: a resposta, ou o erro
CREATE FUNCTION pg_temp.servidor(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLERRM;
  END;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.cadastra(_conta uuid, _sessao uuid, _credencial text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT public.brizu_cadastrar_chave(%L, %L, %L, ''k'', 0, ''{internal}'', ''Celular'')',
                                 _conta, _sessao, coalesce(_credencial, gen_random_uuid()::text))); $f$;
CREATE FUNCTION pg_temp.remove(_conta uuid, _chave uuid, _sessao uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT public.brizu_remover_chave(%L, %L, %L)', _conta, _chave, _sessao)); $f$;
CREATE FUNCTION pg_temp.entra(_conta uuid, _meio text DEFAULT NULL, _ha interval DEFAULT '1 minute') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (v, _conta, now(), now(), CASE WHEN _meio = 'totp' THEN 'aal2' ELSE 'aal1' END::auth.aal_level);
  INSERT INTO auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
  VALUES (gen_random_uuid(), v, now(), now(), 'password');
  IF _meio = 'totp' THEN
    INSERT INTO auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
    VALUES (gen_random_uuid(), v, clock_timestamp() - _ha, clock_timestamp() - _ha, 'totp');
  ELSIF _meio IS NOT NULL THEN
    INSERT INTO private.brizu_sessao_confirmada (session_id, user_id, meio, confirmada_em) VALUES (v, _conta, _meio, clock_timestamp() - _ha);
  END IF;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.conta(_fator text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password) VALUES (v, 'chave3575-' || v || '@teste.invalid', now(), 'dela');
  IF _fator = 'email' THEN INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v);
  ELSIF _fator = 'aplicativo' THEN
    INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
    VALUES (gen_random_uuid(), v, 'dela', 'totp', 'verified', 's', now(), now());
  END IF;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.chaves(_conta uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT count(*)::text FROM public.user_passkeys WHERE user_id = _conta; $f$;

-- ── cada papel, com cada fator ───────────────────────────────────────────────────────────
DO $$
DECLARE
  v_papel text; v_fator text; v_meio text; v_id uuid; v_s uuid; v_caso text; v_k uuid; v_nome text;
  v_loja uuid := gen_random_uuid(); v_estranho uuid := pg_temp.conta('email');
BEGIN
  INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (v_loja, ARRAY['barbearia'], pg_temp.conta('nenhum'), 'Prova 3575', 'prova-3575-' || v_loja, 'active', now() + interval '7 days', 'America/Sao_Paulo');
  FOREACH v_papel IN ARRAY ARRAY['owner', 'admin', 'manager', 'reception', 'professional', 'cliente', 'super_admin'] LOOP
    FOREACH v_fator IN ARRAY ARRAY['email', 'aplicativo', 'nenhum'] LOOP
      v_id := pg_temp.conta(v_fator);
      v_nome := v_papel || ' com ' || v_fator;
      IF v_papel = 'super_admin' THEN INSERT INTO public.user_roles (user_id, role) VALUES (v_id, 'super_admin');
      ELSIF v_papel <> 'cliente' THEN
        INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_id, v_papel::public.member_role);
      END IF;
      v_meio := CASE v_fator WHEN 'email' THEN 'codigo_email' WHEN 'aplicativo' THEN 'totp' END;
      INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v_id, 'antiga-' || v_id, 'k') RETURNING id INTO v_k;

      IF v_fator = 'nenhum' THEN
        v_s := pg_temp.entra(v_id);
        PERFORM pg_temp.quer(v_nome || ': cadastra como antes', pg_temp.cadastra(v_id, v_s), 'cadastrada');
        PERFORM pg_temp.quer(v_nome || ': remove como antes', pg_temp.remove(v_id, v_k, v_s), 'removida');
        CONTINUE;
      END IF;

      FOREACH v_caso IN ARRAY ARRAY['só com a senha', 'conferida há 20 minutos', 'de outra conta', 'nenhuma', 'encerrada'] LOOP
        v_s := CASE v_caso
          WHEN 'só com a senha' THEN pg_temp.entra(v_id)
          WHEN 'conferida há 20 minutos' THEN pg_temp.entra(v_id, v_meio, '20 minutes')
          WHEN 'de outra conta' THEN pg_temp.entra(v_estranho, 'codigo_email')
          WHEN 'encerrada' THEN pg_temp.entra(v_id, v_meio) END;
        IF v_caso = 'encerrada' THEN DELETE FROM auth.sessions WHERE id = v_s;
        -- a dona conferiu agora, noutra sessão: não vale para esta
        ELSE PERFORM pg_temp.entra(v_id, v_meio);
        END IF;
        PERFORM pg_temp.quer('ATAQUE: ' || v_nome || ', cadastrar com sessão ' || v_caso, pg_temp.cadastra(v_id, v_s), 'confirmar');
        PERFORM pg_temp.quer('ATAQUE: ' || v_nome || ', remover com sessão ' || v_caso, pg_temp.remove(v_id, v_k, v_s), 'confirmar');
      END LOOP;
      PERFORM pg_temp.quer(v_nome || ': só a chave dela continua lá', pg_temp.chaves(v_id), '1');

      FOREACH v_caso IN ARRAY ARRAY[v_meio, 'chave', 'recuperacao'] LOOP
        v_s := pg_temp.entra(v_id, v_caso);
        PERFORM pg_temp.quer(v_nome || ': cadastra, conferida por ' || v_caso, pg_temp.cadastra(v_id, v_s, v_caso || v_id), 'cadastrada');
        PERFORM pg_temp.quer(v_nome || ': remove, conferida por ' || v_caso,
          pg_temp.remove(v_id, (SELECT k.id FROM public.user_passkeys k WHERE k.credential_id = v_caso || v_id), v_s), 'removida');
      END LOOP;
      PERFORM pg_temp.quer(v_nome || ': chave de outra conta', pg_temp.remove(v_estranho, v_k, pg_temp.entra(v_estranho, 'codigo_email')), 'nao_encontrada');
    END LOOP;
  END LOOP;

  -- com o código por e-mail ligado, o aplicativo sozinho não basta, como na entrada
  v_id := pg_temp.conta('email');
  PERFORM pg_temp.quer('ATAQUE: aplicativo em conta com o código por e-mail', pg_temp.cadastra(v_id, pg_temp.entra(v_id, 'totp')), 'confirmar');
END $$;

-- ── a primeira chave não prende ninguém ──────────────────────────────────────────────────
DO $$
DECLARE v_id uuid := pg_temp.conta('email'); v_s uuid; v_k uuid;
BEGIN
  v_s := pg_temp.entra(v_id);
  PERFORM pg_temp.quer('primeira chave: a tela pede o código', public.brizu_chave_pede_fator(v_id, v_s)::text, 'true');
  PERFORM pg_temp.quer('primeira chave: sem o código, nada', pg_temp.cadastra(v_id, v_s), 'confirmar');
  -- digita o código que chegou no e-mail, nesta mesma sessão
  PERFORM public.brizu_pedir_codigo_do_segundo_fator(v_id, v_s, repeat('c', 64));
  PERFORM pg_temp.quer('primeira chave: confere o código', public.brizu_conferir_codigo_do_segundo_fator(v_id, v_s, repeat('c', 64), false)::text, 'true');
  PERFORM pg_temp.quer('primeira chave: a tela não pede mais', public.brizu_chave_pede_fator(v_id, v_s)::text, 'false');
  PERFORM pg_temp.quer('primeira chave: cadastra', pg_temp.cadastra(v_id, v_s, 'primeira-' || v_id), 'cadastrada');
  SELECT k.id INTO v_k FROM public.user_passkeys k WHERE k.user_id = v_id;

  -- o código por e-mail continua sendo o segundo fator, e a chave também entra
  PERFORM pg_temp.quer('depois da chave: o fator é o mesmo', public.brizu_segundo_fator_da_conta(v_id), 'email');
  v_s := pg_temp.entra(v_id);
  PERFORM pg_temp.quer('depois da chave: entra com ela', public.brizu_sessao_por_chave(v_id, v_s)::text, 'true');
  PERFORM pg_temp.quer('depois da chave: quem entrou com ela tira a única', pg_temp.remove(v_id, v_k, v_s), 'removida');
  PERFORM pg_temp.quer('sem a chave: o código continua pedido', public.brizu_segundo_fator_da_conta(v_id), 'email');
END $$;

-- ── o suporte ────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_fator text; v_id uuid; v_s uuid; v_dela uuid; v_k uuid; v_acesso uuid;
BEGIN
  FOREACH v_fator IN ARRAY ARRAY['email', 'nenhum'] LOOP
    v_id := pg_temp.conta(v_fator);
    INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v_id, 'suporte-' || v_id, 'k') RETURNING id INTO v_k;
    v_s := pg_temp.entra(v_id, 'suporte');
    v_dela := pg_temp.entra(v_id, 'codigo_email');
    INSERT INTO private.brizu_sessoes_de_suporte (user_id, ator, ator_sessao, motivo, session_id, vale_ate)
    VALUES (v_id, gen_random_uuid(), gen_random_uuid(), 'prova 3575', v_s, now() + interval '30 minutes') RETURNING id INTO v_acesso;
    PERFORM pg_temp.quer('ATAQUE: suporte cadastra, fator ' || v_fator, pg_temp.cadastra(v_id, v_s),
                         CASE v_fator WHEN 'email' THEN 'confirmar' ELSE 'suporte_aberto' END);
    PERFORM pg_temp.quer('ATAQUE: suporte remove, fator ' || v_fator, pg_temp.remove(v_id, v_k, v_s),
                         CASE v_fator WHEN 'email' THEN 'confirmar' ELSE 'suporte_aberto' END);
    PERFORM pg_temp.quer('com o suporte aberto, nem a pessoa cadastra', pg_temp.cadastra(v_id, v_dela), 'suporte_aberto');
    PERFORM pg_temp.quer('com o suporte aberto, nem a pessoa remove', pg_temp.remove(v_id, v_k, v_dela), 'suporte_aberto');
    PERFORM pg_temp.quer('a chave dela ficou', pg_temp.chaves(v_id), '1');
    UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE id = v_acesso;
    PERFORM pg_temp.quer('suporte encerrado: a pessoa volta a cadastrar', pg_temp.cadastra(v_id, v_dela), 'cadastrada');
    IF v_fator = 'email' THEN
      PERFORM pg_temp.quer('ATAQUE: sessão do suporte já encerrado', pg_temp.cadastra(v_id, v_s), 'confirmar');
    END IF;
  END LOOP;
END $$;

-- ── nenhuma outra porta ──────────────────────────────────────────────────────────────────
DO $$
DECLARE v_id uuid := pg_temp.conta('email'); v_k uuid; v_sql text; v_papel text; f regprocedure;
BEGIN
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v_id, 'direta-' || v_id, 'k') RETURNING id INTO v_k;
  FOREACH v_sql IN ARRAY ARRAY[
    format('INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (%L, ''x'', ''k'') RETURNING ''entrou''', v_id),
    format('DELETE FROM public.user_passkeys WHERE id = %L RETURNING ''saiu''', v_k),
    format('UPDATE public.user_passkeys SET public_key = ''outra'' WHERE id = %L RETURNING ''trocou''', v_k),
    format('UPDATE public.user_passkeys SET credential_id = ''outra'' WHERE id = %L RETURNING ''trocou''', v_k),
    format('UPDATE public.user_passkeys SET user_id = %L WHERE id = %L RETURNING ''trocou''', pg_temp.conta('nenhum'), v_k)] LOOP
    PERFORM pg_temp.quer('ATAQUE: direto na tabela, ' || v_sql, pg_temp.servidor(v_sql), 'permission denied for table user_passkeys');
  END LOOP;
  PERFORM pg_temp.quer('o uso da chave continua gravado', pg_temp.servidor(
    format('UPDATE public.user_passkeys SET counter = 7, last_used_at = now() WHERE id = %L RETURNING counter::text', v_k)), '7');

  FOREACH f IN ARRAY ARRAY['public.brizu_chave_pede_fator(uuid,uuid)', 'public.brizu_remover_chave(uuid,uuid,uuid)',
                           'public.brizu_cadastrar_chave(uuid,uuid,text,text,bigint,text[],text)']::regprocedure[] LOOP
    FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_papel, f, 'EXECUTE') THEN RAISE EXCEPTION 'ATAQUE: % executa %', v_papel, f; END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN RAISE EXCEPTION 'o servidor não executa %', f; END IF;
  END LOOP;
  IF to_regprocedure('public.brizu_remover_chave(uuid,uuid)') IS NOT NULL THEN RAISE EXCEPTION 'sobrou a remoção que não confere a sessão'; END IF;
END $$;

ROLLBACK;
