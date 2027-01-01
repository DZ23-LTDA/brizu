-- 20261124003145: a conta do profissional (professionals.user_id) só é ligada ou solta pelo servidor.
-- Prova por papel, como a API vê: a sessão é authenticator (o PostgREST) com o papel do JWT. Roda como
-- supabase_admin (scripts/test-db-local.mjs) para poder fazer SET SESSION AUTHORIZATION. Tudo numa transação
-- desfeita no fim (ROLLBACK). Só em banco local/de teste: npm run test:db-local
--   Recusa (42501, com a mensagem do convite):
--     administrador com a conta do dono primário;
--     dona: INSERT com a conta de outra pessoa; UPDATE para outra conta, para NULL e pondo a própria conta numa
--     ficha que já existe; UPDATE de user_id junto de colunas legítimas (recusa inteira, nada muda);
--     levar para outra loja da mesma dona uma ficha com conta (com e sem ficha da conta no destino);
--     INSERT ... ON CONFLICT DO UPDATE mudando user_id; função SECURITY INVOKER que faz o UPDATE por ela;
--     administrador (não é o dono primário) inserindo ficha com a própria conta; dona de OUTRA loja inserindo
--     ficha na loja alheia com a própria conta; anon.
--   Recusa por permissão: save_professional_with_services (sem EXECUTE para authenticated).
--   Troca de papel: o papel authenticated não vira service_role, postgres nem supabase_admin (SET ROLE e
--   set_config('role') falham), e depois disso a gravação segue recusada.
--   Passa: dona inserindo a PRÓPRIA ficha (duas vezes: é a exceção da 3120); UPDATE que repete a mesma conta
--   junto de nome e foto; UPDATE só de nome; INSERT sem conta; levar para outra loja uma ficha sem conta; o assistente do onboarding com "eu atendo" pelo
--   caminho real da função; service_role direto e por ligar/revogar (3120); remover o membro (gatilho de
--   desligar, SECURITY DEFINER); apagar a conta em auth.users (FK ON DELETE SET NULL).
BEGIN;

CREATE TEMP TABLE r (passo text, ok boolean, detalhe text) ON COMMIT DROP;
GRANT ALL ON r TO authenticated, anon, service_role;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_func uuid := gen_random_uuid();
  v_dona2 uuid := gen_random_uuid(); v_nova uuid := gen_random_uuid(); v_fk uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_loja3 uuid; v_f1 uuid; v_f2 uuid; v_f3 uuid; v_f4 uuid; v_f5 uuid;
  v_pronta uuid; v_dono_pronta uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-cps-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_adm, v_func, v_dona2, v_nova, v_fk]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CPS', 'prova-cps-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova CPS 2', 'prova-cps2-' || replace(v_dona2::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja2;
  -- a segunda loja da MESMA dona: destino de quem tenta levar uma ficha com conta
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CPS 3', 'prova-cps3-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja3;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_adm, 'admin'), (v_loja, v_func, 'professional'),
    (v_loja, v_fk, 'professional'), (v_loja2, v_dona2, 'owner'),
    (v_loja3, v_dona, 'owner'), (v_loja3, v_func, 'professional'), (v_loja3, v_adm, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'F1', v_func) RETURNING id INTO v_f1;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F2 sem conta') RETURNING id INTO v_f2;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F3 sem conta') RETURNING id INTO v_f3;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'F4 com conta', v_adm) RETURNING id INTO v_f4;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F5 sem conta') RETURNING id INTO v_f5;
  -- a conta de F1 já tem ficha no destino; a de F4 é membro de lá, mas sem ficha
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja3, 'F1 no destino', v_func);
  SET LOCAL session_replication_role = origin;

  -- a loja PRONTA da semente (a mesma régua do assistente-comportamento.sql), para o assistente pelo caminho
  -- real; a conta do dono é solta das fichas dele aqui (como supabase_admin) para o "eu atendo" criar uma nova
  SELECT s.id, s.owner_id INTO v_pronta, v_dono_pronta
    FROM public.shops s
   WHERE s.business_type = 'barbearia' AND s.owner_id IS NOT NULL
     AND public.dz23_can_write(s.id) AND public.dz23_within_professional_limit(s.id)
     AND EXISTS (SELECT 1 FROM public.professional_services ps
                   JOIN public.professionals p ON p.id = ps.professional_id AND p.active
                   JOIN public.services sv ON sv.id = ps.service_id AND sv.active AND sv.public_visible
                  WHERE ps.shop_id = s.id)
   ORDER BY s.created_at
   LIMIT 1;
  IF v_pronta IS NULL THEN
    RAISE EXCEPTION 'sem loja pronta da semente (barbearia com escrita, vaga e vínculo agendável)';
  END IF;
  UPDATE public.professionals SET user_id = NULL WHERE shop_id = v_pronta AND user_id = v_dono_pronta;

  -- função SECURITY INVOKER que faz o UPDATE por quem chama (desfeita com a transação)
  EXECUTE $f$
    CREATE FUNCTION public.prova_cps_troca_conta(_ficha uuid, _conta uuid) RETURNS void
      LANGUAGE sql SECURITY INVOKER SET search_path TO ''
      AS 'UPDATE public.professionals SET user_id = _conta WHERE id = _ficha'
  $f$;
  GRANT EXECUTE ON FUNCTION public.prova_cps_troca_conta(uuid, uuid) TO authenticated;

  PERFORM set_config('prova.dona', v_dona::text, true);
  PERFORM set_config('prova.adm', v_adm::text, true);
  PERFORM set_config('prova.func', v_func::text, true);
  PERFORM set_config('prova.dona2', v_dona2::text, true);
  PERFORM set_config('prova.nova', v_nova::text, true);
  PERFORM set_config('prova.fk', v_fk::text, true);
  PERFORM set_config('prova.loja', v_loja::text, true);
  PERFORM set_config('prova.f1', v_f1::text, true);
  PERFORM set_config('prova.f2', v_f2::text, true);
  PERFORM set_config('prova.f3', v_f3::text, true);
  PERFORM set_config('prova.f4', v_f4::text, true);
  PERFORM set_config('prova.f5', v_f5::text, true);
  PERFORM set_config('prova.loja3', v_loja3::text, true);
  PERFORM set_config('prova.pronta', v_pronta::text, true);
  PERFORM set_config('prova.dono_pronta', v_dono_pronta::text, true);
END $$;

-- ===== a dona logada (authenticator, papel authenticated) =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dona'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('prova.loja')::uuid; v_dona uuid := current_setting('prova.dona')::uuid;
  v_func uuid := current_setting('prova.func')::uuid; v_nova uuid := current_setting('prova.nova')::uuid;
  v_f1 uuid := current_setting('prova.f1')::uuid; v_f2 uuid := current_setting('prova.f2')::uuid;
  v_f4 uuid := current_setting('prova.f4')::uuid; v_f5 uuid := current_setting('prova.f5')::uuid;
  v_loja3 uuid := current_setting('prova.loja3')::uuid;
  v_nome text; v_n integer;
BEGIN
  -- recusas: cada uma tem de dar 42501 com a mensagem do convite
  BEGIN
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Forjada', v_func);
    INSERT INTO r VALUES ('dona insere ficha com a conta de outra pessoa (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona insere ficha com a conta de outra pessoa (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET user_id = v_func WHERE id = v_f2;
    INSERT INTO r VALUES ('dona troca a conta de uma ficha (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona troca a conta de uma ficha (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET user_id = NULL WHERE id = v_f1;
    INSERT INTO r VALUES ('dona solta a conta de uma ficha (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona solta a conta de uma ficha (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET user_id = v_dona WHERE id = v_f2;
    INSERT INTO r VALUES ('dona põe a própria conta numa ficha que já existe (recusa: a exceção é só INSERT)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona põe a própria conta numa ficha que já existe (recusa: a exceção é só INSERT)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET name = 'Nome junto', user_id = v_func WHERE id = v_f2;
    INSERT INTO r VALUES ('UPDATE de user_id junto de nome (recusa inteira)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    SELECT name INTO v_nome FROM public.professionals WHERE id = v_f2;
    INSERT INTO r VALUES ('UPDATE de user_id junto de nome (recusa inteira)',
      sqlerrm LIKE '%feito pelo convite%' AND v_nome = 'F2 sem conta', sqlerrm || ' / nome: ' || v_nome);
  END;
  BEGIN
    INSERT INTO public.professionals (id, shop_id, name) VALUES (v_f2, v_loja, 'F2 sem conta')
    ON CONFLICT (id) DO UPDATE SET user_id = v_func;
    INSERT INTO r VALUES ('INSERT ... ON CONFLICT DO UPDATE mudando user_id (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('INSERT ... ON CONFLICT DO UPDATE mudando user_id (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    PERFORM public.prova_cps_troca_conta(v_f2, v_func);
    INSERT INTO r VALUES ('função SECURITY INVOKER faz o UPDATE pela dona (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('função SECURITY INVOKER faz o UPDATE pela dona (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    PERFORM public.save_professional_with_services(v_loja, v_f2, 'F2', NULL, NULL, NULL, true, v_func, '{}'::uuid[]);
    INSERT INTO r VALUES ('save_professional_with_services sem EXECUTE para authenticated (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('save_professional_with_services sem EXECUTE para authenticated (recusa)', true, sqlerrm);
  END;

  -- a dona das duas lojas leva uma ficha com conta para a outra: ligaria a conta lá sem convite
  BEGIN
    UPDATE public.professionals SET shop_id = v_loja3 WHERE id = v_f4;
    INSERT INTO r VALUES ('dona leva ficha com conta para outra loja dela (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona leva ficha com conta para outra loja dela (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET shop_id = v_loja3 WHERE id = v_f1;
    INSERT INTO r VALUES ('dona leva ficha para a loja onde a conta já tem ficha (recusa)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona leva ficha para a loja onde a conta já tem ficha (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;

  -- passam
  BEGIN
    UPDATE public.professionals SET shop_id = v_loja3 WHERE id = v_f5;
    SELECT count(*) INTO v_n FROM public.professionals WHERE id = v_f5 AND shop_id = v_loja3;
    INSERT INTO r VALUES ('dona leva ficha SEM conta para outra loja dela (passa, como antes)', v_n = 1, v_n::text);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('dona leva ficha SEM conta para outra loja dela (passa, como antes)', false, sqlerrm);
  END;
  BEGIN
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Dona uma', v_dona);
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Dona duas', v_dona);
    SELECT count(*) INTO v_n FROM public.professionals WHERE shop_id = v_loja AND user_id = v_dona;
    INSERT INTO r VALUES ('dona insere a PRÓPRIA ficha duas vezes (passa: a exceção da 3120)', v_n = 2, 'fichas da dona: ' || v_n);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('dona insere a PRÓPRIA ficha duas vezes (passa: a exceção da 3120)', false, sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET name = 'F1 novo', photo_url = NULL, user_id = v_func WHERE id = v_f1;
    SELECT name INTO v_nome FROM public.professionals WHERE id = v_f1 AND user_id = v_func;
    INSERT INTO r VALUES ('UPDATE que repete a mesma conta junto de nome e foto (passa)', v_nome = 'F1 novo', coalesce(v_nome, 'sumiu'));
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('UPDATE que repete a mesma conta junto de nome e foto (passa)', false, sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET name = 'F2 renomeada' WHERE id = v_f2;
    INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Sem conta');
    INSERT INTO r VALUES ('UPDATE só de nome e INSERT sem conta (passam)', true, NULL);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('UPDATE só de nome e INSERT sem conta (passam)', false, sqlerrm);
  END;
  -- o gatilho de desligar (SECURITY DEFINER): a dona primária remove o membro e a ficha F1 fica sem conta
  BEGIN
    DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_func;
    SELECT count(*) INTO v_n FROM public.professionals WHERE id = v_f1 AND user_id IS NULL;
    INSERT INTO r VALUES ('dona remove o membro: o gatilho de desligar solta a ficha (passa)', v_n = 1, 'fichas soltas: ' || v_n);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('dona remove o membro: o gatilho de desligar solta a ficha (passa)', false, sqlerrm);
  END;
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== um gatilho ANTERIOR troca NEW.user_id num UPDATE que não cita a coluna =====
-- Gatilho de prova, apagado no fim do bloco (e pelo ROLLBACK): roda antes do zz_ e troca a conta quando o nome é
-- o da prova. O zz_ dispara em todo UPDATE e é o último: tem de ver a troca e recusar.
CREATE FUNCTION public.prova_cps_gatilho_troca() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $f$
BEGIN
  IF NEW.name = 'Prova gatilho anterior' THEN
    NEW.user_id := current_setting('prova.adm')::uuid;  -- conta da loja: só o zz_ pode recusar
  END IF;
  RETURN NEW;
END
$f$;
CREATE TRIGGER aa_prova_cps_troca BEFORE UPDATE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION public.prova_cps_gatilho_troca();
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dona'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  UPDATE public.professionals SET name = 'Prova gatilho anterior' WHERE id = current_setting('prova.f2')::uuid;
  INSERT INTO r VALUES ('gatilho anterior troca a conta num UPDATE só de nome (recusa)', false, 'passou');
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO r VALUES ('gatilho anterior troca a conta num UPDATE só de nome (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
DROP TRIGGER aa_prova_cps_troca ON public.professionals;
DROP FUNCTION public.prova_cps_gatilho_troca();

-- ===== o administrador (membro admin, não é o dono primário) =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.adm'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (current_setting('prova.loja')::uuid, 'Adm', current_setting('prova.adm')::uuid);
  INSERT INTO r VALUES ('administrador insere ficha com a própria conta (recusa)', false, 'passou');
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO r VALUES ('administrador insere ficha com a própria conta (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== o administrador com a conta do DONO PRIMÁRIO (a exceção exige a própria conta) =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.adm'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (current_setting('prova.loja')::uuid, 'Com a conta da dona', current_setting('prova.dona')::uuid);
  INSERT INTO r VALUES ('administrador insere ficha com a conta do dono primário (recusa)', false, 'passou');
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO r VALUES ('administrador insere ficha com a conta do dono primário (recusa)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== a dona primária de OUTRA loja =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dona2'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (current_setting('prova.loja')::uuid, 'Alheia', current_setting('prova.dona2')::uuid);
  INSERT INTO r VALUES ('dona de outra loja insere ficha na loja alheia com a própria conta (recusa)', false, 'passou');
EXCEPTION WHEN others THEN
  -- recusa de um dos dois gatilhos: o guarda de loja (professionals_00_user_tenant_guard, a conta não é da loja)
  -- dispara antes do zz_ e já recusa; se um dia sair, o zz_ recusa com a mensagem do convite
  INSERT INTO r VALUES ('dona de outra loja insere ficha na loja alheia com a própria conta (recusa)',
    sqlerrm LIKE '%feito pelo convite%' OR sqlerrm = 'professional_user_must_belong_to_shop', sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== anon =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE anon;
DO $$
BEGIN
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (current_setting('prova.loja')::uuid, 'Anon', current_setting('prova.dona')::uuid);
  INSERT INTO r VALUES ('anon insere ficha com conta (recusa)', false, 'passou');
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO r VALUES ('anon insere ficha com conta (recusa)', true, sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== o papel authenticated tentando trocar de papel =====
-- A sessão aqui é do próprio papel authenticated (SET SESSION AUTHORIZATION authenticated): é o que o cliente
-- seria se pudesse rodar SQL. (A conexão do PostgREST, authenticator, pode assumir service_role porque é o
-- servidor: ela só o faz com o JWT de service_role assinado; o cliente não roda SET pela API.)
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dona'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticated;
DO $$
DECLARE v_papel text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['service_role', 'postgres', 'supabase_admin'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_papel);
      INSERT INTO r VALUES ('authenticated faz SET ROLE ' || v_papel || ' (recusa)', false, 'trocou para ' || current_user);
      EXECUTE 'RESET ROLE';
    EXCEPTION WHEN insufficient_privilege THEN
      INSERT INTO r VALUES ('authenticated faz SET ROLE ' || v_papel || ' (recusa)', true, sqlerrm);
    END;
    BEGIN
      PERFORM set_config('role', v_papel, true);
      INSERT INTO r VALUES ('authenticated faz set_config(role, ' || v_papel || ') (recusa)', false, 'trocou para ' || current_user);
      PERFORM set_config('role', 'none', true);
    EXCEPTION WHEN insufficient_privilege THEN
      INSERT INTO r VALUES ('authenticated faz set_config(role, ' || v_papel || ') (recusa)', true, sqlerrm);
    END;
  END LOOP;
  BEGIN
    -- uma conta que é da loja (o administrador), para o guarda de loja não recusar antes do zz_
    UPDATE public.professionals SET user_id = current_setting('prova.adm')::uuid WHERE id = current_setting('prova.f2')::uuid;
    INSERT INTO r VALUES ('depois das trocas recusadas, a gravação segue recusada', false, 'passou como ' || current_user);
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('depois das trocas recusadas, a gravação segue recusada', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
END $$;
RESET SESSION AUTHORIZATION;

-- ===== o dono da loja pronta: o assistente do onboarding com "eu atendo", pelo caminho real =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dono_pronta'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_r jsonb; v_n integer;
BEGIN
  v_r := public.brizu_assistente_equipe(current_setting('prova.pronta')::uuid, true, 'Dono Prova CPS', '{}'::text[]);
  SELECT count(*) INTO v_n FROM public.professionals
   WHERE shop_id = current_setting('prova.pronta')::uuid
     AND user_id = current_setting('prova.dono_pronta')::uuid AND name = 'Dono Prova CPS';
  INSERT INTO r VALUES ('assistente com "eu atendo" cria a ficha do dono ligada à conta (passa)',
    v_n = 1 AND coalesce(jsonb_array_length(v_r -> 'nao_criados'), 0) = 0, v_r::text);
EXCEPTION WHEN others THEN
  INSERT INTO r VALUES ('assistente com "eu atendo" cria a ficha do dono ligada à conta (passa)', false, sqlerrm);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== o servidor: service_role pelo PostgREST =====
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_loja uuid := current_setting('prova.loja')::uuid; v_dona uuid := current_setting('prova.dona')::uuid;
  v_nova uuid := current_setting('prova.nova')::uuid; v_f2 uuid := current_setting('prova.f2')::uuid;
  v_f3 uuid := current_setting('prova.f3')::uuid; v_n integer;
BEGIN
  BEGIN
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f3, v_nova, v_dona);
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f3, v_nova, v_dona);
    SELECT count(*) INTO v_n FROM public.professionals WHERE id = v_f3 AND user_id IS NULL;
    INSERT INTO r VALUES ('service_role liga e revoga pelo convite (passa)', v_n = 1, NULL);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('service_role liga e revoga pelo convite (passa)', false, sqlerrm);
  END;
  BEGIN
    UPDATE public.professionals SET user_id = current_setting('prova.fk')::uuid WHERE id = v_f2;
    INSERT INTO r VALUES ('service_role grava user_id direto (passa)', true, NULL);
  EXCEPTION WHEN others THEN
    INSERT INTO r VALUES ('service_role grava user_id direto (passa)', false, sqlerrm);
  END;
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== a FK ON DELETE SET NULL: o Auth apaga a conta =====
SET LOCAL ROLE supabase_auth_admin;
DELETE FROM auth.users WHERE id = current_setting('prova.fk')::uuid;
RESET ROLE;
INSERT INTO r SELECT 'apagar a conta solta a ficha pela FK (passa)', user_id IS NULL, coalesce(user_id::text, 'null')
  FROM public.professionals WHERE id = current_setting('prova.f2')::uuid;

-- ===== convive com o gatilho de DELETE da 003146 (ficha com histórico não se apaga) =====
INSERT INTO public.commissions (shop_id, professional_id, amount, status)
VALUES (current_setting('prova.loja')::uuid, current_setting('prova.f3')::uuid, 10, 'pending');
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dona'), 'role', 'authenticated')::text, true);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_f2 uuid := current_setting('prova.f2')::uuid; v_f3 uuid := current_setting('prova.f3')::uuid; v_n integer;
BEGIN
  BEGIN
    DELETE FROM public.professionals WHERE id = v_f3;
    INSERT INTO r VALUES ('dona apaga ficha com comissão (recusa da 003146)', false, 'passou');
  EXCEPTION WHEN foreign_key_violation THEN
    INSERT INTO r VALUES ('dona apaga ficha com comissão (recusa da 003146)', sqlerrm LIKE '%Desative em vez de excluir%', sqlerrm);
  END;
  BEGIN
    -- uma conta que é da loja (o administrador), para o guarda de loja não recusar antes do zz_
    UPDATE public.professionals SET user_id = current_setting('prova.adm')::uuid WHERE id = v_f3;
    INSERT INTO r VALUES ('dona liga conta à ficha com comissão (recusa desta migração)', false, 'passou');
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO r VALUES ('dona liga conta à ficha com comissão (recusa desta migração)', sqlerrm LIKE '%feito pelo convite%', sqlerrm);
  END;
  DELETE FROM public.professionals WHERE id = v_f2;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO r VALUES ('dona apaga ficha sem histórico (passa pelos dois gatilhos)', v_n = 1, v_n::text);
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== o gatilho existe, antes de tudo, e a função é SECURITY INVOKER =====
INSERT INTO r
SELECT 'gatilho ativo, BEFORE, por linha, INSERT e todo UPDATE (sem lista de colunas), função INVOKER',
       EXISTS (
         SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = 'public.professionals'::regclass
            AND t.tgname = 'zz_professionals_conta_so_pelo_servidor'
            AND t.tgenabled = 'O' AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2
            AND (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16
            AND t.tgattr::text = ''  -- sem lista de colunas: dispara em todo UPDATE
            AND NOT p.prosecdef),
       NULL;
INSERT INTO r
SELECT 'nenhum outro gatilho BEFORE de linha de professionals dispara depois do zz_ (ordem alfabética)',
       NOT EXISTS (
         SELECT 1 FROM pg_trigger t
          WHERE t.tgrelid = 'public.professionals'::regclass AND NOT t.tgisinternal
            AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2
            AND t.tgname > 'zz_professionals_conta_so_pelo_servidor'),
       (SELECT string_agg(t.tgname, ', ') FROM pg_trigger t
         WHERE t.tgrelid = 'public.professionals'::regclass AND NOT t.tgisinternal
           AND t.tgname > 'zz_professionals_conta_so_pelo_servidor');
INSERT INTO r
SELECT 'ligar e revogar (3120) só para o servidor: sem EXECUTE para authenticated e anon',
       NOT has_function_privilege('authenticated', 'public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid)', 'EXECUTE'),
       NULL;
INSERT INTO r
SELECT 'save_professional_with_services sem EXECUTE para ninguém (authenticated, anon, service_role, PUBLIC)',
       NOT has_function_privilege('authenticated', 'public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[])', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[])', 'EXECUTE')
       AND NOT has_function_privilege('service_role', 'public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[])', 'EXECUTE')
       AND NOT EXISTS (
         SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
          WHERE p.oid = 'public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[])'::regprocedure
            AND x.grantee = 0 AND x.privilege_type = 'EXECUTE'),
       NULL;

DO $$
DECLARE v_falhas text;
BEGIN
  SELECT string_agg(passo || ' -> ' || coalesce(detalhe, ''), E'\n') INTO v_falhas FROM r WHERE ok IS NOT TRUE;
  IF v_falhas IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU:\n%', v_falhas;
  END IF;
  IF (SELECT count(*) FROM r) < 38 THEN
    RAISE EXCEPTION 'FALHOU: só % passos registrados', (SELECT count(*) FROM r);
  END IF;
  RAISE NOTICE 'OK: a conta do profissional só pelo servidor (% passos)', (SELECT count(*) FROM r);
END $$;

ROLLBACK;
