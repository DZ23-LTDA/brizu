-- Prova da 20261124003625 (promoção por serviço e dia) e 20261124003626 (cupom e promoção no agendamento).
-- Pela API de verdade (supabase_admin; ver scripts/test-db-local.mjs). Roda numa transação e DESFAZ tudo (ROLLBACK).
--   P  RLS de shop_promotions: gerência lê/cria/edita a sua; estranho e anon não; a loja não vê a da outra.
--   A  brizu_promocao_aplicavel: desconto certo por serviço/dia/janela; 0 fora do serviço, do dia ou da janela.
--   B  brizu_aplicar_promocao: embute no preço líquido; idempotente; não mexe em concluído.
--   W  as funções de agendamento (customer e guest) chamam brizu_aplicar_promocao.
--   C  brizu_resgatar_cupom_no_agendamento: cliente e staff resgatam; estranho não; idempotente por atendimento;
--      não acumula com promoção (vale o maior); inválido/inativo/expirado/esgotado recusa.
--   G  guarda anti-desconto-dobrado: cupom resgatado no agendamento não reaplica no fechamento (desconto 0).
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
DECLARE v text;
BEGIN
  BEGIN
    SET SESSION AUTHORIZATION authenticator;
    IF _quem = 'anon' THEN
      PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true); SET LOCAL ROLE anon;
    ELSE
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
      SET LOCAL ROLE authenticated;
    END IF;
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ':' || split_part(SQLERRM, ' for ', 1);
  END;
  RESET ROLE; RESET SESSION AUTHORIZATION;
  RETURN CASE WHEN v LIKE '{"ok"%' OR v LIKE '{"code"%' THEN coalesce(v::jsonb ->> 'code', 'ok') ELSE v END;
END $f$;

INSERT INTO ids (nome) VALUES ('dona'), ('gerente'), ('recepcao'), ('ana'), ('cliente'), ('estranho'), ('dona2'),
  ('loja'), ('loja2'), ('p:ana'), ('c'), ('corte'), ('barba'),
  ('promo'), ('ap1'), ('ap2'), ('ap3'), ('ap4'), ('ap5'), ('ap6'), ('ap7'),
  ('cup20'), ('fix5'), ('inativo'), ('exp'), ('lim'), ('fix20'), ('sw5'), ('sw30'), ('pct20');

DO $$
DECLARE v_dow integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3626-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'gerente', 'recepcao', 'ana', 'cliente', 'estranho', 'dona2');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  SELECT pg_temp.id(l), pg_temp.id(d), 'Prova 3626', 'prova-3626-' || pg_temp.id(l), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}'
    FROM (VALUES ('loja', 'dona'), ('loja2', 'dona2')) v(l, d);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(q), p::public.member_role
    FROM (VALUES ('dona', 'owner'), ('gerente', 'manager'), ('recepcao', 'reception'), ('ana', 'professional')) v(q, p);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja2'), pg_temp.id('dona2'), 'owner');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES (pg_temp.id('c'), pg_temp.id('loja'), 'Cliente', '61900003626', pg_temp.id('cliente'));
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 100, 30, 40), (pg_temp.id('barba'), pg_temp.id('loja'), 'Barba', 100, 30, 40);
  -- três atendimentos pendentes, R$100 cada; ap1 no serviço com promoção, ap2/ap3 em barba (sem promoção)
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('ap1'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '1 day', now() + interval '1 day' + interval '30 min', 'pending', 100),
         (pg_temp.id('ap2'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('barba'), now() + interval '2 day', now() + interval '2 day' + interval '30 min', 'pending', 100),
         (pg_temp.id('ap3'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('barba'), now() + interval '3 day', now() + interval '3 day' + interval '30 min', 'pending', 100),
         -- ap4/ap5 (corte, com promoção) para o "vale o maior" no fechamento; ap6 (corte) para a troca de cupom
         (pg_temp.id('ap4'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '4 day', now() + interval '4 day' + interval '30 min', 'pending', 100),
         (pg_temp.id('ap5'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '5 day', now() + interval '5 day' + interval '30 min', 'pending', 100),
         (pg_temp.id('ap6'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '6 day', now() + interval '6 day' + interval '30 min', 'pending', 100),
         (pg_temp.id('ap7'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() + interval '7 day', now() + interval '7 day' + interval '30 min', 'pending', 100);
  SET LOCAL session_replication_role = origin;
  -- promoção: 10% no corte, todos os dias, janela aberta
  INSERT INTO public.shop_promotions (id, shop_id, name, kind, value, service_ids, weekdays, active)
  VALUES (pg_temp.id('promo'), pg_temp.id('loja'), 'Corte 10', 'percent', 10, ARRAY[pg_temp.id('corte')], '{}', true);
  -- cupons da loja
  INSERT INTO public.coupons (id, shop_id, code, kind, value, max_uses, used_count, expires_at, active) VALUES
    (pg_temp.id('cup20'), pg_temp.id('loja'), 'CUP20', 'percent', 20, NULL, 0, NULL, true),
    (pg_temp.id('fix5'),  pg_temp.id('loja'), 'FIX5',  'fixed',   5, NULL, 0, NULL, true),
    (pg_temp.id('inativo'), pg_temp.id('loja'), 'INATIVO', 'percent', 30, NULL, 0, NULL, false),
    (pg_temp.id('exp'), pg_temp.id('loja'), 'EXP', 'percent', 30, NULL, 0, now() - interval '1 day', true),
    (pg_temp.id('lim'), pg_temp.id('loja'), 'LIM', 'percent', 30, 1, 1, NULL, true),
    -- cupons fixos para o fechamento "vale o maior" e a troca de cupom
    (pg_temp.id('fix20'), pg_temp.id('loja'), 'FIX20', 'fixed', 20, NULL, 0, NULL, true),
    (pg_temp.id('sw5'),   pg_temp.id('loja'), 'SW5',   'fixed',  5, NULL, 0, NULL, true),
    (pg_temp.id('sw30'),  pg_temp.id('loja'), 'SW30',  'fixed', 30, NULL, 0, NULL, true),
    (pg_temp.id('pct20'), pg_temp.id('loja'), 'PCT20', 'percent', 20, NULL, 0, NULL, true);
END $$;

-- P) RLS de shop_promotions
SELECT pg_temp.igual('P: gerente lê a própria promoção',
  pg_temp.api('gerente', format('SELECT count(*)::text FROM public.shop_promotions WHERE shop_id = %L', pg_temp.id('loja'))), '1');
SELECT pg_temp.igual('P: estranho não vê promoção da loja',
  pg_temp.api('estranho', format('SELECT count(*)::text FROM public.shop_promotions WHERE shop_id = %L', pg_temp.id('loja'))), '0');
-- anon não tem GRANT na tabela (como em coupons): nega no nível da tabela, nem chega à RLS
SELECT pg_temp.igual('P: anon não lê promoção (sem grant)',
  left(pg_temp.api('anon', format('SELECT count(*)::text FROM public.shop_promotions WHERE shop_id = %L', pg_temp.id('loja'))), 5), '42501');
SELECT pg_temp.igual('P: dona de outra loja não vê a promoção',
  pg_temp.api('dona2', format('SELECT count(*)::text FROM public.shop_promotions WHERE shop_id = %L', pg_temp.id('loja'))), '0');
SELECT pg_temp.igual('P: gerente cria promoção na própria loja',
  pg_temp.api('gerente', format('INSERT INTO public.shop_promotions (shop_id, name, kind, value) VALUES (%L, ''Nova'', ''percent'', 5) RETURNING ''ok''', pg_temp.id('loja'))), 'ok');
SELECT pg_temp.igual('P: estranho NÃO cria promoção na loja',
  left(pg_temp.api('estranho', format('INSERT INTO public.shop_promotions (shop_id, name, kind, value) VALUES (%L, ''Má'', ''percent'', 5) RETURNING ''ok''', pg_temp.id('loja'))), 5), '42501');
-- limpa a promoção 'Nova' criada acima (vale p/ todos os serviços) para não poluir as seções A/B/C
DELETE FROM public.shop_promotions WHERE shop_id = pg_temp.id('loja') AND name = 'Nova';

-- A) brizu_promocao_aplicavel (direto, como a API roda por dentro)
SELECT pg_temp.igual('A: 10% de R$100 no corte = 1000',
  (SELECT private.brizu_promocao_aplicavel(pg_temp.id('loja'), pg_temp.id('corte'), now() + interval '1 day', 10000)::text), '1000');
SELECT pg_temp.igual('A: barba (fora dos serviços) = 0',
  (SELECT private.brizu_promocao_aplicavel(pg_temp.id('loja'), pg_temp.id('barba'), now() + interval '1 day', 10000)::text), '0');
-- dia: promoção só sábado (6); num dia que não é sábado = 0
UPDATE public.shop_promotions SET weekdays = ARRAY[ (extract(dow FROM (now() + interval '1 day'))::integer + 3) % 7 ] WHERE id = pg_temp.id('promo');
SELECT pg_temp.igual('A: dia que não bate = 0',
  (SELECT private.brizu_promocao_aplicavel(pg_temp.id('loja'), pg_temp.id('corte'), now() + interval '1 day', 10000)::text), '0');
UPDATE public.shop_promotions SET weekdays = ARRAY[ extract(dow FROM (private.brizu_dia_da_loja(pg_temp.id('loja'), now() + interval '1 day')))::integer ] WHERE id = pg_temp.id('promo');
SELECT pg_temp.igual('A: dia que bate (relógio da loja) = 1000',
  (SELECT private.brizu_promocao_aplicavel(pg_temp.id('loja'), pg_temp.id('corte'), now() + interval '1 day', 10000)::text), '1000');
-- janela: fora dela = 0
UPDATE public.shop_promotions SET weekdays = '{}', ends_on = (private.brizu_dia_da_loja(pg_temp.id('loja'), now()) - 1) WHERE id = pg_temp.id('promo');
SELECT pg_temp.igual('A: fora da janela = 0',
  (SELECT private.brizu_promocao_aplicavel(pg_temp.id('loja'), pg_temp.id('corte'), now() + interval '1 day', 10000)::text), '0');
UPDATE public.shop_promotions SET ends_on = NULL WHERE id = pg_temp.id('promo');

-- B) brizu_aplicar_promocao embute no líquido, idempotente
SELECT pg_temp.igual('B: aplica 1000 no ap1', (SELECT private.brizu_aplicar_promocao(pg_temp.id('ap1'))::text), '1000');
SELECT pg_temp.igual('B: ap1 price líquido 90',
  (SELECT price::text FROM public.appointments WHERE id = pg_temp.id('ap1')), '90.00');
SELECT pg_temp.igual('B: ap1 cheio 10000',
  (SELECT preco_cheio_cents::text FROM public.appointments WHERE id = pg_temp.id('ap1')), '10000');
SELECT pg_temp.igual('B: ap1 desconto 1000',
  (SELECT desconto_cents::text FROM public.appointments WHERE id = pg_temp.id('ap1')), '1000');
SELECT pg_temp.igual('B: idempotente, 2ª vez 0', (SELECT private.brizu_aplicar_promocao(pg_temp.id('ap1'))::text), '0');

-- W) o agendamento online chama a promoção
SELECT pg_temp.igual('W: customer chama brizu_aplicar_promocao',
  (pg_get_functiondef('public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)'::regprocedure) LIKE '%brizu_aplicar_promocao%')::text, 'true');
SELECT pg_temp.igual('W: guest (núcleo) chama brizu_aplicar_promocao',
  (pg_get_functiondef('public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)'::regprocedure) LIKE '%brizu_aplicar_promocao%')::text, 'true');

-- C) resgate de cupom no agendamento. ap2 (barba, sem promoção) começa sem desconto.
SELECT pg_temp.igual('C: estranho NÃO resgata no ap2',
  left(pg_temp.api('estranho', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap2'))), 5), '42501');
SELECT pg_temp.igual('C: cliente resgata CUP20 no ap2 (20% de 100 = 2000)',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, discount_cents, price, coalesce(reason,''-'')) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap2'))), 't:2000:80.00:-');
SELECT pg_temp.igual('C: ap2 price líquido 80',
  (SELECT price::text FROM public.appointments WHERE id = pg_temp.id('ap2')), '80.00');
SELECT pg_temp.igual('C: CUP20 usado 1 vez',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('cup20')), '1');
SELECT pg_temp.igual('C: idempotente por atendimento (2ª vez, mesmo, sem contar)',
  pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap2'))), 'ja_resgatado_neste_agendamento');
SELECT pg_temp.igual('C: CUP20 ainda usado só 1 vez',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('cup20')), '1');
SELECT pg_temp.igual('C: staff (recepcao) também resgata (ap3, FIX5 = R$5)',
  pg_temp.api('recepcao', format('SELECT concat_ws('':'', ok, discount_cents, price) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''FIX5'')', pg_temp.id('ap3'))), 't:500:95.00');
-- plano vencido: nem cliente nem equipe resgatam, e nada muda no horário nem no cupom
SAVEPOINT plano;
UPDATE public.shops SET trial_ends_at = now() - interval '100 days' WHERE id = (SELECT shop_id FROM public.appointments WHERE id = pg_temp.id('ap1'));
SELECT pg_temp.igual('C: ATAQUE plano vencido, cliente',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, reason) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap1'))), 'f:agendamento_nao_ajustavel');
SELECT pg_temp.igual('C: ATAQUE plano vencido, equipe',
  pg_temp.api('recepcao', format('SELECT concat_ws('':'', ok, reason) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap1'))), 'f:agendamento_nao_ajustavel');
SELECT pg_temp.igual('C: plano vencido não mexeu no horário nem no cupom',
  (SELECT desconto_cents::text FROM public.appointments WHERE id = pg_temp.id('ap1')) || ':' || (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('cup20')), '1000:1');
ROLLBACK TO SAVEPOINT plano;
-- não acumula: no ap1 (promoção 1000) um cupom menor (FIX5=500) recusa e não consome
SELECT pg_temp.igual('C: cupom menor que a promoção recusa',
  pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''FIX5'')', pg_temp.id('ap1'))), 'desconto_atual_maior');
SELECT pg_temp.igual('C: FIX5 não foi consumido pelo ap1',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '1');
-- cupom maior que a promoção vence (CUP20=2000 > 1000)
SELECT pg_temp.igual('C: cupom maior vence a promoção no ap1',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, discount_cents, price) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap1'))), 't:2000:80.00');
-- inválidos
SELECT pg_temp.igual('C: inexistente', pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''ZZZ'')', pg_temp.id('ap3'))), 'nao_encontrado');
SELECT pg_temp.igual('C: inativo', pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''INATIVO'')', pg_temp.id('ap3'))), 'inativo');
SELECT pg_temp.igual('C: expirado', pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''EXP'')', pg_temp.id('ap3'))), 'expirado');
SELECT pg_temp.igual('C: esgotado', pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''LIM'')', pg_temp.id('ap3'))), 'limite_atingido');

-- G) guarda anti-desconto-dobrado: ap2 resgatou CUP20 no agendamento (price 80). Abre a comanda e fecha com CUP20:
-- o item nasce líquido (8000) e o fechamento não aplica de novo (desconto 0), CUP20 segue usado só 1 vez.
SELECT pg_temp.igual('G: abre comanda do ap2',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap2'))), 'true');
SELECT pg_temp.igual('G: item da comanda nasce líquido (8000)',
  (SELECT i.total_cents::text FROM public.comanda_items i JOIN public.comandas k ON k.id = i.comanda_id WHERE k.appointment_id = pg_temp.id('ap2')), '8000');
-- o cupom cujo desconto (1600 = 20% de 8000) não bate o embutido (2000) devolve 0 sem contar (promocao_maior_ou_igual)
SELECT pg_temp.igual('G: fechar com CUP20 não dobra o desconto (0, total segue 8000)',
  pg_temp.api('recepcao', format($q$SELECT coalesce(coupon_error, '') || ':' || discount_cents || ':' || total_cents FROM public.dz23_close_comanda(%L, (SELECT id FROM public.comandas WHERE appointment_id = %L), 'pix', 0, 'CUP20')$q$, pg_temp.id('loja'), pg_temp.id('ap2'))), ':0:8000');
-- CUP20 foi resgatado em 2 atendimentos (ap2 e ap1) na seção C; o fechamento não contou um 3º (desconto 0)
SELECT pg_temp.igual('G: CUP20 segue usado 2 vezes (o fechamento não contou de novo)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('cup20')), '2');

-- H) vale o maior no fechamento: cupom DIFERENTE só aplica o EXCEDENTE sobre o desconto embutido no agendamento.
-- ap4: promoção 1000 embutida (preço 90, item 9000). Fecha com FIX20 (R$20): 2000 - 1000 = 1000 de excedente → total 8000.
SELECT pg_temp.igual('H: promoção embute 1000 no ap4',
  (SELECT private.brizu_aplicar_promocao(pg_temp.id('ap4'))::text), '1000');
SELECT pg_temp.igual('H: abre comanda do ap4',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap4'))), 'true');
SELECT pg_temp.igual('H: FIX20 (R$20) sobre promo R$10 aplica só o excedente R$10 (total 8000, não 7000)',
  pg_temp.api('recepcao', format($q$SELECT coalesce(coupon_error, '') || ':' || discount_cents || ':' || total_cents FROM public.dz23_close_comanda(%L, (SELECT id FROM public.comandas WHERE appointment_id = %L), 'pix', 0, 'FIX20')$q$, pg_temp.id('loja'), pg_temp.id('ap4'))), ':1000:8000');
SELECT pg_temp.igual('H: FIX20 contou 1 uso (aplicou excedente)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix20')), '1');
-- ap5: promoção 1000 embutida. Fecha com SW5 (R$5 < promo R$10): 500 - 1000 → 0, total segue 9000, SW5 não conta
SELECT pg_temp.igual('H: promoção embute 1000 no ap5',
  (SELECT private.brizu_aplicar_promocao(pg_temp.id('ap5'))::text), '1000');
SELECT pg_temp.igual('H: abre comanda do ap5',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap5'))), 'true');
SELECT pg_temp.igual('H: SW5 (R$5) < promo R$10 não desconta mais (0, total 9000)',
  pg_temp.api('recepcao', format($q$SELECT coalesce(coupon_error, '') || ':' || discount_cents || ':' || total_cents FROM public.dz23_close_comanda(%L, (SELECT id FROM public.comandas WHERE appointment_id = %L), 'pix', 0, 'SW5')$q$, pg_temp.id('loja'), pg_temp.id('ap5'))), ':0:9000');
SELECT pg_temp.igual('H: SW5 não foi gasto (used 0)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('sw5')), '0');
-- ap7: cupom PERCENTUAL sobre promoção. O cupom vale sobre o CHEIO (20% de 10000 = 2000), não sobre o líquido
-- (20% de 9000 = 1800): excedente 2000-1000 = 1000 → total 8000 (R$20 off), nunca 8200 (o bug de calcular no líquido).
SELECT pg_temp.igual('H: promoção embute 1000 no ap7',
  (SELECT private.brizu_aplicar_promocao(pg_temp.id('ap7'))::text), '1000');
SELECT pg_temp.igual('H: abre comanda do ap7',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap7'))), 'true');
SELECT pg_temp.igual('H: PCT20 (20% sobre o CHEIO) rende R$20 → total 8000, não 8200',
  pg_temp.api('recepcao', format($q$SELECT coalesce(coupon_error, '') || ':' || discount_cents || ':' || total_cents FROM public.dz23_close_comanda(%L, (SELECT id FROM public.comandas WHERE appointment_id = %L), 'pix', 0, 'PCT20')$q$, pg_temp.id('loja'), pg_temp.id('ap7'))), ':1000:8000');

-- I) trocar cupom no agendamento por um melhor devolve o uso do descartado (não queima dois).
-- ap6 (sem promoção): resgata SW5 (R$5) → preço 95, SW5 usado 1. Depois SW30 (R$30 > R$5) → SW5 volta a 0, SW30 1, preço 70.
SELECT pg_temp.igual('I: cliente resgata SW5 no ap6 (R$5)',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, discount_cents, price) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''SW5'')', pg_temp.id('ap6'))), 't:500:95.00');
SELECT pg_temp.igual('I: SW5 usado 1 após o primeiro resgate',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('sw5')), '1');
SELECT pg_temp.igual('I: troca por SW30 (R$30) maior vence e embute',
  pg_temp.api('cliente', format('SELECT concat_ws('':'', ok, discount_cents, price) FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''SW30'')', pg_temp.id('ap6'))), 't:3000:70.00');
SELECT pg_temp.igual('I: SW5 teve o uso devolvido (volta a 0)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('sw5')), '0');
SELECT pg_temp.igual('I: SW30 conta 1 uso',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('sw30')), '1');
SELECT pg_temp.igual('I: só o resgate de SW30 fica no ap6 (1 linha)',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap6')), '1');

-- J) depois que o atendimento vira comanda, o resgate no agendamento é recusado (o cupom vai pelo fechamento):
-- sem isto, (1) a comanda já copiou o preço e fecharia no valor antigo; (2) a troca mexeria na redenção do fechamento.
SELECT pg_temp.igual('J: abre comanda do ap6',
  pg_temp.api('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), pg_temp.id('ap6'))), 'true');
SELECT pg_temp.igual('J: com comanda, o resgate no agendamento recusa (ja_tem_comanda)',
  pg_temp.api('cliente', format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, ''CUP20'')', pg_temp.id('ap6'))), 'ja_tem_comanda');
SELECT pg_temp.igual('J: a redenção anterior (SW30) do ap6 fica intacta',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap6') AND comanda_id IS NULL), '1');
SELECT pg_temp.igual('J: SW30 segue com 1 uso (a recusa não devolveu)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('sw30')), '1');

-- K) atendimento cancelado libera o cupom resgatado no agendamento (gatilho): o ap3 tinha FIX5 (seção C, used 1).
-- Cancelar devolve o uso e apaga a redenção — um horário que não aconteceu não pode queimar um cupom limitado.
SELECT pg_temp.igual('K: ap3 tinha 1 redenção de agendamento antes do cancelamento',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap3') AND comanda_id IS NULL), '1');
SELECT pg_temp.igual('K: FIX5 estava usado 1 antes do cancelamento',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '1');
UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('ap3');
SELECT pg_temp.igual('K: cancelar apagou a redenção de agendamento do ap3',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('ap3') AND comanda_id IS NULL), '0');
SELECT pg_temp.igual('K: FIX5 teve o uso devolvido (volta a 0)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '0');

-- L) a FALTA (no_show) NÃO devolve o cupom: o horário foi reservado e perdido por culpa do cliente, e "desfazer
-- falta" reabre o atendimento para concluir COM o desconto; devolver na falta deixaria o cupom voltar ao estoque e
-- o atendimento concluir com desconto. Só o CANCELAMENTO devolve, de forma idempotente (não fica negativo). FIX5
-- voltou a 0 na seção K; apL é um atendimento de BARBA (sem a promoção do corte, para o cupom valer de fato).
DO $semente_L$
DECLARE v_ap uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (v_ap, pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('barba'),
          now() + interval '8 day', now() + interval '8 day' + interval '30 min', 'pending', 100);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids (nome, id) VALUES ('apL', v_ap);
END $semente_L$;
SELECT pg_temp.igual('L: resgatar FIX5 no agendamento do apL (barba, sem promoção)',
  pg_temp.api('cliente', format($q$SELECT ok::text FROM public.brizu_resgatar_cupom_no_agendamento(%L, 'FIX5')$q$, pg_temp.id('apL'))), 'true');
SELECT pg_temp.igual('L: FIX5 ficou com 1 uso após o resgate',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '1');
-- falta: NÃO devolve
UPDATE public.appointments SET status = 'no_show' WHERE id = pg_temp.id('apL');
SELECT pg_temp.igual('L: a falta NÃO apagou a redenção de agendamento',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('apL') AND comanda_id IS NULL), '1');
SELECT pg_temp.igual('L: a falta NÃO devolveu o uso (segue 1)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '1');
-- desfazer falta (reabre o atendimento, status volta a ativo): segue com o cupom, pronto para concluir
UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('apL');
SELECT pg_temp.igual('L: reabrir (desfazer falta) manteve o uso em 1 (concluiria com desconto)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '1');
-- cancelar: devolve o uso e apaga a redenção
UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('apL');
SELECT pg_temp.igual('L: cancelar devolveu o uso (0)',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '0');
SELECT pg_temp.igual('L: cancelar apagou a redenção de agendamento',
  (SELECT count(*)::text FROM public.coupon_redemptions WHERE appointment_id = pg_temp.id('apL') AND comanda_id IS NULL), '0');
-- cancelar de novo (idempotente): não vai abaixo de 0
UPDATE public.appointments SET status = 'canceled', updated_at = now() WHERE id = pg_temp.id('apL');
SELECT pg_temp.igual('L: cancelar de novo não deixa o uso negativo',
  (SELECT used_count::text FROM public.coupons WHERE id = pg_temp.id('fix5')), '0');

SELECT 'PROVA 3625/3626 OK' AS resultado;
ROLLBACK;
