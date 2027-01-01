-- Prova da 20261124003650: a vitrine pública mostra as PROMOÇÕES ativas (ALTO "promoções não aparecem").
-- brizu_vitrine_da_loja é SECURITY DEFINER exposta a anon; a chave 'promocoes' só pode trazer dado PÚBLICO.
-- supabase_admin (ver scripts/test-db-local.mjs). BEGIN ... ROLLBACK.
--   V  promoção ativa dentro da janela APARECE; só serviço público no nome; "todos os serviços" aparece;
--      promoção específica só de serviço oculto NÃO aparece; expirada/desligada/futura NÃO aparecem;
--      desligar/expirar depois faz SUMIR; nenhum id/shop_id vaza.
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
-- a chave 'promocoes' da vitrine da loja (a RPC é SECURITY DEFINER; lemos a saída direto)
CREATE FUNCTION pg_temp.promos() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT coalesce(public.brizu_vitrine_da_loja('prova-vitrine-promo-3650') -> 'promocoes', 'null'::jsonb)
$f$;
-- a promoção de nome X, ou NULL
CREATE FUNCTION pg_temp.promo(_nome text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT e FROM jsonb_array_elements(pg_temp.promos()) e WHERE e ->> 'nome' = _nome
$f$;

INSERT INTO ids (nome) VALUES ('dona'), ('loja'), ('s_pub'), ('s_hid'),
  ('todos'), ('socorte'), ('sosecreto'), ('corteesecreto'), ('expirada'), ('desligada'), ('futura');

DO $$
DECLARE v_hoje date;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id('dona'), '3650-' || pg_temp.id('dona') || '@teste.invalid', now());
  -- loja PUBLICADA: claimed + marketplace_visible + ramo barbearia entram na projeção pública
  INSERT INTO public.shops (id, owner_id, name, slug, plan_status, business_type, claim_status, marketplace_visible, ramos, timezone, trial_ends_at)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Vitrine Promo', 'prova-vitrine-promo-3650', 'active', 'barbearia', 'claimed', true,
          ARRAY['barbearia'], 'America/Sao_Paulo', now() + interval '20 days');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible) VALUES
    (pg_temp.id('s_pub'), pg_temp.id('loja'), 'Corte', 50, 30, true, true),
    (pg_temp.id('s_hid'), pg_temp.id('loja'), 'Secreto', 10, 30, true, false);
  v_hoje := private.brizu_dia_da_loja(pg_temp.id('loja'), now());
  INSERT INTO public.shop_promotions (id, shop_id, name, kind, value, service_ids, weekdays, starts_on, ends_on, active) VALUES
    (pg_temp.id('todos'),         pg_temp.id('loja'), 'Todos10',       'percent', 10, '{}',                                                  '{}', NULL, NULL, true),
    (pg_temp.id('socorte'),       pg_temp.id('loja'), 'SoCorte',       'percent', 15, ARRAY[pg_temp.id('s_pub')],                            '{}', NULL, NULL, true),
    (pg_temp.id('sosecreto'),     pg_temp.id('loja'), 'SoSecreto',     'percent', 20, ARRAY[pg_temp.id('s_hid')],                            '{}', NULL, NULL, true),
    (pg_temp.id('corteesecreto'), pg_temp.id('loja'), 'CorteESecreto', 'percent',  5, ARRAY[pg_temp.id('s_pub'), pg_temp.id('s_hid')],       '{}', NULL, NULL, true),
    (pg_temp.id('expirada'),      pg_temp.id('loja'), 'Expirada',      'percent', 30, '{}',                                                  '{}', NULL, v_hoje - 1, true),
    (pg_temp.id('desligada'),     pg_temp.id('loja'), 'Desligada',     'percent', 30, '{}',                                                  '{}', NULL, NULL, false),
    (pg_temp.id('futura'),        pg_temp.id('loja'), 'Futura',        'percent', 30, '{}',                                                  '{}', v_hoje + 1, NULL, true);
  SET LOCAL session_replication_role = origin;
END $$;

-- V) o que aparece e o que não aparece
SELECT pg_temp.igual('V: 3 promoções aparecem (todos, só-corte, corte+secreto)',
  jsonb_array_length(pg_temp.promos())::text, '3');
SELECT pg_temp.igual('V: Todos10 vale para todos os serviços',
  (pg_temp.promo('Todos10') ->> 'todos_servicos'), 'true');
SELECT pg_temp.igual('V: Todos10 sem lista de serviços (todos)',
  (pg_temp.promo('Todos10') -> 'servicos')::text, 'null');
SELECT pg_temp.igual('V: Todos10 traz tipo e valor',
  concat_ws(':', pg_temp.promo('Todos10') ->> 'tipo', pg_temp.promo('Todos10') ->> 'valor'), 'percent:10');
SELECT pg_temp.igual('V: SoCorte lista só o serviço público "Corte"',
  (pg_temp.promo('SoCorte') -> 'servicos')::text, '["Corte"]');
SELECT pg_temp.igual('V: SoCorte não é para todos',
  (pg_temp.promo('SoCorte') ->> 'todos_servicos'), 'false');
SELECT pg_temp.igual('V: CorteESecreto esconde o serviço oculto (só "Corte")',
  (pg_temp.promo('CorteESecreto') -> 'servicos')::text, '["Corte"]');
SELECT pg_temp.igual('V: SoSecreto (só serviço oculto) NÃO aparece',
  (pg_temp.promo('SoSecreto') IS NULL)::text, 'true');
SELECT pg_temp.igual('V: Expirada NÃO aparece',
  (pg_temp.promo('Expirada') IS NULL)::text, 'true');
SELECT pg_temp.igual('V: Desligada NÃO aparece',
  (pg_temp.promo('Desligada') IS NULL)::text, 'true');
SELECT pg_temp.igual('V: Futura NÃO aparece',
  (pg_temp.promo('Futura') IS NULL)::text, 'true');
-- não vaza dado interno
SELECT pg_temp.igual('V: nenhuma promoção vaza id/shop_id',
  (pg_temp.promos()::text ~ '"(id|shop_id|service_ids)"')::text, 'false');

-- V) dinâmica: desligar e expirar fazem sumir
UPDATE public.shop_promotions SET active = false WHERE id = pg_temp.id('todos');
SELECT pg_temp.igual('V: desligar Todos10 faz sumir (sobram 2)',
  jsonb_array_length(pg_temp.promos())::text, '2');
UPDATE public.shop_promotions SET ends_on = (private.brizu_dia_da_loja(pg_temp.id('loja'), now()) - 1) WHERE id = pg_temp.id('socorte');
SELECT pg_temp.igual('V: expirar SoCorte faz sumir (sobra 1)',
  jsonb_array_length(pg_temp.promos())::text, '1');

SELECT 'PROVA 3650 OK' AS resultado;
ROLLBACK;
