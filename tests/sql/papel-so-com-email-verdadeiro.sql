-- Quem herda um número não entra na conta de quem administra, e papel não nasce em conta só de telefone (20261124003377).
--
-- Prova:
--   * O ATAQUE: conta wa_<telefone> com papel (dona, equipe, ficha de profissional, plataforma) e o código certo de quem
--     herdou o número: conta_com_papel, sem prova gravada, sem ficha ligada e sem NENHUMA mudança na conta;
--   * a cliente sem papel entra como antes;
--   * nenhuma porta dá papel a conta só de telefone, sem e-mail confirmado ou excluída: criar estabelecimento, posse, troca
--     de dona, equipe, ficha, papel de plataforma e convite de equipe. O convite recusado não é gasto;
--   * a conta convidada pelo Auth, ainda sem abrir, continua valendo (a plataforma cria a loja assim); com senha, não;
--   * o desarme apaga sessão, fator e chave de acesso também da conta sem senha.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.conta(_email text, _confirmado boolean DEFAULT true) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at)
  VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', _email, '',
          CASE WHEN _confirmado THEN now() END)
  RETURNING id
$f$;

-- roda o comando e devolve 'ok' ou a mensagem da recusa, sem deixar nada do comando recusado
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'ok';
EXCEPTION WHEN raise_exception THEN
  RETURN SQLERRM;
END $f$;

CREATE FUNCTION pg_temp.recusa(_porta text, _sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v text := pg_temp.tenta(_sql);
BEGIN
  IF v <> 'CONTA_SEM_EMAIL_CONFIRMADO' THEN RAISE EXCEPTION 'porta aberta (%): %', _porta, v; END IF;
END $f$;

DO $$
DECLARE
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_dona uuid; v_nova uuid; v_wa uuid; v_solta uuid; v_convidada uuid; v_cliente uuid; v_x uuid;
  v_loja uuid; v_catalogo uuid; v_prof uuid; v_ficha uuid;
  v_antes jsonb; v_caso text; v_r text; v_n int := 0;
  v_fone text;
BEGIN
  v_dona := pg_temp.conta('dona-' || v_tag || '@teste.invalid');
  v_nova := pg_temp.conta('nova-' || v_tag || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_dona, 'Prova 3377', 'prova-3377-' || v_tag) RETURNING id INTO v_loja;

  -- o ataque, com o papel de antes da trava (gravado sem gatilhos)
  FOREACH v_caso IN ARRAY ARRAY['dona', 'recepcao', 'profissional', 'plataforma'] LOOP
    v_n := v_n + 1;
    v_fone := '551197333770' || v_n;
    v_wa := pg_temp.conta('wa_' || v_fone || '@dz23.local');
    SET LOCAL session_replication_role = replica;
    CASE v_caso
      WHEN 'dona' THEN INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_wa, 'Herdada', 'herdada-' || v_tag);
      WHEN 'recepcao' THEN INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_wa, 'reception');
      WHEN 'profissional' THEN INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Pro', v_wa);
      ELSE INSERT INTO public.user_roles (user_id, role) VALUES (v_wa, 'super_admin');
    END CASE;
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ficha ' || v_n, right(v_fone, 11)) RETURNING id INTO v_ficha;
    SET LOCAL session_replication_role = origin;
    SELECT to_jsonb(u) INTO v_antes FROM auth.users u WHERE u.id = v_wa;
    IF public.brizu_whatsapp_de_quem_administra(v_fone) IS NOT TRUE THEN RAISE EXCEPTION '%: a pergunta do login não viu o papel', v_caso; END IF;
    v_r := public.brizu_confirmar_telefone_whatsapp(v_wa, v_fone);
    IF v_r <> 'conta_com_papel' THEN RAISE EXCEPTION '%: quem herdou o número entrou (%)', v_caso, v_r; END IF;
    IF (SELECT to_jsonb(u) FROM auth.users u WHERE u.id = v_wa) IS DISTINCT FROM v_antes
       OR EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal WHERE user_id = v_wa AND canal = 'phone')
       OR (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL THEN
      RAISE EXCEPTION '%: a tentativa recusada mudou alguma coisa', v_caso;
    END IF;
  END LOOP;

  -- cliente sem papel: como antes
  v_cliente := pg_temp.conta('wa_5511973337790@dz23.local');
  IF public.brizu_whatsapp_de_quem_administra('5511973337790')
     OR public.brizu_whatsapp_de_quem_administra('5511973337799')
     OR public.brizu_confirmar_telefone_whatsapp(v_cliente, '5511973337790') <> 'confirmado' THEN
    RAISE EXCEPTION 'a cliente sem papel deixou de entrar pelo código';
  END IF;

  -- nenhuma porta: conta só de telefone, e-mail sem confirmar, conta excluída e convite com senha
  v_solta := pg_temp.conta('solta-' || v_tag || '@teste.invalid', false);
  v_convidada := pg_temp.conta('convite-' || v_tag || '@teste.invalid', false);
  INSERT INTO public.shops (ramos, owner_id, name, slug, claim_status) VALUES (ARRAY['barbearia'], v_dona, 'Catálogo', 'catalogo-' || v_tag, 'invited') RETURNING id INTO v_catalogo;
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, expires_at, status) VALUES (v_catalogo, 'hash-' || v_tag, now() + interval '1 day', 'active');
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Sem conta') RETURNING id INTO v_prof;
  FOREACH v_x IN ARRAY ARRAY[v_cliente, v_solta] LOOP
    PERFORM pg_temp.recusa('estabelecimento novo', format('INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY[''barbearia''], %L, ''N'', ''n-%s'')', v_x, v_tag));
    PERFORM pg_temp.recusa('troca de dona', format('UPDATE public.shops SET owner_id = %L WHERE id = %L', v_x, v_loja));
    PERFORM pg_temp.recusa('equipe', format('INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (%L, %L, ''reception'')', v_loja, v_x));
    -- a ficha exige vínculo com a loja: com o vínculo (gravado sem gatilhos), quem recusa é a regra do e-mail
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_x, 'reception');
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.recusa('ficha nova', format('INSERT INTO public.professionals (shop_id, name, user_id) VALUES (%L, ''P'', %L)', v_loja, v_x));
    PERFORM pg_temp.recusa('ficha existente', format('UPDATE public.professionals SET user_id = %L WHERE id = %L', v_x, v_prof));
    PERFORM pg_temp.recusa('ligar conta', format('SELECT public.ligar_conta_ao_profissional(%L, %L, %L, %L)', v_loja, v_prof, v_x, v_dona));
    DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_x;
    PERFORM pg_temp.recusa('plataforma', format('INSERT INTO public.user_roles (user_id, role) VALUES (%L, ''super_admin'')', v_x));
    SELECT r.error INTO v_r FROM public.redeem_shop_claim_invite('hash-' || v_tag, v_x) r;
    IF v_r IS DISTINCT FROM 'email_not_confirmed'
       OR (SELECT status FROM public.shop_claim_invites WHERE shop_id = v_catalogo) <> 'active' THEN
      RAISE EXCEPTION 'posse: esperava recusar sem gastar o convite, veio %', v_r;
    END IF;
  END LOOP;
  -- criar a empresa pela tela: aceitava telefone confirmado
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cliente, 'role', 'authenticated')::text, true);
  PERFORM pg_temp.recusa('criar empresa', format('SELECT public.brizu_criar_empresa(''Minha empresa'', ''empresa-%s'', ARRAY[''barbearia''])', v_tag));
  PERFORM set_config('request.jwt.claims', '', true);
  -- o convite de equipe já exigia o e-mail do convite, confirmado
  INSERT INTO public.convites_de_equipe (shop_id, email, papel, token_hash, criado_por, expira_em)
  VALUES (v_loja, 'nova-' || v_tag || '@teste.invalid', 'reception', 'equipe-' || v_tag, v_dona, now() + interval '1 day');
  v_r := public.brizu_aceitar_convite_de_equipe('equipe-' || v_tag, v_cliente) ->> 'erro';
  IF v_r IS DISTINCT FROM 'outra_conta' OR NOT EXISTS (SELECT 1 FROM public.convites_de_equipe WHERE token_hash = 'equipe-' || v_tag) THEN
    RAISE EXCEPTION 'convite de equipe: esperava recusar sem gastar, veio %', v_r;
  END IF;

  -- quem pode: e-mail confirmado, e a conta convidada que ainda não abriu o convite
  IF (public.brizu_aceitar_convite_de_equipe('equipe-' || v_tag, v_nova) ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'a conta com e-mail confirmado deixou de aceitar o convite';
  END IF;
  PERFORM pg_temp.recusa('sem convite', format('UPDATE public.shops SET owner_id = %L WHERE id = %L', v_convidada, v_loja));
  UPDATE auth.users SET invited_at = now(), encrypted_password = 'x' WHERE id = v_convidada;
  PERFORM pg_temp.recusa('convite com senha', format('UPDATE public.shops SET owner_id = %L WHERE id = %L', v_convidada, v_loja));
  UPDATE auth.users SET encrypted_password = '' WHERE id = v_convidada;
  UPDATE public.shops SET owner_id = v_convidada WHERE id = v_loja;
  UPDATE auth.users SET deleted_at = now() WHERE id = v_nova;
  PERFORM pg_temp.recusa('conta excluída', format('UPDATE public.shops SET owner_id = %L WHERE id = %L', v_nova, v_loja));

  -- o desarme da conta sem senha
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (gen_random_uuid(), v_solta, now(), now());
  -- de antes da 20261124003538, que hoje recusaria os dois
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) VALUES (gen_random_uuid(), v_solta, 'totp', 'verified', now(), now());
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v_solta, 'prova-3377-' || v_tag, 'prova');
  SET LOCAL session_replication_role = origin;
  PERFORM private.brizu_cadastro_desarmar_conta(v_solta);
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_solta) OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_solta)
     OR EXISTS (SELECT 1 FROM public.user_passkeys WHERE user_id = v_solta) THEN
    RAISE EXCEPTION 'o desarme deixou a sessão, o fator ou a chave de acesso da conta sem senha';
  END IF;

  RAISE NOTICE 'papel-so-com-email-verdadeiro OK';
END $$;

ROLLBACK;
