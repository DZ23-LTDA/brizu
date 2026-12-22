-- Fixture do PH-10 (papéis): as telas da homologação que só outro papel vê, nas
-- duas visões (vazia e com dado), em 390 e 1280 nos dois temas. O repositório é
-- público e as capturas saem como artefato do CI: TUDO aqui é sintético e
-- claramente fictício (nomes "Exemplo", e-mail @example.test), sem foto, token,
-- chave nem URL.
--
-- Roda DEPOIS do spec da D8 (as capturas da 15a e da D8 não mudam) e usa as duas
-- lojas que já estão no banco nesta execução: a VAZIA da D8
-- (tests/e2e/fixtures/homologacao-experiencia.sql) e a da 15a
-- (tests/e2e/fixtures/homologacao-capturas.sql). Cria, com IDs FIXOS
-- (e5d00000-…), sem tocar na semente do CI:
--   - o login do profissional da loja vazia, ligado à Paula Exemplo (nenhum
--     atendimento: a "Minha agenda" vazia);
--   - o login do profissional da 15a, ligado ao Rafael Exemplo (a agenda da 15a:
--     hoje, amanhã e depois);
--   - o login de um cliente SEM cadastro em loja nenhuma (a área do cliente vazia:
--     sem agendamento, sem histórico, sem clube de fidelidade, perfil sem cadastro);
--   - o login de um cliente da 15a, ligado ao cliente 07 (agendamentos de amanhã e
--     de depois, atendimentos passados e a conta de fidelidade que esses atendimentos
--     já criaram na fixture da 15a), e uma recompensa da loja para ele mirar;
--   - uma comanda aberta com dois itens na 15a (as comandas com dado; a loja vazia
--     não tem nenhuma).
-- Tudo sai no fim por scripts/e2e/remover-homologacao-experiencia.sql (os IDs
-- e5d00000-… nas duas lojas e as quatro contas); a remoção da 15a também varre a
-- loja dela inteira. O executor (scripts/e2e/homologacao-capturas-banco-local.sh)
-- roda esta fixture logo depois do spec da D8, na mesma execução.
--
-- A senha das quatro contas é sorteada AQUI, no banco; a ÚNICA saída é ela, lida
-- pelo executor, que não a imprime. Só roda em banco marcado como local, com as
-- duas lojas desta execução (o token no slug e no source_url), e recusa se
-- qualquer um dos IDs já existir ou se a Paula, o Rafael ou o cliente 07 já
-- tiverem conta ligada.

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
  v_loja uuid := 'e5d00000-0000-4000-8000-0000000000a0';
  v_paula uuid := 'e5d00000-0000-4000-8000-0000000000b1';
  v_loja_15a uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_rafael uuid := 'e5c00000-0000-4000-8000-0000000000b1';
  v_corte uuid := 'e5c00000-0000-4000-8000-0000000000c1';
  v_cliente_01 uuid := 'e5c00000-0000-4000-8000-000000000101';
  v_cliente_07 uuid := 'e5c00000-0000-4000-8000-000000000107';
  v_prof_vazia uuid := 'e5d00000-0000-4000-8000-0000000000d2';
  v_cliente_vazio uuid := 'e5d00000-0000-4000-8000-0000000000d3';
  v_prof_15a uuid := 'e5d00000-0000-4000-8000-0000000000d4';
  v_cliente_15a uuid := 'e5d00000-0000-4000-8000-0000000000d5';
  v_comanda uuid := 'e5d00000-0000-4000-8000-000000000901';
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
  -- as duas lojas desta execução pela marca de dono delas (os nomes são limpos):
  -- slug e source_url com o token, por igualdade exata
  IF NOT EXISTS (SELECT 1 FROM public.shops
                  WHERE id = v_loja_15a
                    AND slug = 'e2e-homologacao-capturas-' || v_token
                    AND source_url = 'https://e2e.exemplo.test/capturas/' || v_token)
     OR NOT EXISTS (SELECT 1 FROM public.shops
                     WHERE id = v_loja
                       AND slug = 'e2e-homologacao-vazia-' || v_token
                       AND source_url = 'https://e2e.exemplo.test/vazia/' || v_token) THEN
    RAISE EXCEPTION 'recusado: as lojas da 15a e da D8 desta execução não estão no banco (aplique as fixtures delas antes)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_prof_vazia, v_cliente_vazio, v_prof_15a, v_cliente_15a)
                 OR email IN ('e2e-homolog-prof-vazia@example.test',
                              'e2e-homolog-cliente-vazio@example.test',
                              'e2e-homolog-prof@example.test',
                              'e2e-homolog-cliente@example.test'))
     OR EXISTS (SELECT 1 FROM public.comandas
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%')
     OR EXISTS (SELECT 1 FROM public.loyalty_rewards
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%') THEN
    RAISE EXCEPTION 'recusado: dados do PH-10 já existem; rode scripts/e2e/remover-homologacao-experiencia.sql';
  END IF;

  -- o profissional da loja vazia: a Paula Exemplo, sem nenhum atendimento
  PERFORM pg_temp.e2e_login_por_senha(v_prof_vazia, 'e2e-homolog-prof-vazia@example.test',
                                      v_senha, true);
  -- o vínculo de membro antes: o banco recusa profissional ligado a conta de fora
  -- da loja (private.enforce_professional_user_tenant_integrity)
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_prof_vazia, 'professional')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  UPDATE public.professionals SET user_id = v_prof_vazia
   WHERE id = v_paula AND shop_id = v_loja AND user_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'recusado: a Paula Exemplo não está livre na loja vazia';
  END IF;

  -- o profissional da 15a: o Rafael Exemplo, com a agenda da 15a
  PERFORM pg_temp.e2e_login_por_senha(v_prof_15a, 'e2e-homolog-prof@example.test', v_senha, true);
  -- o vínculo de membro antes: o banco recusa profissional ligado a conta de fora
  -- da loja (private.enforce_professional_user_tenant_integrity)
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja_15a, v_prof_15a, 'professional')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  UPDATE public.professionals SET user_id = v_prof_15a
   WHERE id = v_rafael AND shop_id = v_loja_15a AND user_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'recusado: o Rafael Exemplo não está livre na loja da 15a';
  END IF;

  -- um cliente sem cadastro em loja nenhuma: a área do cliente vazia
  PERFORM pg_temp.e2e_login_por_senha(v_cliente_vazio, 'e2e-homolog-cliente-vazio@example.test',
                                      v_senha, true);

  -- o cliente 07 da 15a (a conta de fidelidade dele nasce dos atendimentos concluídos
  -- da fixture da 15a) e uma recompensa da loja, acima do saldo dele
  PERFORM pg_temp.e2e_login_por_senha(v_cliente_15a, 'e2e-homolog-cliente@example.test',
                                      v_senha, true);
  UPDATE public.clients SET auth_user_id = v_cliente_15a
   WHERE id = v_cliente_07 AND shop_id = v_loja_15a AND auth_user_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'recusado: o cliente 07 da 15a não está livre';
  END IF;
  INSERT INTO public.loyalty_rewards (id, shop_id, name, description, cost_points, active)
  VALUES ('e5d00000-0000-4000-8000-000000000802', v_loja_15a, 'Barba Exemplo grátis',
          'Recompensa de exemplo', 150, true);

  -- uma comanda aberta há 20 minutos, do cliente 01 com o Rafael: um serviço e um
  -- item avulso
  INSERT INTO public.comandas (id, shop_id, client_id, professional_id, status, opened_at)
  VALUES (v_comanda, v_loja_15a, v_cliente_01, v_rafael, 'open', now() - interval '20 minutes');
  INSERT INTO public.comanda_items
    (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
  VALUES
    ('e5d00000-0000-4000-8000-000000000902', v_comanda, v_loja_15a, 'service', v_corte,
     'Corte Exemplo', 5000, 1, 5000),
    ('e5d00000-0000-4000-8000-000000000903', v_comanda, v_loja_15a, 'other', NULL,
     'Pomada Exemplo', 3500, 1, 3500);

  RAISE NOTICE 'fixture do PH-10 pronta (lojas % e %)', v_loja, v_loja_15a;
END $fixture$;

-- a única saída: a senha das quatro contas, para o executor (que a guarda e não a
-- imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
