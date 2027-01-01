-- R112: o cliente final lê a PRÓPRIA fidelidade, e só ela (RLS em vigor, sem
-- migração nova). Dados criados na transação:
--   - loja A com os clientes A e C, cada um com a sua conta de pontos; loja B com
--     o cliente B e a sua conta; recompensas ativas nas duas lojas;
--   - cliente A: vê a própria conta e o próprio lançamento, NÃO vê a conta nem o
--     lançamento de C (mesma loja), e vê as recompensas da loja A, não as da B;
--   - cliente B (outra loja): não vê nada da loja A (conta, lançamento, recompensa);
--   - usuário sem ficha nenhuma: não vê nada;
--   - anon: permission denied nas três tabelas (sem GRANT).
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- pré-condição: RLS ligada nas três tabelas (sem ela, o resto falharia com
-- mensagem enganosa de "leu a conta de outro")
DO $$
DECLARE v_sem_rls text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_sem_rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('loyalty_accounts', 'loyalty_transactions', 'loyalty_rewards')
     AND NOT c.relrowsecurity;
  IF v_sem_rls IS NOT NULL THEN
    RAISE EXCEPTION 'RLS desligada em: %', v_sem_rls;
  END IF;
END $$;

DO $$
DECLARE
  v_dona_a constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_user_a constant uuid := gen_random_uuid();
  v_user_b constant uuid := gen_random_uuid();
  v_user_c constant uuid := gen_random_uuid();
  v_alheio constant uuid := gen_random_uuid();
  v_loja_a uuid; v_loja_b uuid;
  v_cli_a uuid; v_cli_b uuid; v_cli_c uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-fidelidade-leitura-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona_a, v_dona_b, v_user_a, v_user_b, v_user_c, v_alheio]) u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova leitura fidelidade A',
          'prova-fid-leitura-' || replace(v_dona_a::text, '-', ''), 'America/Sao_Paulo', 'active', 'Prova')
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova leitura fidelidade B',
          'prova-fid-leitura-' || replace(v_dona_b::text, '-', ''), 'America/Sao_Paulo', 'active', 'Prova')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja_a, 'Cliente A', '11955550001', v_user_a) RETURNING id INTO v_cli_a;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja_a, 'Cliente C', '11955550003', v_user_c) RETURNING id INTO v_cli_c;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja_b, 'Cliente B', '11955550002', v_user_b) RETURNING id INTO v_cli_b;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja_a, v_cli_a, 120, 0, 'bronze'),
         (v_loja_a, v_cli_c, 999, 0, 'gold'),
         (v_loja_b, v_cli_b, 500, 0, 'silver');
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason)
  VALUES (v_loja_a, v_cli_a, 'earn_points', 120, 'prova A'),
         (v_loja_a, v_cli_c, 'earn_points', 999, 'prova C'),
         (v_loja_b, v_cli_b, 'earn_points', 500, 'prova B');
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja_a, 'Recompensa A', 'product', 200, 'bronze', true),
         (v_loja_a, 'Recompensa A inativa', 'product', 50, 'bronze', false),
         (v_loja_b, 'Recompensa B', 'product', 100, 'bronze', true);
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('brizu_teste.loja_a', v_loja_a::text, true);
  PERFORM set_config('brizu_teste.loja_b', v_loja_b::text, true);
  PERFORM set_config('brizu_teste.user_a', v_user_a::text, true);
  PERFORM set_config('brizu_teste.user_b', v_user_b::text, true);
  PERFORM set_config('brizu_teste.alheio', v_alheio::text, true);
  PERFORM set_config('brizu_teste.cli_a', v_cli_a::text, true);
  PERFORM set_config('brizu_teste.cli_c', v_cli_c::text, true);
END $$;

-- ===== cliente A: a própria conta e as recompensas da própria loja =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.user_a'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja_a uuid := current_setting('brizu_teste.loja_a')::uuid;
  v_loja_b uuid := current_setting('brizu_teste.loja_b')::uuid;
  v_cli_a uuid := current_setting('brizu_teste.cli_a')::uuid;
  v_cli_c uuid := current_setting('brizu_teste.cli_c')::uuid;
  v_n integer; v_pontos integer;
BEGIN
  SELECT count(*), max(points) INTO v_n, v_pontos FROM public.loyalty_accounts
   WHERE shop_id IN (v_loja_a, v_loja_b);
  IF v_n <> 1 OR v_pontos <> 120 THEN
    RAISE EXCEPTION 'cliente A devia ver só a própria conta (120 pts): % conta(s), max %', v_n, v_pontos;
  END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_accounts WHERE client_id = v_cli_c;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente A leu a conta do cliente C da mesma loja'; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_transactions WHERE shop_id IN (v_loja_a, v_loja_b);
  IF v_n <> 1 THEN RAISE EXCEPTION 'cliente A devia ver só o próprio lançamento: %', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_transactions WHERE client_id = v_cli_c;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente A leu o lançamento do cliente C'; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_rewards WHERE shop_id = v_loja_a AND active;
  IF v_n <> 1 THEN RAISE EXCEPTION 'cliente A devia ver a recompensa ativa da loja dele: %', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_rewards WHERE shop_id = v_loja_b;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente A leu recompensa da loja B, onde não é cliente'; END IF;
  PERFORM 1 FROM public.loyalty_accounts WHERE client_id = v_cli_a;
  IF NOT FOUND THEN RAISE EXCEPTION 'cliente A não achou a própria conta pelo client_id'; END IF;
END $$;
RESET ROLE;

-- ===== cliente B (outra loja): nada da loja A =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.user_b'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_loja_a uuid := current_setting('brizu_teste.loja_a')::uuid; v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.loyalty_accounts WHERE shop_id = v_loja_a;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente B leu % conta(s) da loja A', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_transactions WHERE shop_id = v_loja_a;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente B leu % lançamento(s) da loja A', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.loyalty_rewards WHERE shop_id = v_loja_a;
  IF v_n <> 0 THEN RAISE EXCEPTION 'cliente B leu % recompensa(s) da loja A', v_n; END IF;
END $$;
RESET ROLE;

-- ===== usuário logado sem ficha nenhuma: nada das duas lojas =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.alheio'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_lojas uuid[] := ARRAY[current_setting('brizu_teste.loja_a')::uuid,
                          current_setting('brizu_teste.loja_b')::uuid];
  v_n integer;
BEGIN
  SELECT (SELECT count(*) FROM public.loyalty_accounts WHERE shop_id = ANY (v_lojas))
       + (SELECT count(*) FROM public.loyalty_transactions WHERE shop_id = ANY (v_lojas))
       + (SELECT count(*) FROM public.loyalty_rewards WHERE shop_id = ANY (v_lojas))
    INTO v_n;
  IF v_n <> 0 THEN RAISE EXCEPTION 'usuário sem ficha leu % linha(s) de fidelidade', v_n; END IF;
END $$;
RESET ROLE;

-- ===== anon: sem GRANT, o banco recusa a leitura das três tabelas =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE v_tabela text; v_msg text;
BEGIN
  FOREACH v_tabela IN ARRAY ARRAY['loyalty_accounts', 'loyalty_transactions', 'loyalty_rewards'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tabela);
      RAISE EXCEPTION 'anon leu public.%', v_tabela;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg NOT LIKE 'permission denied for table ' || v_tabela || '%' THEN
        RAISE EXCEPTION 'anon: recusa inesperada em % (%)', v_tabela, v_msg;
      END IF;
    END;
  END LOOP;
END $$;
RESET ROLE;

SELECT 'ok: fidelidade leitura do cliente' AS resultado;

ROLLBACK;
