-- Prova da 20261124003627 (comissão sobre o valor recebido). supabase_admin (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Semeia comandas e itens direto (replica) e chama os helpers do
-- fechamento como o dz23_close_comanda os chama por dentro.
--   L  brizu_base_liquida_do_item: rateia o desconto só entre os serviços incluídos pela equipe (produto fora),
--      proporcional ao total de cada um; nunca negativa; sem desconto devolve o cheio.
--   F  brizu_comissoes_da_comanda (caminhos 2 e 3): base e valor da comissão sobre o recebido; produto não gera;
--      idempotente; base 0 não gera comissão.
--   X  EXCEÇÃO: o serviço vindo do agendamento (incluido_por IS NULL) não entra no rateio nem ganha comissão no
--      fechamento — a dele já nasceu na conclusão e não é reajustada por desconto aplicado depois.
--   P1 caminho 1: on_appointment_completed cria a comissão sobre NEW.price (que a 003626 já deixa líquido).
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

INSERT INTO ids (nome) VALUES ('dona'), ('ana'), ('cliente'),
  ('loja'), ('p:ana'), ('c'), ('corte'), ('barba'), ('ap'),
  ('k1'), ('k3'), ('k4'), ('kz'), ('s1'), ('s2'), ('pr'), ('apsvc'), ('sx'), ('s4'), ('sz');

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3627-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'ana', 'cliente');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 3627', 'prova-3627-' || pg_temp.id('loja'), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('ana'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES (pg_temp.id('c'), pg_temp.id('loja'), 'Cliente', '61900003627', pg_temp.id('cliente'));
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 100, 30, 40), (pg_temp.id('barba'), pg_temp.id('loja'), 'Barba', 100, 30, 40);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('ap'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '1 day', now() + interval '1 day' + interval '30 min', 'pending', 100);

  -- comandas: k1 avulsa (desconto R$40), k3 do agendamento (desconto R$20), k4 desconto maior que o item, kz sem desconto
  INSERT INTO public.comandas (id, shop_id, appointment_id, status, total_cents, discount_cents) VALUES
    (pg_temp.id('k1'), pg_temp.id('loja'), NULL,              'open', 21000, 4000),
    (pg_temp.id('k3'), pg_temp.id('loja'), pg_temp.id('ap'),  'open', 18000, 2000),
    (pg_temp.id('k4'), pg_temp.id('loja'), NULL,              'open',     0, 5000),
    (pg_temp.id('kz'), pg_temp.id('loja'), NULL,              'open', 10000,    0);

  -- itens. incluido_por = dona marca "incluído pela equipe"; apsvc (do agendamento) tem incluido_por NULL.
  -- unit_price_cents = total_cents e quantity 1: a CHECK comanda_items_total_confere (003372) exige total = unit*qtd
  INSERT INTO public.comanda_items (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents, incluido_por, professional_id) VALUES
    (pg_temp.id('s1'), pg_temp.id('k1'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte', 10000, 1, 10000, pg_temp.id('dona'), pg_temp.id('p:ana')),
    (pg_temp.id('s2'), pg_temp.id('k1'), pg_temp.id('loja'), 'service', pg_temp.id('barba'), 'Barba', 10000, 1, 10000, pg_temp.id('dona'), pg_temp.id('p:ana')),
    (pg_temp.id('pr'), pg_temp.id('k1'), pg_temp.id('loja'), 'product', NULL,               'Pomada', 5000, 1,  5000, pg_temp.id('dona'), NULL),
    (pg_temp.id('apsvc'), pg_temp.id('k3'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte', 10000, 1, 10000, NULL,              pg_temp.id('p:ana')),
    (pg_temp.id('sx'), pg_temp.id('k3'), pg_temp.id('loja'), 'service', pg_temp.id('barba'), 'Barba', 10000, 1, 10000, pg_temp.id('dona'), pg_temp.id('p:ana')),
    (pg_temp.id('s4'), pg_temp.id('k4'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte',  1000, 1,  1000, pg_temp.id('dona'), pg_temp.id('p:ana')),
    (pg_temp.id('sz'), pg_temp.id('kz'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte', 10000, 1, 10000, pg_temp.id('dona'), pg_temp.id('p:ana'));
  SET LOCAL session_replication_role = origin;
END $$;

-- L) base líquida direta
-- k1: desconto 4000 rateado só entre s1+s2 (20000); produto (5000) fora. s1 = 10000 - 4000*10000/20000 = 8000
SELECT pg_temp.igual('L: base líquida de s1 = 8000 (rateio, produto fora)',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('s1'))::text), '8000');
SELECT pg_temp.igual('L: base líquida de s2 = 8000',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('s2'))::text), '8000');
-- k4: desconto (5000) maior que o item (1000) -> base nunca negativa
SELECT pg_temp.igual('L: base líquida nunca negativa (s4) = 0',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('s4'))::text), '0');
-- kz: sem desconto -> cheio
SELECT pg_temp.igual('L: sem desconto devolve o cheio (sz) = 10000',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('sz'))::text), '10000');
-- guarda: produto NÃO absorve desconto, mesmo numa comanda com desconto (k1, produto 5000) -> cheio
SELECT pg_temp.igual('L: produto não absorve (pr) = 5000',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('pr'))::text), '5000');
-- guarda: serviço vindo do agendamento (incluido_por NULL) NÃO absorve (k3 tem desconto 2000) -> cheio
SELECT pg_temp.igual('L: serviço do agendamento não absorve (apsvc) = 10000',
  (SELECT private.brizu_base_liquida_do_item(pg_temp.id('apsvc'))::text), '10000');

-- F) caminho 2/3: comissões do fechamento sobre o recebido (como dz23_close_comanda chama por dentro)
SELECT private.brizu_comissoes_da_comanda(pg_temp.id('k1'));
SELECT pg_temp.igual('F: k1 gerou 2 comissões (os dois serviços; produto não)',
  (SELECT count(*)::text FROM public.commissions WHERE comanda_item_id IN (pg_temp.id('s1'), pg_temp.id('s2'), pg_temp.id('pr'))), '2');
SELECT pg_temp.igual('F: comissão de s1 com base líquida 8000',
  (SELECT base_centavos::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('s1')), '8000');
SELECT pg_temp.igual('F: valor da comissão de s1 = 40% de R$80 = 32.00',
  (SELECT amount::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('s1')), '32.00');
SELECT pg_temp.igual('F: produto não gera comissão',
  (SELECT count(*)::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('pr')), '0');
-- idempotente (ON CONFLICT por item)
SELECT private.brizu_comissoes_da_comanda(pg_temp.id('k1'));
SELECT pg_temp.igual('F: idempotente, segue com 2 comissões em k1',
  (SELECT count(*)::text FROM public.commissions WHERE comanda_item_id IN (pg_temp.id('s1'), pg_temp.id('s2'))), '2');
-- kz sem desconto: comissão sobre o cheio (R$100 -> 40.00)
SELECT private.brizu_comissoes_da_comanda(pg_temp.id('kz'));
SELECT pg_temp.igual('F: sem desconto, comissão sobre o cheio (sz) = 40.00',
  (SELECT amount::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('sz')), '40.00');
-- base 0: não gera comissão (filtro > 0)
SELECT pg_temp.igual('F: base 0 não gera comissão (s4) -> false',
  (SELECT private.brizu_criar_comissao_do_item(pg_temp.id('s4'), pg_temp.id('p:ana'))::text), 'false');
SELECT pg_temp.igual('F: nenhuma comissão para s4',
  (SELECT count(*)::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('s4')), '0');

-- X) exceção: k3 tem o serviço do agendamento (apsvc, incluido_por NULL) e um serviço da equipe (sx).
-- O desconto de R$20 é absorvido só por sx (10000 - 2000 = 8000). apsvc não ganha comissão no fechamento.
SELECT private.brizu_comissoes_da_comanda(pg_temp.id('k3'));
SELECT pg_temp.igual('X: sx (equipe) comissão sobre 8000 (absorve o desconto)',
  (SELECT base_centavos::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('sx')), '8000');
SELECT pg_temp.igual('X: serviço do agendamento NÃO ganha comissão no fechamento',
  (SELECT count(*)::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('apsvc')), '0');

-- P1) caminho 1: a comissão da conclusão nasce sobre NEW.price (preço do atendimento, já líquido pela 003626)
SELECT pg_temp.igual('P1: on_appointment_completed calcula a comissão sobre NEW.price',
  (pg_get_functiondef('public.on_appointment_completed()'::regprocedure) LIKE '%NEW.price * _pct%')::text, 'true');

SELECT 'PROVA 3627 OK' AS resultado;
ROLLBACK;
