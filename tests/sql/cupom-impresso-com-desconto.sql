-- Prova cruzada: cupom impresso (20261124003609, private.brizu_cupom_dados) +
-- fechamento (private.brizu_comissoes_da_comanda) + comissão sobre o recebido
-- (20261124003627) numa comanda com DESCONTO. São frentes que nunca rodaram uma
-- com a outra: aqui o desconto aparece igual nos três lugares — no cupom impresso,
-- no total líquido e na base da comissão. supabase_admin (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Semeia direto (replica) a comanda
-- JÁ FECHADA com desconto (como o fechamento a deixa) e chama os helpers do fechamento
-- como o dz23_close_comanda os chama por dentro.
--   I  brizu_cupom_dados: o cupom impresso mostra discount_cents e o total líquido, e
--      o item traz o valor cheio — desconto = cheio - líquido.
--   F  brizu_comissoes_da_comanda: a comissão do serviço da equipe é sobre o recebido
--      (líquido), o MESMO desconto que o cupom mostra.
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
  ('loja'), ('p:ana'), ('c'), ('corte'), ('ap'), ('k'), ('sv');

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3609x-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'ana', 'cliente');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 3609x', 'prova-3609x-' || pg_temp.id('loja'), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('ana'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES (pg_temp.id('c'), pg_temp.id('loja'), 'Cliente', '61900003609', pg_temp.id('cliente'));
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 100, 30, 40);
  -- atendimento com desconto de promoção embutido (preço líquido R$80, cheio R$100)
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price, preco_cheio_cents, desconto_cents)
  VALUES (pg_temp.id('ap'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'),
          now() - interval '1 hour', now() - interval '30 min', 'completed', 80, 10000, 2000);
  -- comanda JÁ FECHADA com o desconto de R$20 (total líquido R$80)
  INSERT INTO public.comandas (id, shop_id, appointment_id, status, total_cents, discount_cents, closed_at)
  VALUES (pg_temp.id('k'), pg_temp.id('loja'), pg_temp.id('ap'), 'closed', 8000, 2000, now());
  -- item do serviço, incluído pela equipe (ganha comissão no fechamento); valor cheio R$100
  INSERT INTO public.comanda_items (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents, incluido_por, professional_id)
  VALUES (pg_temp.id('sv'), pg_temp.id('k'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte', 10000, 1, 10000, pg_temp.id('dona'), pg_temp.id('p:ana'));
  SET LOCAL session_replication_role = origin;
END $$;

-- F) fechamento: a comissão do serviço é sobre o recebido (líquido R$80), não o cheio
SELECT private.brizu_comissoes_da_comanda(pg_temp.id('k'));
SELECT pg_temp.igual('F: base da comissão = líquido 8000',
  (SELECT base_centavos::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('sv')), '8000');
SELECT pg_temp.igual('F: valor da comissão = 40% de R$80 = 32.00',
  (SELECT amount::text FROM public.commissions WHERE comanda_item_id = pg_temp.id('sv')), '32.00');

-- I) cupom impresso: NÃO é nulo (comanda fechada) e mostra o desconto e o líquido
SELECT pg_temp.igual('I: cupom impresso existe para a comanda fechada',
  (private.brizu_cupom_dados(pg_temp.id('k')) IS NOT NULL)::text, 'true');
SELECT pg_temp.igual('I: cupom mostra o desconto de R$20 (2000)',
  (private.brizu_cupom_dados(pg_temp.id('k')) #>> '{comanda,discount_cents}'), '2000');
SELECT pg_temp.igual('I: cupom mostra o total líquido R$80 (8000)',
  (private.brizu_cupom_dados(pg_temp.id('k')) #>> '{comanda,total_cents}'), '8000');
SELECT pg_temp.igual('I: o item do cupom traz o valor cheio R$100 (10000)',
  (private.brizu_cupom_dados(pg_temp.id('k')) #>> '{itens,0,total_cents}'), '10000');

-- as três frentes concordam: desconto do cupom = cheio do item - líquido da comanda = base da comissão correta
SELECT pg_temp.igual('I+F: desconto impresso (2000) = cheio do item (10000) - líquido (8000)',
  ((private.brizu_cupom_dados(pg_temp.id('k')) #>> '{itens,0,total_cents}')::int
     - (private.brizu_cupom_dados(pg_temp.id('k')) #>> '{comanda,total_cents}')::int)::text,
  (private.brizu_cupom_dados(pg_temp.id('k')) #>> '{comanda,discount_cents}'));

SELECT 'PROVA 3609x (cupom impresso + fechamento + comissão com desconto) OK' AS resultado;
ROLLBACK;
