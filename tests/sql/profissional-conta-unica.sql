-- 20261124003120: o convite (ligar_conta_ao_profissional) e a revogação (revogar_acesso_do_profissional) do acesso do
-- profissional são uma transação só; no convite, uma conta só entra em UMA ficha da loja (exceção: a conta do
-- dono primário, que pode estar em mais de uma).
--   1) escrita direta da mesma conta em duas fichas continua possível como postgres (o dono e o Google dependem
--      disso); pelo cliente (authenticated) a 20261124003145 recusa: tests/sql/conta-do-profissional-so-pelo-servidor.sql;
--   3) revogar: membro só 'professional' -> solta e remove o membro; membro admin -> só solta;
--      ficha sem conta -> nada a fazer; ficha de outra loja -> não encontrada;
--   3b) conta esperada diferente da que a ficha tem: recusa 40001 e nada muda;
--   5) convidar (ligar_conta_ao_profissional): conta nova vira membro professional; quem já é membro mantém o
--      papel; conta já em outra ficha (23505) e ficha que já tem conta (55000) desfazem tudo, sem membro sobrando;
--      a própria conta, quem não é dono/admin e ficha de outra loja são recusados;
--   3c) quem pede e não é dono/administrador da loja (profissional, dona de outra loja): 42501, nada muda;
--   4) permissões: só service_role executa a função (anon e authenticated não).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid();
  v_dona2 uuid := gen_random_uuid(); v_novo uuid := gen_random_uuid(); v_novo2 uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_f1 uuid; v_f2 uuid; v_f3 uuid; v_f4 uuid; v_f5 uuid; v_f_adm uuid; v_f_outra uuid;
  v_r jsonb; v_erro text; v_membros integer; v_n integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-cu-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_adm, v_dona2]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CU', 'prova-cu-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova CU 2', 'prova-cu2-' || replace(v_dona2::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_ana, 'professional'), (v_loja, v_adm, 'admin'),
    (v_loja2, v_dona2, 'owner'), (v_loja2, v_ana, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'F1', v_ana) RETURNING id INTO v_f1;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F2 sem conta') RETURNING id INTO v_f2;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F3 sem conta') RETURNING id INTO v_f3;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F4 sem conta') RETURNING id INTO v_f4;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'F5 sem conta') RETURNING id INTO v_f5;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'F adm', v_adm) RETURNING id INTO v_f_adm;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja2, 'F outra loja', v_ana) RETURNING id INTO v_f_outra;
  SET LOCAL session_replication_role = origin;

  -- 1) escrita direta (o fluxo do dono e do Google): a mesma conta em duas fichas da mesma loja CONTINUA possível;
  --    a regra "uma conta, uma ficha" é do convite (ligar_conta_ao_profissional), testada abaixo
  UPDATE public.professionals SET user_id = v_ana WHERE id = v_f2;
  SELECT count(*) INTO v_n FROM public.professionals WHERE shop_id = v_loja AND user_id = v_ana;
  PERFORM pg_temp.confere(v_n = 2, 'a escrita direta da mesma conta em duas fichas deveria continuar valendo, há ' || v_n);
  UPDATE public.professionals SET user_id = NULL WHERE id = v_f2;

  -- 3) revogar
  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f1, v_ana, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'soltou')::boolean AND (v_r->>'removeu_membro')::boolean,
    'revogar a Ana (só professional) deveria soltar e remover o membro: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f1) IS NULL, 'a ficha F1 deveria ficar sem conta');
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_ana;
  PERFORM pg_temp.confere(v_membros = 0, 'a Ana não deveria mais ser membro da loja 1');
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja2 AND user_id = v_ana;
  PERFORM pg_temp.confere(v_membros = 1, 'a Ana continua membro da OUTRA loja');
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f_outra) = v_ana,
    'a ficha da outra loja continua com a conta da Ana');

  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f_adm, v_adm, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'soltou')::boolean AND NOT (v_r->>'removeu_membro')::boolean,
    'revogar quem também é admin só solta a ficha: ' || v_r::text);
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_adm AND role = 'admin';
  PERFORM pg_temp.confere(v_membros = 1, 'o administrador continua administrador');

  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f3, v_ana, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere(NOT (v_r->>'soltou')::boolean, 'ficha sem conta: nada a soltar');

  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.revogar_acesso_do_profissional(v_loja2, v_f1, v_ana, v_dona2);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: revogar ficha de outra loja deveria ser recusado';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    RESET ROLE;
  END;

  -- 3b) a ficha trocou de conta depois que o servidor leu: a revogação recusa (40001) e nada muda
  UPDATE public.professionals SET user_id = v_adm WHERE id = v_f2;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f2, v_ana, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: revogar com a conta esperada errada deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '40001' THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f2) = v_adm,
    'a ficha F2 deveria continuar com a conta que tinha (a recusa desfaz o UPDATE)');

  -- 3c) quem pede tem de ser dono ou administrador DA LOJA, conferido na própria função
  UPDATE public.professionals SET user_id = v_adm WHERE id = v_f2;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f2, v_adm, v_ana); -- a Ana é só profissional
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: um profissional não pode revogar o acesso de outro';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f2, v_adm, v_dona2); -- dona de OUTRA loja
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a dona de outra loja não pode revogar aqui';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f2) = v_adm,
    'a ficha F2 deveria continuar com a conta (pedidos sem permissão não mudam nada)');

  -- 5) o convite numa transação: ligar_conta_ao_profissional
  UPDATE public.professionals SET user_id = NULL WHERE id = v_f2;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_novo, 'prova-cu-novo-' || v_novo || '@teste.invalid', now()),
    (v_novo2, 'prova-cu-novo2-' || v_novo2 || '@teste.invalid', now());
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE service_role;
  v_r := public.ligar_conta_ao_profissional(v_loja, v_f3, v_novo, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'membro_criado')::boolean, 'conta nova deveria virar membro: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f3) = v_novo, 'a ficha F3 deveria ter a conta nova');
  PERFORM pg_temp.confere((SELECT role::text FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_novo) = 'professional',
    'o membro novo deveria ser professional');

  -- conta que já é membro com outro papel: o papel NUNCA muda
  UPDATE public.professionals SET user_id = NULL WHERE id = v_f_adm;
  SET LOCAL ROLE service_role;
  v_r := public.ligar_conta_ao_profissional(v_loja, v_f_adm, v_adm, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere(NOT (v_r->>'membro_criado')::boolean, 'quem já é membro não vira membro de novo: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT role::text FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_adm) = 'admin',
    'o administrador continua administrador depois de ligado a uma ficha');

  -- a conta já está em outra ficha da loja: 23505 e nada fica pela metade
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_adm, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a mesma conta foi ligada a duas fichas pela função';
  EXCEPTION WHEN unique_violation THEN
    RESET ROLE;
  END;

  -- a ficha já tem conta: 55000, e o membro que a chamada criaria NÃO fica criado (a transação toda volta)
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f3, v_novo2, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: ligou uma conta a uma ficha que já tinha outra';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    RESET ROLE;
  END;
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_novo2;
  PERFORM pg_temp.confere(v_membros = 0, 'a chamada que falhou não pode deixar o membro criado');

  -- a própria conta, quem pede sem permissão, ficha de outra loja
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_dona, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: ligou a própria conta de quem pede';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_novo2, v_ana);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: quem não é dono nem administrador ligou uma conta';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja2, v_f2, v_novo2, v_dona2);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: ligou a ficha de outra loja';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_novo2, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: authenticated executou o convite';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;

  -- 5a) A EXCEÇÃO: a conta do DONO PRIMÁRIO pode estar em mais de uma ficha da loja (fluxo antigo e Google
  --     Contatos); a de um profissional comum não (recusada acima, 23505). Quem liga é um administrador.
  SET LOCAL ROLE service_role;
  PERFORM public.ligar_conta_ao_profissional(v_loja, v_f4, v_dona, v_adm);
  PERFORM public.ligar_conta_ao_profissional(v_loja, v_f5, v_dona, v_adm);
  RESET ROLE;
  SELECT count(*) INTO v_n FROM public.professionals WHERE shop_id = v_loja AND user_id = v_dona;
  PERFORM pg_temp.confere(v_n = 2, 'a conta do dono primário deveria poder estar em duas fichas, há ' || v_n);
  -- revogar uma das fichas do dono: solta SÓ esta ficha e o dono continua dono (membro intacto) e na outra ficha
  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f4, v_dona, v_adm);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'soltou')::boolean AND NOT (v_r->>'removeu_membro')::boolean,
    'revogar uma das fichas do dono só solta a ficha: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT user_id FROM public.professionals WHERE id = v_f5) = v_dona, 'a outra ficha do dono continua ligada');
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_dona AND role = 'owner';
  PERFORM pg_temp.confere(v_membros = 1, 'o dono continua dono');
  -- e uma conta comum em DUAS fichas pela função: a segunda é recusada, a primeira fica
  SET LOCAL ROLE service_role;
  PERFORM public.ligar_conta_ao_profissional(v_loja, v_f4, v_novo2, v_dona);
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_novo2, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: conta comum ligada a duas fichas';
  EXCEPTION WHEN unique_violation THEN
    RESET ROLE;
  END;
  -- revogar uma conta comum que (por escrita direta) está em duas fichas: solta a ficha e o membro FICA (outra ficha usa)
  UPDATE public.professionals SET user_id = v_novo2 WHERE id = v_f2;
  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f4, v_novo2, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'soltou')::boolean AND NOT (v_r->>'removeu_membro')::boolean,
    'a conta está em outra ficha: só solta esta, o membro fica: ' || v_r::text);
  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f2, v_novo2, v_dona);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'removeu_membro')::boolean, 'a última ficha da conta comum: o membro sai: ' || v_r::text);
  -- a conta esperada nula é recusada (22023)
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f5, NULL, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: revogar sem conta esperada';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    RESET ROLE;
  END;
  UPDATE public.professionals SET user_id = NULL WHERE id = v_f5;

  -- 5b) um ADMINISTRADOR da loja também liga e revoga (não só a dona)
  SET LOCAL ROLE service_role;
  v_r := public.ligar_conta_ao_profissional(v_loja, v_f2, v_novo2, v_adm);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'membro_criado')::boolean, 'o administrador deveria conseguir ligar: ' || v_r::text);
  SET LOCAL ROLE service_role;
  v_r := public.revogar_acesso_do_profissional(v_loja, v_f2, v_novo2, v_adm);
  RESET ROLE;
  PERFORM pg_temp.confere((v_r->>'soltou')::boolean AND (v_r->>'removeu_membro')::boolean,
    'o administrador deveria conseguir revogar: ' || v_r::text);

  -- 5c) ficha desativada não recebe conta (a transação toda volta e nenhum membro sobra)
  UPDATE public.professionals SET active = false WHERE id = v_f2;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.ligar_conta_ao_profissional(v_loja, v_f2, v_novo2, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: ligou uma conta a uma ficha desativada';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    RESET ROLE;
  END;
  SELECT count(*) INTO v_membros FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_novo2;
  PERFORM pg_temp.confere(v_membros = 0, 'a ficha desativada não pode deixar membro criado');
  UPDATE public.professionals SET active = true WHERE id = v_f2;

  -- 4) permissões
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f1, v_ana, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: authenticated executou a revogação';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM public.revogar_acesso_do_profissional(v_loja, v_f1, v_ana, v_dona);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: anon executou a revogação';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END
$$;

ROLLBACK;
