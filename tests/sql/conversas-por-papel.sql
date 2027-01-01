-- Quem lê as conversas do WhatsApp (migração 20261124003360), papel por papel, pela API de verdade (sessão authenticator;
-- ver scripts/test-db-local.mjs): dona, sócia, administração, gerência e recepção leem; profissional (mesmo com a conversa
-- atribuída a ele), cliente da própria conversa, conta sem vínculo, quem saiu da equipe, equipe de outro estabelecimento e
-- quem não entrou, não.
-- 20261124003662: o telefone da conversa (whatsapp_conversations.phone) fica FORA do corte por coluna da lista de
-- clientes (20261124003661) — segue só para a equipe, por esta política (3360). Motivo: é a identidade VISÍVEL do
-- thread do inbox, lida o tempo todo por várias telas; o teto (anti-cópia-em-massa) brigaria com um inbox. Abaixo,
-- além dos papéis, a prova confere que o SUPORTE não lê a conversa: a sessão de suporte passaria no is_shop_staff (entra
-- na conta da dona), mas a política RESTRITIVA brizu_no_suporte (NOT brizu_em_suporte) barra.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE TEMP TABLE pessoas (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid(), le_a boolean, le_b boolean) ON COMMIT DROP;
INSERT INTO pessoas (nome, le_a, le_b) VALUES
  ('dona', true, false), ('sócia', true, false), ('administração', true, false), ('gerência', true, false), ('recepção', true, false),
  ('profissional', false, false), ('cliente', false, false), ('conta sem vínculo', false, false), ('ex-recepção', false, false),
  ('dona de outro', false, true), ('recepção de outro', false, true), ('profissional de outro', false, false);
GRANT SELECT ON pessoas TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM pessoas WHERE nome = _n $f$;

DO $$
DECLARE v_a uuid; v_b uuid; v_ficha uuid; v_prof uuid; v_loja uuid; v_conversa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, 'prova-conversas-' || id || '@teste.invalid' FROM pessoas;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Conversas A', 'prova-conversas-a-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona de outro'), 'Prova Conversas B', 'prova-conversas-b-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_a, pg_temp.id('sócia'), 'owner'), (v_a, pg_temp.id('administração'), 'admin'), (v_a, pg_temp.id('gerência'), 'manager'),
    (v_a, pg_temp.id('recepção'), 'reception'), (v_a, pg_temp.id('ex-recepção'), 'reception'), (v_a, pg_temp.id('profissional'), 'professional'),
    (v_b, pg_temp.id('recepção de outro'), 'reception'), (v_b, pg_temp.id('profissional de outro'), 'professional');
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_a, 'Ana', pg_temp.id('profissional')) RETURNING id INTO v_prof;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_a, 'Cliente', '11900003360', pg_temp.id('cliente')) RETURNING id INTO v_ficha;
  FOREACH v_loja IN ARRAY ARRAY[v_a, v_b] LOOP
    INSERT INTO public.whatsapp_conversations (shop_id, phone, client_id, assigned_to, assigned_professional_id)
    VALUES (v_loja, '5511900003360', CASE WHEN v_loja = v_a THEN v_ficha END,
            CASE WHEN v_loja = v_a THEN pg_temp.id('profissional') END, CASE WHEN v_loja = v_a THEN v_prof END)
    RETURNING id INTO v_conversa;
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body) VALUES (v_conversa, v_loja, 'inbound', 'prova 3360');
  END LOOP;
  SET LOCAL session_replication_role = origin;
  -- sai da equipe com os gatilhos ligados, como pela tela
  DELETE FROM public.shop_members WHERE shop_id = v_a AND user_id = pg_temp.id('ex-recepção');
  PERFORM set_config('prova.a', v_a::text, true), set_config('prova.b', v_b::text, true);
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE p record; v_loja text; v_tabela text; v_le boolean; v_n int; v_erros text := '';
BEGIN
  FOR p IN SELECT * FROM pessoas LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p.id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    FOREACH v_loja IN ARRAY ARRAY['a', 'b'] LOOP
      v_le := CASE v_loja WHEN 'a' THEN p.le_a ELSE p.le_b END;
      FOREACH v_tabela IN ARRAY ARRAY['whatsapp_conversations', 'whatsapp_messages'] LOOP
        EXECUTE format('SELECT count(*) FROM public.%I WHERE shop_id = %L', v_tabela, current_setting('prova.' || v_loja)) INTO v_n;
        IF v_n <> v_le::int THEN
          v_erros := v_erros || format(E'\n  %s em %s do estabelecimento %s: leu %s, esperado %s', p.nome, v_tabela, v_loja, v_n, v_le::int);
        END IF;
      END LOOP;
    END LOOP;
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  SET LOCAL ROLE anon;
  FOREACH v_tabela IN ARRAY ARRAY['whatsapp_conversations', 'whatsapp_messages'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tabela) INTO v_n;
      v_erros := v_erros || E'\n  quem não entrou consulta ' || v_tabela;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RESET ROLE;
  IF v_erros <> '' THEN RAISE EXCEPTION 'FALHOU: leitura das conversas:%', v_erros; END IF;
END $$;
RESET SESSION AUTHORIZATION;

-- o suporte não lê a conversa (20261124003662): monta uma sessão de suporte de verdade (um super_admin da plataforma
-- entra na conta da dona, no estabelecimento dela) e confere que ela lê 0 conversas e 0 mensagens, mesmo passando no
-- is_shop_staff como a dona — a política restritiva brizu_no_suporte barra.
DO $$
DECLARE v_plat uuid := gen_random_uuid(); v_plat_s uuid := gen_random_uuid(); v_sup uuid := gen_random_uuid(); v_aberta uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_plat, 'prova-conversas-plataforma-' || v_plat || '@teste.invalid');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_plat, 'super_admin');
  -- o suporte só entra numa conta disponível (brizu_suporte_preparar exige e-mail confirmado)
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.id('dona');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_plat_s, v_plat, now(), now(), 'aal2');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_sup, pg_temp.id('dona'), now(), now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  v_aberta := (public.brizu_suporte_preparar(v_plat, v_plat_s, pg_temp.id('dona'), current_setting('prova.a')::uuid, 'prova 3662') ->> 'id')::uuid;
  PERFORM public.brizu_suporte_ligar(v_aberta, v_sup);
  PERFORM set_config('prova.sup', v_sup::text, true);
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_tabela text; v_n int; v_erros text := '';
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated', 'session_id', current_setting('prova.sup'))::text, true);
  PERFORM set_config('brizu.sem_suporte', '', true);
  SET LOCAL ROLE authenticated;
  -- a sessão é mesmo de suporte (senão a prova não valeria)
  IF public.brizu_estado_da_sessao() <> 'suporte' THEN
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a sessão montada não é de suporte (brizu_estado_da_sessao = %)', public.brizu_estado_da_sessao();
  END IF;
  FOREACH v_tabela IN ARRAY ARRAY['whatsapp_conversations', 'whatsapp_messages'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE shop_id = %L', v_tabela, current_setting('prova.a')) INTO v_n;
    IF v_n <> 0 THEN
      v_erros := v_erros || format(E'\n  o suporte leu %s em %s; deveria ler 0', v_n, v_tabela);
    END IF;
  END LOOP;
  RESET ROLE;
  IF v_erros <> '' THEN RAISE EXCEPTION 'FALHOU: suporte lê conversa:%', v_erros; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SELECT 'conversas por papel: OK' AS resultado;
ROLLBACK;
