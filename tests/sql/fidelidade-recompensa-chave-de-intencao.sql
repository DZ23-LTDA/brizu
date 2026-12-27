-- Recompensa com chave de intenção (migração 20261124001860), no banco EM
-- VIGOR, com dados criados na transação:
--   - a mesma (loja, chave) não cria duas recompensas (23505 na 2ª);
--   - a mesma chave em OUTRA loja é outra intenção e grava;
--   - recompensas sem chave (NULL, como as antigas) não colidem entre si;
--   - chave curta demais é recusada pelo CHECK.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja_a uuid;
  v_loja_b uuid;
  v_estado text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-recompensa-chave-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova chave A', 'prova-chave-a-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova chave B', 'prova-chave-b-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja_b;

  -- 1ª criação com a chave: grava
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, idempotency_key)
  VALUES (v_loja_a, 'Pomada', 'product', 50, 'chave-intencao-0001');

  -- 2ª com a mesma (loja, chave): recusada pelo índice único
  v_estado := NULL;
  BEGIN
    INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, idempotency_key)
    VALUES (v_loja_a, 'Pomada', 'product', 50, 'chave-intencao-0001');
  EXCEPTION WHEN unique_violation THEN
    v_estado := 'duplicada';
  END;
  IF v_estado IS DISTINCT FROM 'duplicada' THEN
    RAISE EXCEPTION 'a mesma (loja, chave) criou uma segunda recompensa';
  END IF;

  -- mesma chave em outra loja: outra intenção, grava
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, idempotency_key)
  VALUES (v_loja_b, 'Pomada', 'product', 50, 'chave-intencao-0001');

  -- sem chave (como as antigas): várias iguais convivem
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points)
  VALUES (v_loja_a, 'Sem chave', 'product', 10), (v_loja_a, 'Sem chave', 'product', 10);

  -- chave curta demais: recusada pelo CHECK
  v_estado := NULL;
  BEGIN
    INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, idempotency_key)
    VALUES (v_loja_a, 'Curta', 'product', 10, 'curta');
  EXCEPTION WHEN check_violation THEN
    v_estado := 'recusada';
  END;
  IF v_estado IS DISTINCT FROM 'recusada' THEN
    RAISE EXCEPTION 'chave curta demais foi aceita';
  END IF;

  IF (SELECT count(*) FROM public.loyalty_rewards
       WHERE shop_id = v_loja_a AND idempotency_key = 'chave-intencao-0001') <> 1 THEN
    RAISE EXCEPTION 'a loja A deveria ter exatamente uma recompensa com a chave';
  END IF;
  RAISE NOTICE 'recompensa com chave de intenção: OK';
END
$$;

ROLLBACK;
