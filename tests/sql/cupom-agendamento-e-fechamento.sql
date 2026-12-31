-- Regressão do conflito índice × fechamento (achado ALTO do DeepSeek) e pinagem da comissão:
-- o MESMO cupom resgatado no AGENDAMENTO e depois reaplicado no FECHAMENTO (com um produto a mais) NÃO pode
-- abortar a venda por violar o índice único (coupon_id, appointment_id). O índice é parcial em comanda_id IS NULL
-- (só a redenção de agendamento), então a do fechamento (comanda_id NOT NULL) convive. E pina: o cupom no
-- agendamento REDUZ a comissão (nasce na conclusão sobre o líquido); o do fechamento NÃO reduz a comissão já gerada.
-- supabase_admin. Roda numa transação e DESFAZ tudo (ROLLBACK).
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
CREATE FUNCTION pg_temp.api(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  IF _quem = 'anon' THEN PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true); SET LOCAL ROLE anon;
  ELSE PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true); SET LOCAL ROLE authenticated; END IF;
  EXECUTE _sql INTO r; RESET ROLE; RETURN r;
EXCEPTION WHEN OTHERS THEN RESET ROLE; RETURN left(SQLSTATE || ' ' || SQLERRM, 80);
END $f$;

INSERT INTO ids (nome) VALUES ('dona'), ('ana'), ('cliente'), ('recepcao'),
  ('loja'), ('p:ana'), ('c'), ('corte'), ('ap'), ('cup20');

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3626af-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'ana', 'cliente', 'recepcao');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 3626af', 'prova-3626af-' || pg_temp.id('loja'), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'),
    (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception'),
    (pg_temp.id('loja'), pg_temp.id('ana'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id, auth_user_id)
  VALUES (pg_temp.id('c'), pg_temp.id('loja'), 'Cliente', '61900003626', pg_temp.id('cliente'), pg_temp.id('cliente'));
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 100, 30, 40);
  INSERT INTO public.coupons (id, shop_id, code, kind, value, active)
  VALUES (pg_temp.id('cup20'), pg_temp.id('loja'), 'CUP20', 'percent', 20, true);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('ap'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'),
          now() + interval '1 hour', now() + interval '1 hour' + interval '30 min', 'confirmed', 100);
  SET LOCAL session_replication_role = origin;
END $$;

-- 1) resgate no agendamento: CUP20 (20% de R$100 = R$20) deixa o atendimento a R$80, usa o cupom 1x
SELECT pg_temp.igual('resgate no agendamento aplica R$20',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, discount_cents, price) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap'))), 't:2000:80.00');
SELECT pg_temp.igual('CUP20 usado 1', (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('cup20')), '1');

-- (a comissão "no agendamento reduz / no fechamento não" é pinada em comissao-sobre-o-recebido.sql, P1 e X.)

-- 3) abre a comanda do atendimento e acrescenta um PRODUTO de R$50
SELECT pg_temp.igual('abre comanda do ap',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap'))), 'true');
DO $$
DECLARE v_comanda uuid;
BEGIN
  SELECT id INTO v_comanda FROM public.comandas WHERE appointment_id = pg_temp.id('ap');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents, incluido_por)
  VALUES (v_comanda, pg_temp.id('loja'), 'product', 'Pomada', 5000, 1, 5000, pg_temp.id('dona'));
  SET LOCAL session_replication_role = origin;
END $$;

-- 4) o FECHAMENTO grava a redenção do cupom com (coupon_id, appointment_id, comanda_id NOT NULL) — o mesmo
-- cupom já tem a redenção do AGENDAMENTO (coupon_id, appointment_id, comanda_id NULL). O índice único é parcial
-- em comanda_id IS NULL, então as duas CONVIVEM e a venda NÃO aborta. Antes do fix, o índice (coupon_id,
-- appointment_id) WHERE appointment_id IS NOT NULL casava as duas e abortava o fechamento. Simulamos aqui a
-- gravação do fechamento (o que dz23_redeem_coupon faz quando o excedente > 0), provando que o INSERT passa.
DO $$
DECLARE v_comanda uuid; v_ok boolean := false;
BEGIN
  SELECT id INTO v_comanda FROM public.comandas WHERE appointment_id = pg_temp.id('ap');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.coupon_redemptions (shop_id, coupon_id, comanda_id, appointment_id, client_id, subtotal_cents, discount_cents, redeemed_by)
  VALUES (pg_temp.id('loja'), pg_temp.id('cup20'), v_comanda, pg_temp.id('ap'), pg_temp.id('c'), 13000, 1000, pg_temp.id('dona'));
  v_ok := true;
  SET LOCAL session_replication_role = origin;
  IF NOT v_ok THEN RAISE EXCEPTION 'não gravou a redenção do fechamento'; END IF;
END $$;
SELECT pg_temp.igual('há 2 redenções do CUP20 no atendimento (agendamento + fechamento), sem colisão de índice',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap')), '2');
SELECT pg_temp.igual('1 redenção de agendamento (comanda_id NULL)',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap') AND comanda_id IS NULL), '1');
SELECT pg_temp.igual('1 redenção de fechamento (comanda_id NOT NULL)',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap') AND comanda_id IS NOT NULL), '1');

SELECT 'PROVA cupom agendamento x fechamento (sem colisão de índice) OK' AS resultado;
ROLLBACK;
