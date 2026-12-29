-- PLANO-BRIZU R63 (migração 20261124003592): os números da plataforma somados no banco.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel usa a sessão authenticator).
--
-- O banco pode já ter lojas, então o resumo é conferido pela DIFERENÇA entre antes e depois da semente.
-- Prova: 1.200 lojas e uma delas com 3.000 lançamentos, sem corte; devolução pela coluna, nunca pelo nome; 30 dias no
-- horário de Brasília; vencido e suspenso contados; o price_id certo por loja; mais de 500 lojas recusado; só o servidor executa.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE fotos (quando text PRIMARY KEY, r jsonb NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
GRANT SELECT, INSERT ON fotos TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio anyelement, _certo anyelement) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.recusa(_q text, _estado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = _estado THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: devia recusar (%): %', _estado, _q;
END $f$;
-- quanto um número do resumo cresceu com a semente
CREATE FUNCTION pg_temp.cresceu(_grupo text, _campo text) RETURNS bigint LANGUAGE sql STABLE AS $f$
  SELECT (d.r->_grupo->>_campo)::bigint - (a.r->_grupo->>_campo)::bigint
    FROM fotos a, fotos d WHERE a.quando = 'antes' AND d.quando = 'depois'
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
INSERT INTO fotos VALUES ('antes', public.brizu_plataforma_resumo());
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $monta$
DECLARE v_receita uuid; v_cat uuid; v_prof uuid; v_serv uuid; v_dia date; v_longe date;
BEGIN
  INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['dona','grande','vazia','noronha','teste','atrasada','cancelada',
    'cancelada_antiga','manual','cartao','cartao_sem_espelho','vencida']) n;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, last_sign_in_at)
  VALUES (pg_temp.id('dona'), 'prova-plataforma-dona@teste.invalid', '2026-01-02 03:04:05+00');
  INSERT INTO public.shops (id, owner_id, name, slug, plan, plan_cycle, plan_origem, plan_status, trial_ends_at, created_at, updated_at, timezone, ramos)
  SELECT pg_temp.id(x.nome), CASE WHEN x.nome = 'vazia' THEN gen_random_uuid() ELSE pg_temp.id('dona') END,
         'Prova ' || x.nome, 'prova-plataforma-' || pg_temp.id(x.nome), x.plano, x.ciclo, x.origem, x.situacao,
         now() + x.teste, now() - x.idade, now() - x.mexida, x.fuso, ARRAY['barbearia']
    FROM (VALUES
      ('grande', 'prova-pro', 'yearly', 'woovi', 'active', interval '-5 days', interval '40 days', interval '0', 'America/Manaus'),
      ('vazia', 'prova-pro', 'yearly', 'woovi', 'active', interval '5 days', interval '100 days', interval '0', 'America/Sao_Paulo'),
      ('noronha', 'prova-pro', NULL, NULL, 'active', NULL, interval '100 days', interval '0', 'America/Noronha'),
      ('teste', 'prova-pro', NULL, NULL, 'trialing', interval '5 days', interval '1 day', interval '0', 'America/Sao_Paulo'),
      ('atrasada', 'prova-pro', 'monthly', 'stripe', 'past_due', interval '-5 days', interval '100 days', interval '0', 'America/Sao_Paulo'),
      ('cancelada', 'prova-pro', 'monthly', 'stripe', 'canceled', interval '-5 days', interval '100 days', interval '29 days', 'America/Sao_Paulo'),
      ('cancelada_antiga', 'prova-pro', 'monthly', 'stripe', 'canceled', NULL, interval '100 days', interval '31 days', 'America/Sao_Paulo'),
      ('manual', 'prova-pro', 'monthly', 'manual', 'active', NULL, interval '100 days', interval '0', 'America/Sao_Paulo'),
      ('cartao', 'prova-pro', 'monthly', 'stripe', 'active', NULL, interval '100 days', interval '0', 'America/Sao_Paulo'),
      ('cartao_sem_espelho', 'prova-pro', 'monthly', 'stripe', 'active', NULL, interval '100 days', interval '0', 'America/Sao_Paulo'),
      ('vencida', 'prova-pro', 'monthly', 'stripe', 'active', NULL, interval '100 days', interval '0', 'America/Sao_Paulo')
    ) AS x(nome, plano, ciclo, origem, situacao, teste, idade, mexida, fuso);
  UPDATE public.shops SET plan_expires_at = now() - interval '1 day' WHERE id = pg_temp.id('vencida');
  UPDATE public.shops SET plan_expires_at = now() + interval '20 days' WHERE id = pg_temp.id('cartao');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('cartao_sem_espelho');
  -- atrasada com o período pago ainda correndo: o plano vale, e ela é ativa
  UPDATE public.shops SET plan_expires_at = now() + interval '5 days' WHERE id = pg_temp.id('atrasada');
  -- mais lojas do que uma resposta da API traz
  INSERT INTO public.shops (owner_id, name, slug, plan, plan_cycle, plan_origem, plan_status, trial_ends_at, created_at, ramos)
  SELECT pg_temp.id('dona'), 'Prova massa', 'prova-plataforma-massa-' || i, 'prova-massa', 'monthly', 'woovi', 'active', NULL,
         now() - interval '100 days', ARRAY['barbearia']
    FROM generate_series(1, 1189) i;
  -- pré-cadastro com a data de teste vencida: não conta como teste
  UPDATE public.shops SET claim_status = 'imported', trial_ends_at = now() - interval '1 day'
   WHERE slug = 'prova-plataforma-massa-1';

  -- a assinatura que vale: de verdade antes da de teste, em vigor antes da cancelada, depois a mais recente
  INSERT INTO public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment, updated_at)
  SELECT pg_temp.id('dona'), pg_temp.id(x.loja), 'prova-' || x.preco, 'prova', 'prova', x.preco, x.situacao, x.ambiente, now() - x.idade
    FROM (VALUES
      ('cartao', 'p-teste', 'active', 'sandbox', interval '0'),
      ('cartao', 'p-cancelada', 'canceled', 'live', interval '1 day'),
      ('cartao', 'p-anterior', 'active', 'live', interval '9 days'),
      ('cartao', 'p-certa', 'active', 'live', interval '2 days'),
      -- quem paga por Pix não mostra o preço do cartão antigo
      ('grande', 'p-do-cartao-antigo', 'active', 'live', interval '0')
    ) AS x(loja, preco, situacao, ambiente, idade);

  INSERT INTO public.professionals (shop_id, name, active) VALUES
    (pg_temp.id('grande'), 'A', true), (pg_temp.id('grande'), 'B', true), (pg_temp.id('grande'), 'Saiu', false);
  SELECT p.id INTO v_prof FROM public.professionals p WHERE p.shop_id = pg_temp.id('grande') AND p.active LIMIT 1;
  INSERT INTO public.clients (shop_id, name, phone)
  SELECT pg_temp.id('grande'), 'Cliente ' || i, '6190000' || lpad(i::text, 4, '0') FROM generate_series(1, 1500) i;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at)
  SELECT pg_temp.id('grande'), v_prof, gen_random_uuid(), now() + i * interval '1 hour', now() + i * interval '1 hour' + interval '30 minutes'
    FROM generate_series(1, 1100) i;

  -- o dia de Brasília, o mesmo da conta: com o de outro fuso a prova falharia uma hora por dia
  v_dia := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (pg_temp.id('grande'), 'Devoluções', 'expense') RETURNING id INTO v_cat;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  SELECT pg_temp.id('grande'), 'income', 100, v_dia FROM generate_series(1, 3000);
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date) VALUES
    (pg_temp.id('grande'), 'income', 7000, v_dia - 29),   -- o primeiro dos 30 dias
    (pg_temp.id('grande'), 'income', 50000, v_dia - 30),  -- fora
    (pg_temp.id('grande'), 'income', 900, v_dia + 1);     -- marcada para amanhã
  SELECT f.id INTO v_receita FROM public.finance_entries f WHERE f.shop_id = pg_temp.id('grande') AND f.amount_cents = 50000;
  INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, entry_date, devolve_receita_id) VALUES
    (pg_temp.id('grande'), v_cat, 'expense', 20000, v_dia, v_receita),  -- devolve hoje a venda antiga
    (pg_temp.id('grande'), v_cat, 'expense', 333, v_dia, NULL),         -- à mão, com o mesmo nome: despesa
    (pg_temp.id('grande'), NULL, 'expense', 444, v_dia, NULL);
  -- vale o dia de Brasília, mesmo para quem vive em outro fuso
  v_longe := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date) VALUES
    (pg_temp.id('noronha'), 'income', 11, v_longe),
    (pg_temp.id('noronha'), 'income', 13, v_longe - 29),
    (pg_temp.id('noronha'), 'income', 17, v_longe - 30),
    (pg_temp.id('noronha'), 'income', 19, v_longe + 1);
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
INSERT INTO fotos VALUES ('depois', public.brizu_plataforma_resumo());

-- 1) as contagens, com 1.200 lojas a mais
SELECT pg_temp.igual('lojas.' || c.campo, pg_temp.cresceu('lojas', c.campo), c.certo)
  FROM (VALUES ('total', 1200::bigint), ('ativas', 1196), ('suspensas', 1), ('em_teste', 1), ('atrasadas', 1), ('canceladas', 2),
               ('novas_30d', 1), ('novas_30d_anteriores', 1), ('testes_terminados', 3), ('testes_que_ficaram', 2),
               ('canceladas_30d_aprox', 1)) AS c(campo, certo);

-- 2) o movimento: 3.000 x 1,00 + 70,00 da grande e 0,24 da outra, nos dias de Brasília; só a devolução de verdade
SELECT pg_temp.igual('receitas de 30 dias', pg_temp.cresceu('movimento_30d', 'receitas_centavos'), 307024::bigint);
SELECT pg_temp.igual('devoluções de 30 dias', pg_temp.cresceu('movimento_30d', 'devolucoes_centavos'), 20000::bigint);

-- 3) as ativas por plano, ciclo, origem, preço do cartão e vencimento
SELECT pg_temp.igual('ativas',
  (SELECT jsonb_object_agg(concat_ws('|', g->>'plano', coalesce(g->>'ciclo', '-'), coalesce(g->>'origem', '-'), coalesce(g->>'preco', '-'),
                           CASE WHEN (g->>'vencida')::boolean THEN 'vencida' END),
                           g->'quantidade')
     FROM fotos f, jsonb_array_elements(f.r->'ativas') g WHERE f.quando = 'depois' AND g->>'plano' LIKE 'prova-%'),
  '{"prova-massa|monthly|woovi|-": 1189, "prova-pro|monthly|stripe|-|vencida": 1, "prova-pro|yearly|woovi|-": 2, "prova-pro|-|-|-": 1, "prova-pro|monthly|manual|-": 1,
    "prova-pro|monthly|stripe|p-certa": 1, "prova-pro|monthly|stripe|-": 1}'::jsonb);
SELECT pg_temp.igual('ativas somam as ativas',
  (SELECT sum((g->>'quantidade')::bigint)::bigint FROM fotos f, jsonb_array_elements(f.r->'ativas') g WHERE f.quando = 'depois'),
  (SELECT (f.r->'lojas'->>'ativas')::bigint FROM fotos f WHERE f.quando = 'depois'));

-- 4) por loja: a grande inteira, a sem movimento com zeros, a dona desconhecida sem e-mail, a não pedida de fora
SELECT pg_temp.igual('loja grande', to_jsonb(n) - 'shop_id' - 'dona_ultimo_login',
  '{"dona_email": "prova-plataforma-dona@teste.invalid", "profissionais": 2, "clientes": 1500, "atendimentos": 1100,
    "receitas_centavos": 357900, "devolucoes_centavos": 20000}'::jsonb)
  FROM public.brizu_plataforma_numeros_das_lojas(ARRAY[pg_temp.id('grande')]) n;
SELECT pg_temp.igual('último login', n.dona_ultimo_login, '2026-01-02 03:04:05+00'::timestamptz)
  FROM public.brizu_plataforma_numeros_das_lojas(ARRAY[pg_temp.id('grande')]) n;
SELECT pg_temp.igual('loja vazia', to_jsonb(n) - 'shop_id',
  '{"dona_email": null, "dona_ultimo_login": null, "profissionais": 0, "clientes": 0, "atendimentos": 0,
    "receitas_centavos": 0, "devolucoes_centavos": 0}'::jsonb)
  FROM public.brizu_plataforma_numeros_das_lojas(ARRAY[pg_temp.id('vazia')]) n;
SELECT pg_temp.igual('só as pedidas, uma vez cada',
  (SELECT array_agg(n.shop_id ORDER BY n.shop_id)
     FROM public.brizu_plataforma_numeros_das_lojas(ARRAY[pg_temp.id('vazia'), pg_temp.id('grande'), pg_temp.id('vazia'), gen_random_uuid()]) n),
  (SELECT array_agg(i.id ORDER BY i.id) FROM ids i WHERE i.nome IN ('vazia', 'grande')));
SELECT pg_temp.igual('nenhuma pedida', (SELECT count(*) FROM public.brizu_plataforma_numeros_das_lojas('{}')), 0::bigint);
SELECT pg_temp.igual('500 cabem', (SELECT count(*) FROM public.brizu_plataforma_numeros_das_lojas(array_fill(pg_temp.id('vazia'), ARRAY[500]))), 1::bigint);
SELECT pg_temp.recusa('SELECT * FROM public.brizu_plataforma_numeros_das_lojas(array_fill(gen_random_uuid(), ARRAY[501]))', '22023');

-- 5) nenhum papel do navegador executa, nem o super_admin com o segundo fator
RESET ROLE;
DO $papeis$
DECLARE papel text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'aal', 'aal2', 'sub', pg_temp.id('dona'))::text, true);
  FOREACH papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', papel);
    PERFORM pg_temp.recusa('SELECT public.brizu_plataforma_resumo()', '42501');
    PERFORM pg_temp.recusa('SELECT * FROM public.brizu_plataforma_numeros_das_lojas(ARRAY[]::uuid[])', '42501');
    RESET ROLE;
  END LOOP;
END $papeis$;
RESET SESSION AUTHORIZATION;

DO $fim$ BEGIN RAISE NOTICE 'numeros-da-plataforma: OK'; END $fim$;
ROLLBACK;
