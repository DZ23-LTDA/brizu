-- Fixa o comportamento do rateio do desconto da comissão num percentual QUEBRADO (achado MÉDIO do Codex,
-- decisão do orquestrador de não corrigir, só fixar): 33% sobre R$ 99,99 repartido entre dois serviços da
-- equipe. A soma das partes (bases líquidas) bate com o total cobrado (líquido), centavo por centavo — ao
-- escalar do centavo (preços em reais), o arredondamento por item fecha; o descasamento só apareceria em
-- valores de poucos centavos, que não existem na prática. supabase_admin. Transação com ROLLBACK.
BEGIN;
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _msg, _certo, coalesce(_veio, 'nulo'); END IF;
END $f$;

INSERT INTO ids (nome) VALUES ('dona'), ('ana'), ('loja'), ('p:ana'), ('s1'), ('s2'), ('sv1'), ('sv2'), ('k');

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, 'arred-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'ana');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Prova arred', 'prova-arred-' || pg_temp.id('loja'), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('ana'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct) VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct) VALUES
    (pg_temp.id('s1'), pg_temp.id('loja'), 'Corte', 50, 30, 40), (pg_temp.id('s2'), pg_temp.id('loja'), 'Barba', 49.99, 30, 40);
  -- comanda: dois serviços da equipe (R$50,00 + R$49,99 = R$99,99) e desconto de 33% = floor(9999*33/100) = 3299.
  -- Líquido (total cobrado) = 9999 - 3299 = 6700.
  INSERT INTO public.comandas (id, shop_id, appointment_id, status, total_cents, discount_cents)
  VALUES (pg_temp.id('k'), pg_temp.id('loja'), NULL, 'open', 6700, 3299);
  INSERT INTO public.comanda_items (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents, incluido_por, professional_id) VALUES
    (pg_temp.id('sv1'), pg_temp.id('k'), pg_temp.id('loja'), 'service', pg_temp.id('s1'), 'Corte', 5000, 1, 5000, pg_temp.id('dona'), pg_temp.id('p:ana')),
    (pg_temp.id('sv2'), pg_temp.id('k'), pg_temp.id('loja'), 'service', pg_temp.id('s2'), 'Barba', 4999, 1, 4999, pg_temp.id('dona'), pg_temp.id('p:ana'));
  SET LOCAL session_replication_role = origin;
END $$;

-- o desconto (3299) rateado entre os dois serviços (5000 e 4999): round(3299*5000/9999)=1650, round(3299*4999/9999)=1649
SELECT pg_temp.igual('33%/R$99,99: base de sv1 = 5000-1650 = 3350',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('sv1'))::text), '3350');
SELECT pg_temp.igual('33%/R$99,99: base de sv2 = 4999-1649 = 3350',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('sv2'))::text), '3350');
-- a soma das partes bate com o total cobrado (líquido), centavo por centavo
SELECT pg_temp.igual('a soma das bases = o líquido cobrado (6700), centavo por centavo',
  (SELECT (private.brizu_base_liquida_do_item(pg_temp.id('sv1')) + private.brizu_base_liquida_do_item(pg_temp.id('sv2')))::text), '6700');
-- as partes do desconto somam o desconto total: (5000-3350) + (4999-3350) = 1650 + 1649 = 3299
SELECT pg_temp.igual('as partes do desconto somam o desconto total (3299)',
  (SELECT ((5000 - private.brizu_base_liquida_do_item(pg_temp.id('sv1'))) + (4999 - private.brizu_base_liquida_do_item(pg_temp.id('sv2'))))::text), '3299');

SELECT 'PROVA arredondamento (33% de R$99,99) OK' AS resultado;
ROLLBACK;
