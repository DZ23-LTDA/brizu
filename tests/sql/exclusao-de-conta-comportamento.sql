-- Comportamento das funções de banco que APAGAM conta (correção 11, lote 2f):
--   excluir_conta_de_cliente(_user_id, _pedido_id)      (o próprio cliente)
--   concluir_pedido_de_exclusao(_pedido_id, _ator, ...) (a plataforma)
-- Os testes TS (exclusao-de-conta, platform-exclusoes) provam só a delegação;
-- aqui as funções REAIS rodam com usuários e pedidos criados nesta transação e
-- o teste confere o que fica em auth.users, account_deletion_requests e
-- platform_audit_log — inclusive que um impedimento não muda nada.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_u uuid;
  v_id uuid;
  r text;
  rec record;
  -- cria usuário + pedido pendente; devolve o id do pedido
  v_n integer := 0;
BEGIN
  SELECT s.id INTO v_loja FROM public.shops s ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'pré-condição: é precisa uma loja no banco local'; END IF;

  -- usuários de teste (ids fixos, e-mails .invalid)
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('a0000000-0000-4000-8000-000000000001', 'cliente-livre@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000002', 'cliente-com-loja@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000003', 'cliente-com-assinatura@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000004', 'cliente-com-concessao@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000005', 'cliente-membro@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000006', 'cliente-assinatura-cancelada@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000007', 'cliente-de-outro-pedido@teste.invalid', now()),
    ('a0000000-0000-4000-8000-000000000009', 'admin@teste.invalid', now());
  -- pedidos pendentes, um por usuário
  INSERT INTO public.account_deletion_requests (id, user_id, tipo, email, motivo)
  SELECT ('b0000000-0000-4000-8000-00000000000' || n)::uuid,
         ('a0000000-0000-4000-8000-00000000000' || n)::uuid,
         'pendente', 'pessoa' || n || '@teste.invalid', 'motivo ' || n
    FROM generate_series(1, 7) n;

  -- vínculos que impedem
  UPDATE public.shops SET owner_id = 'a0000000-0000-4000-8000-000000000002' WHERE id = v_loja;
  INSERT INTO public.stripe_subscriptions (user_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status)
  VALUES ('a0000000-0000-4000-8000-000000000003', 'sub_teste_ativa', 'cus_teste_a', 'prod_t', 'price_t', 'active'),
         ('a0000000-0000-4000-8000-000000000006', 'sub_teste_cancelada', 'cus_teste_b', 'prod_t', 'price_t', 'canceled');
  INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by)
  VALUES (v_loja, 'pro', 'manual', 'grant', 'a0000000-0000-4000-8000-000000000004');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, 'a0000000-0000-4000-8000-000000000005', 'reception');
  -- cada caso com UM vínculo só: os gatilhos de papel (trg_shops_papel_do_dono,
  -- trg_shop_members_papel) dão papel ao dono e ao membro, e o dono vira membro;
  -- tira essas sobras para que cada regra seja a única a barrar o seu caso
  DELETE FROM public.shop_members WHERE user_id = 'a0000000-0000-4000-8000-000000000002';
  DELETE FROM public.user_roles
   WHERE user_id IN ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003',
                     'a0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000005');
  IF EXISTS (SELECT 1 FROM public.user_roles
              WHERE user_id IN ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000005'))
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = 'a0000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'pré-condição: não deu para isolar os vínculos de cada caso';
  END IF;
END $$;

-- ===== permissões: só o servidor =====
DO $$
BEGIN
  -- assinaturas com _so_conferir (migração 20261124002010)
  IF has_function_privilege('anon', 'public.excluir_conta_de_cliente(uuid,uuid,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.excluir_conta_de_cliente(uuid,uuid,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.concluir_pedido_de_exclusao(uuid,uuid,text,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.concluir_pedido_de_exclusao(uuid,uuid,text,boolean,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'as funções que apagam conta não podem ser executáveis por anon/authenticated';
  END IF;
END $$;

-- ===== excluir_conta_de_cliente =====
DO $$
DECLARE r text; rec record;
BEGIN
  -- cliente sem vínculo: apaga a conta e fecha o pedido SEM dado pessoal
  r := public.excluir_conta_de_cliente('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001');
  IF r IS DISTINCT FROM 'excluida' THEN RAISE EXCEPTION 'cliente sem vínculo deveria ser excluída: %', r; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = 'a0000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'a conta do cliente não foi apagada';
  END IF;
  SELECT * INTO STRICT rec FROM public.account_deletion_requests WHERE id = 'b0000000-0000-4000-8000-000000000001';
  IF rec.status IS DISTINCT FROM 'concluida' OR rec.completed_at IS NULL OR rec.email IS NOT NULL OR rec.motivo IS NOT NULL THEN
    RAISE EXCEPTION 'o pedido deveria fechar sem dado pessoal: % % % %', rec.status, rec.completed_at, rec.email, rec.motivo;
  END IF;
  -- repetir: o pedido já fechou, nada muda
  r := public.excluir_conta_de_cliente('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001');
  IF r IS DISTINCT FROM 'concluida' THEN RAISE EXCEPTION 'pedido fechado deveria devolver o status: %', r; END IF;

  -- vínculo (loja, equipe, assinatura, concessão): nada é apagado nem fechado
  FOR rec IN SELECT * FROM (VALUES ('2', 'loja'), ('3', 'assinatura'), ('4', 'concessão'), ('5', 'equipe')) v(n, nome) LOOP
    r := public.excluir_conta_de_cliente(('a0000000-0000-4000-8000-00000000000' || rec.n)::uuid,
                                         ('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid);
    IF r IS DISTINCT FROM 'vinculo' THEN RAISE EXCEPTION 'cliente com % deveria dar vinculo: %', rec.nome, r; END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = ('a0000000-0000-4000-8000-00000000000' || rec.n)::uuid) THEN
      RAISE EXCEPTION 'cliente com % teve a conta apagada', rec.nome;
    END IF;
    IF (SELECT row(status, email) FROM public.account_deletion_requests
         WHERE id = ('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid)
       IS DISTINCT FROM row('pendente'::text, ('pessoa' || rec.n || '@teste.invalid')::text) THEN
      RAISE EXCEPTION 'cliente com %: o pedido não podia mudar', rec.nome;
    END IF;
  END LOOP;

  -- papel que não é de cliente adia; papel de cliente não
  INSERT INTO public.user_roles (user_id, role) VALUES ('a0000000-0000-4000-8000-000000000007', 'admin');
  r := public.excluir_conta_de_cliente('a0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000007');
  IF r IS DISTINCT FROM 'vinculo' THEN RAISE EXCEPTION 'papel admin deveria dar vinculo: %', r; END IF;

  -- o pedido tem de ser DO usuário: pedido de outra pessoa não serve
  r := public.excluir_conta_de_cliente('a0000000-0000-4000-8000-000000000006', 'b0000000-0000-4000-8000-000000000007');
  IF r IS DISTINCT FROM 'nao_encontrado' THEN RAISE EXCEPTION 'pedido de outra pessoa deveria dar nao_encontrado: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = 'a0000000-0000-4000-8000-000000000006') THEN
    RAISE EXCEPTION 'pedido de outra pessoa apagou a conta';
  END IF;
END $$;

-- ===== concluir_pedido_de_exclusao (plataforma) =====
DO $$
DECLARE r text; rec record; v_auditorias integer;
BEGIN
  SELECT count(*) INTO v_auditorias FROM public.platform_audit_log WHERE action = 'account_deletion.completed';

  -- impedimentos: nada apagado, pedido aberto, sem auditoria
  FOR rec IN SELECT * FROM (VALUES ('2', 'loja'), ('3', 'assinatura'), ('4', 'concessao')) v(n, esperado) LOOP
    r := public.concluir_pedido_de_exclusao(('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid,
                                            'a0000000-0000-4000-8000-000000000009', 'admin@teste.invalid');
    IF r IS DISTINCT FROM rec.esperado THEN RAISE EXCEPTION 'deveria dar %: %', rec.esperado, r; END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = ('a0000000-0000-4000-8000-00000000000' || rec.n)::uuid)
       OR (SELECT status FROM public.account_deletion_requests
            WHERE id = ('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid) IS DISTINCT FROM 'pendente' THEN
      RAISE EXCEPTION 'impedimento % mudou a conta ou o pedido', rec.esperado;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.platform_audit_log WHERE action = 'account_deletion.completed') <> v_auditorias THEN
    RAISE EXCEPTION 'impedimento gravou auditoria';
  END IF;

  -- assinatura já cancelada não impede; membro da equipe não impede a plataforma
  FOR rec IN SELECT * FROM (VALUES ('6'), ('5')) v(n) LOOP
    r := public.concluir_pedido_de_exclusao(('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid,
                                            'a0000000-0000-4000-8000-000000000009', 'admin@teste.invalid');
    IF r IS DISTINCT FROM 'concluida' THEN RAISE EXCEPTION 'pedido % deveria concluir: %', rec.n, r; END IF;
    IF EXISTS (SELECT 1 FROM auth.users WHERE id = ('a0000000-0000-4000-8000-00000000000' || rec.n)::uuid) THEN
      RAISE EXCEPTION 'pedido %: a conta não foi apagada', rec.n;
    END IF;
    SELECT * INTO STRICT rec FROM public.account_deletion_requests
     WHERE id = ('b0000000-0000-4000-8000-00000000000' || rec.n)::uuid;
    IF rec.status IS DISTINCT FROM 'concluida' OR rec.email IS NOT NULL OR rec.motivo IS NOT NULL THEN
      RAISE EXCEPTION 'pedido concluído deveria ficar sem dado pessoal';
    END IF;
  END LOOP;
  -- auditoria na mesma transação: EXATAMENTE uma por pedido concluído, com o
  -- ator, o usuário apagado e o pedido certo (pares usuário 5/pedido 5 e 6/6)
  IF (SELECT count(*) FROM public.platform_audit_log
       WHERE action = 'account_deletion.completed'
         AND target_user_id IN ('a0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000006'))
     <> 2 THEN
    RAISE EXCEPTION 'deveria haver exatamente 2 auditorias de conclusão (uma por pedido)';
  END IF;
  FOR rec IN SELECT * FROM (VALUES ('5'), ('6')) v(n) LOOP
    IF (SELECT count(*) FROM public.platform_audit_log
         WHERE action = 'account_deletion.completed'
           AND actor_id = 'a0000000-0000-4000-8000-000000000009'
           AND actor_email = 'admin@teste.invalid'
           AND target_user_id = ('a0000000-0000-4000-8000-00000000000' || rec.n)::uuid
           AND metadata->>'pedido_id' = 'b0000000-0000-4000-8000-00000000000' || rec.n) <> 1 THEN
      RAISE EXCEPTION 'a auditoria do pedido % não tem o ator, o usuário e o pedido certos', rec.n;
    END IF;
  END LOOP;

  -- pedido já fechado: devolve o status, sem nova auditoria
  SELECT count(*) INTO v_auditorias FROM public.platform_audit_log WHERE action = 'account_deletion.completed';
  r := public.concluir_pedido_de_exclusao('b0000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000009', NULL);
  IF r IS DISTINCT FROM 'concluida' THEN RAISE EXCEPTION 'pedido fechado deveria devolver o status: %', r; END IF;
  IF (SELECT count(*) FROM public.platform_audit_log WHERE action = 'account_deletion.completed') <> v_auditorias THEN
    RAISE EXCEPTION 'pedido já fechado gravou outra auditoria';
  END IF;
  -- pedido inexistente
  r := public.concluir_pedido_de_exclusao('b0000000-0000-4000-8000-0000000000ff', 'a0000000-0000-4000-8000-000000000009', NULL);
  IF r IS DISTINCT FROM 'nao_encontrado' THEN RAISE EXCEPTION 'pedido inexistente: %', r; END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'exclusão de conta (comportamento) OK'; END $$;

ROLLBACK;
