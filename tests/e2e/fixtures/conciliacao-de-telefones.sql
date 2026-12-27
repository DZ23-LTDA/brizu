-- Fixture do e2e da conciliação de telefones (R40: aba "Possíveis duplicadas" do
-- painel de Clientes, migração 20261124002840).
--
-- Cria, com IDs FIXOS (e5c00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona e a recepção, as duas com login pela MESMA senha sorteada;
--   - a loja L (teste em curso, aceita escrita), aberta, sem agendamento;
--   - três fichas e dois grupos abertos na conciliação:
--       * 'duplicada': a titular "E2E Titular" (11922220001) e a irmã "E2E Irmã",
--         marcada, com o mesmo número (5511922220001);
--       * 'invalido': "E2E Inválida", marcada, com o texto "não informado".
-- As fichas marcadas entram com os gatilhos desligados (session_replication_role
-- = replica), o estado que a migração da forma canônica deixa: com os gatilhos
-- ligados, o a01 recusaria o número repetido e o texto sem dígitos.
-- Tudo sai no fim por scripts/e2e/remover-conciliacao-de-telefones.sql, pelos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/conciliacao-de-telefones-banco-local.sh), que a guarda numa variável
-- e não a imprime. O token da execução entra no nome da loja: o spec só segue se o
-- app mostrar esse nome. Só roda em banco marcado como local, e recusa se qualquer
-- um dos IDs já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e5c00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e5c00000-0000-4000-8000-0000000000e1';
  v_loja uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_titular uuid := 'e5c00000-0000-4000-8000-0000000000a1';
  v_irma uuid := 'e5c00000-0000-4000-8000-0000000000a2';
  v_invalida uuid := 'e5c00000-0000-4000-8000-0000000000a3';
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF length(v_senha) < 16 THEN
    RAISE EXCEPTION 'recusado: senha do e2e curta demais (mínimo 16)';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  IF to_regprocedure('public.brizu_conciliacao_da_loja(uuid)') IS NULL THEN
    RAISE EXCEPTION 'recusado: o banco não tem a conciliação das fichas (migração 20261124002840)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_dona, v_recepcao)
                 OR email IN ('e2e-conciliacao-dona@teste.invalid', 'e2e-conciliacao-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-conciliacao-de-telefones') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da conciliação já existem; rode scripts/e2e/remover-conciliacao-de-telefones.sql';
  END IF;

  -- a dona e a recepção entram com a senha sorteada
  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-conciliacao-dona@teste.invalid', v_senha, true);
  PERFORM pg_temp.e2e_login_por_senha(v_recepcao, 'e2e-conciliacao-recepcao@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, trial_ends_at, timezone, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Conciliação ' || v_token, 'e2e-conciliacao-de-telefones', 'barbearia',
          'Rua do E2E, 800', 'Brasília', 'DF', '61900000061',
          'active', now() + interval '10 days', 'America/Sao_Paulo', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  -- a premissa do e2e: a loja aceita escrita (a correção é recusada em modo de leitura)
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja)) IS NOT DISTINCT FROM 'RESTRICTED' THEN
    RAISE EXCEPTION 'a loja do e2e da conciliação ficou em modo de leitura';
  END IF;

  -- as fichas marcadas e os grupos, com os gatilhos desligados só aqui
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_titular, v_loja, 'E2E Titular', '11922220001');
  INSERT INTO public.clients (id, shop_id, name, phone, telefone_em_conciliacao)
  VALUES (v_irma, v_loja, 'E2E Irmã', '5511922220001', true),
         (v_invalida, v_loja, 'E2E Inválida', 'não informado', true);
  INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
  VALUES (v_loja, 'duplicada', ARRAY[v_titular, v_irma], v_titular),
         (v_loja, 'invalido', ARRAY[v_invalida], NULL);
  SET LOCAL session_replication_role = origin;

  IF (SELECT count(*) FROM public.clientes_telefone_conciliacao
       WHERE shop_id = v_loja AND resolvido_em IS NULL) <> 2 THEN
    RAISE EXCEPTION 'a fixture do e2e da conciliação devia ter 2 grupos abertos';
  END IF;

  RAISE NOTICE 'fixture do e2e da conciliação pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
