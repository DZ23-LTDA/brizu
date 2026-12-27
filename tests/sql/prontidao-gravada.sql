-- 20261124003150: a prontidão gravada (private.brizu_prontidao_loja).
-- Usa as duas lojas prontas da semente (ci-semente-loja-a e -b) e muda o que precisa DENTRO desta
-- transação, que é desfeita.
--   1) estrutura e permissões: a tabela e as funções do cálculo são fechadas a todos os papéis da API;
--      a rotina só do servidor; a função das cidades e as buscas com os GRANT esperados;
--   2) paridade: toda loja tem linha, e a linha válida vale o que a função diz;
--   3) cada gatilho: serviços, profissionais, quem faz o quê, expediente (inclusive troca de loja),
--      concessões (inclusive troca de loja), a própria loja (inserção, colunas da regra, exclusão) e
--      plan_entitlements (invalida tudo; a rotina regrava);
--   4) quem lê: a view, marketplace_shops e a conferência do dia usam a linha só antes do prazo; com o
--      prazo vencido, a linha invalidada ou sem linha, a função (o valor exato);
--   5) o prazo: o menor instante futuro entre teste, plano pago, carência de 3 dias e concessão; sem
--      nenhum, o teto de 1 dia a 1 dia e meio;
--   6) a view inteira continua com o booking_enabled de antes (a expressão antiga, perfil a perfil);
--   7) as cidades da vitrine, como o anônimo chama, e mais de 1.000 delas numa resposta só.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- confere a linha gravada de uma loja contra o esperado e contra a função
CREATE FUNCTION pg_temp.confere(_id uuid, _esperado boolean, _passo text) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  SELECT pr.pronta, pr.reavaliar_em INTO r FROM private.brizu_prontidao_loja pr WHERE pr.shop_id = _id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%: a loja ficou sem linha', _passo;
  END IF;
  IF public.dz23_shop_ready_for_booking(_id) IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION '%: a função devia dar %', _passo, _esperado;
  END IF;
  IF r.pronta IS DISTINCT FROM _esperado OR r.reavaliar_em <= now() THEN
    RAISE EXCEPTION '%: gravada % até % (esperada %, válida)', _passo, r.pronta, r.reavaliar_em, _esperado;
  END IF;
END;
$$;

-- ===== 1) estrutura e permissões =====
DO $$
DECLARE
  f text;
  p text;
  v record;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'private.brizu_prontidao_loja'::regclass) THEN
    RAISE EXCEPTION 'a tabela devia ter RLS ligada';
  END IF;
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(p, 'private.brizu_prontidao_loja', 'SELECT')
       OR has_table_privilege(p, 'private.brizu_prontidao_loja', 'INSERT')
       OR has_table_privilege(p, 'private.brizu_prontidao_loja', 'UPDATE')
       OR has_table_privilege(p, 'private.brizu_prontidao_loja', 'DELETE') THEN
      RAISE EXCEPTION 'a tabela da prontidão não devia ser lida nem gravada por %', p;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'private.brizu_prontidao_prazo(uuid)', 'private.brizu_prontidao_gravar(uuid)',
    'private.brizu_recalcular_prontidao(uuid[])', 'private.brizu_invalidar_prontidao()',
    'private.brizu_prontidao_apos_inserir_loja()', 'private.brizu_prontidao_apos_mudar_loja()',
    'private.brizu_prontidao_apos_inserir()', 'private.brizu_prontidao_apos_mudar()',
    'private.brizu_prontidao_apos_apagar()', 'private.brizu_prontidao_apos_mudar_direitos()'
  ] LOOP
    FOREACH p IN ARRAY ARRAY['public', 'anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(p, f, 'EXECUTE') THEN
        RAISE EXCEPTION '% executável por %', f, p;
      END IF;
    END LOOP;
  END LOOP;
  -- a rotina e o agendamento: só o servidor
  FOREACH f IN ARRAY ARRAY['public.brizu_reavaliar_prontidao(integer)', 'public.brizu_agendar_reavaliacao_prontidao()'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('public', f, 'EXECUTE') OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION '%: só o service_role executa', f;
    END IF;
  END LOOP;
  -- buscas: os GRANT de antes (texto: os três papéis; perto: só o servidor); nenhuma assinatura antiga
  f := 'public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date, text)';
  IF NOT (has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('authenticated', f, 'EXECUTE')
          AND has_function_privilege('service_role', f, 'EXECUTE')) OR has_function_privilege('public', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'search_barber_catalog: anon, authenticated e service_role executam; PUBLIC não';
  END IF;
  f := 'public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date, text)';
  IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR has_function_privilege('public', f, 'EXECUTE') OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'search_barber_catalog_nearby: só o service_role executa';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE proname IN ('search_barber_catalog', 'search_barber_catalog_nearby')
        AND pronamespace = 'public'::regnamespace) <> 2 THEN
    RAISE EXCEPTION 'sobrou uma assinatura antiga das buscas';
  END IF;
  -- cidades: os três papéis, como quem chama, search_path vazio
  f := 'public.brizu_cidades_do_catalogo()';
  IF NOT (has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('authenticated', f, 'EXECUTE')
          AND has_function_privilege('service_role', f, 'EXECUTE')) OR has_function_privilege('public', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_cidades_do_catalogo: anon, authenticated e service_role executam; PUBLIC não';
  END IF;
  SELECT p2.prosecdef, p2.provolatile, p2.proconfig INTO v FROM pg_proc p2 WHERE p2.oid = f::regprocedure;
  IF v.prosecdef OR v.provolatile <> 's' OR v.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'brizu_cidades_do_catalogo: SECURITY INVOKER, STABLE e search_path vazio (%)', v;
  END IF;
  -- os 26 gatilhos
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'zz\_prontidao\_%') <> 26 THEN
    RAISE EXCEPTION 'esperava 26 gatilhos da prontidão: %',
      (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'zz\_prontidao\_%');
  END IF;
END $$;

-- ===== 2) paridade =====
DO $$
DECLARE
  v_a uuid;
  v_b uuid;
BEGIN
  SELECT id INTO v_a FROM public.shops WHERE slug = 'ci-semente-loja-a';
  SELECT id INTO v_b FROM public.shops WHERE slug = 'ci-semente-loja-b';
  IF v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'pré-condição: as lojas da semente (ci-semente-loja-a e -b)';
  END IF;
  PERFORM set_config('brizu_teste.a', v_a::text, true);
  PERFORM set_config('brizu_teste.b', v_b::text, true);
  IF EXISTS (SELECT 1 FROM public.shops s
              WHERE NOT EXISTS (SELECT 1 FROM private.brizu_prontidao_loja pr WHERE pr.shop_id = s.id)) THEN
    RAISE EXCEPTION 'loja sem linha de prontidão';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja pr
              WHERE pr.reavaliar_em > now()
                AND pr.pronta IS DISTINCT FROM public.dz23_shop_ready_for_booking(pr.shop_id)) THEN
    RAISE EXCEPTION 'linha válida diferente da função';
  END IF;
  -- a semente monta a loja em cinco comandos (loja, profissional, serviço, quem faz, expediente): os
  -- gatilhos deixaram as duas prontas
  PERFORM pg_temp.confere(v_a, true, 'semente A');
  PERFORM pg_temp.confere(v_b, true, 'semente B');
END $$;

-- ===== 3) cada gatilho =====
-- serviços
UPDATE public.services SET active = false WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'serviço desativado');
UPDATE public.services SET active = true WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'serviço reativado');
UPDATE public.services SET public_visible = false WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'serviço oculto');
UPDATE public.services SET public_visible = true WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'serviço visível');

-- profissionais
UPDATE public.professionals SET active = false WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'profissional desativado');
UPDATE public.professionals SET active = true WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'profissional reativado');

-- quem faz o quê
CREATE TEMP TABLE prontidao_ps ON COMMIT DROP AS
  SELECT * FROM public.professional_services WHERE shop_id = current_setting('brizu_teste.a')::uuid;
DELETE FROM public.professional_services WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'sem quem faz o serviço');
INSERT INTO public.professional_services SELECT * FROM prontidao_ps;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'quem faz o serviço de volta');

-- expediente, inclusive a troca de loja (recalcula a de antes e a de depois)
UPDATE public.business_hours SET closed = true WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'expediente fechado');
UPDATE public.business_hours SET closed = false WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'expediente aberto');
CREATE TEMP TABLE prontidao_bh ON COMMIT DROP AS
  SELECT * FROM public.business_hours WHERE shop_id = current_setting('brizu_teste.a')::uuid;
DELETE FROM public.business_hours WHERE shop_id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'sem expediente');
UPDATE public.business_hours SET shop_id = current_setting('brizu_teste.a')::uuid
 WHERE shop_id = current_setting('brizu_teste.b')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'expediente trocado para A');
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, false, 'expediente saiu de B');
UPDATE public.business_hours SET shop_id = current_setting('brizu_teste.b')::uuid
 WHERE shop_id = current_setting('brizu_teste.a')::uuid;
INSERT INTO public.business_hours SELECT * FROM prontidao_bh;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'expediente de volta a A');
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, true, 'expediente de volta a B');

-- concessões: o cancelamento manual tira o acesso; desligado, volta; trocado de loja, muda as duas
INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by, active)
SELECT current_setting('brizu_teste.a')::uuid, 'free', 'manual', 'cancel', s.owner_id, true
  FROM public.shops s WHERE s.id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'cancelamento manual');
UPDATE public.subscription_overrides SET shop_id = current_setting('brizu_teste.b')::uuid
 WHERE shop_id = current_setting('brizu_teste.a')::uuid AND action = 'cancel';
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'cancelamento saiu de A');
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, false, 'cancelamento foi para B');
UPDATE public.subscription_overrides SET active = false
 WHERE shop_id = current_setting('brizu_teste.b')::uuid AND action = 'cancel';
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, true, 'cancelamento desligado');
UPDATE public.subscription_overrides SET active = true
 WHERE shop_id = current_setting('brizu_teste.b')::uuid AND action = 'cancel';
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, false, 'cancelamento religado');
DELETE FROM public.subscription_overrides
 WHERE shop_id = current_setting('brizu_teste.b')::uuid AND action = 'cancel';
SELECT pg_temp.confere(current_setting('brizu_teste.b')::uuid, true, 'cancelamento apagado');

-- a própria loja: cada coluna da regra
UPDATE public.shops SET bookings_enabled = false WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'agendamento desligado');
UPDATE public.shops SET bookings_enabled = true WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'agendamento ligado');
UPDATE public.shops SET marketplace_visible = false WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'loja oculta');
UPDATE public.shops SET marketplace_visible = true WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'loja visível');
UPDATE public.shops SET plan_status = 'past_due' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'plano atrasado');
UPDATE public.shops SET plan_status = 'active' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'plano ativo');
UPDATE public.shops SET address = NULL, city = NULL WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'sem endereço nem cidade');
UPDATE public.shops SET address = 'Rua da Semente, 100', city = 'Brasília' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'endereço de volta');
UPDATE public.shops SET slug = 'X_slug_invalido' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'slug inválido');
UPDATE public.shops SET slug = 'ci-semente-loja-a' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'slug de volta');
-- teste vencido sem plano pago: sem agendamento online
UPDATE public.shops SET trial_ends_at = now() - interval '1 day', plan = 'free'
 WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, false, 'teste vencido');
UPDATE public.shops SET trial_ends_at = now() + interval '10 days' WHERE id = current_setting('brizu_teste.a')::uuid;
SELECT pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'teste de volta');

-- loja nova ganha a linha na inserção; apagada, a linha vai junto
DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prontidao-gravada-teste@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, business_type, address, city, state, phone,
                            plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], ARRAY['barbearia'], v_dona, 'Prontidão Teste', 'prontidao-gravada-teste', 'barbearia', 'Rua 1', 'Brasília', 'DF',
          '61900000001', 'active', true, true)
  RETURNING id INTO v_loja;
  -- sem serviço, profissional nem expediente: não está pronta, e a linha diz isso
  PERFORM pg_temp.confere(v_loja, false, 'loja nova');
  DELETE FROM public.shops WHERE id = v_loja;
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a linha da loja apagada ficou';
  END IF;
END $$;

-- plan_entitlements: a conta logada não grava a tabela (20261124003371); se o privilégio voltasse, a RLS a deixaria sem
-- linha nenhuma, e o comando vazio dela não pode invalidar a prontidão de todas as lojas
DO $$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.plan_entitlements', 'INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.plan_entitlements', 'DELETE') THEN
    RAISE EXCEPTION 'a API voltou a gravar plan_entitlements';
  END IF;
END $$;
GRANT UPDATE, DELETE ON public.plan_entitlements TO authenticated;
SELECT set_config('request.jwt.claims',
                  jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
SET LOCAL ROLE authenticated;
UPDATE public.plan_entitlements SET included = included;
DELETE FROM public.plan_entitlements;
RESET ROLE;
REVOKE UPDATE, DELETE ON public.plan_entitlements FROM authenticated;
-- quem pode tocar as linhas mas regrava os mesmos valores também não invalida
UPDATE public.plan_entitlements SET included = included, updated_at = now();
INSERT INTO public.plan_entitlements SELECT * FROM public.plan_entitlements WHERE false;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE reavaliar_em <= now()) THEN
    RAISE EXCEPTION 'comando sem linha tocada ou sem mudança em plan_entitlements invalidou a prontidão';
  END IF;
END $$;
-- TRUNCATE não tem tabela de transição: roda sem erro e invalida todas
SAVEPOINT esvaziar;
DO $$
DECLARE
  v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['services', 'professionals', 'professional_services', 'business_hours',
                             'subscription_overrides', 'plan_entitlements'] LOOP
    -- cada tabela parte de uma linha válida. O CASCADE leva junto o que aponta para ela, então em services
    -- e professionals quem confere o gatilho próprio é tests/unit/prontidao-gravada.test.ts
    UPDATE private.brizu_prontidao_loja SET reavaliar_em = now() + interval '1 hour';
    EXECUTE format('TRUNCATE public.%I CASCADE', v_t);
    IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE reavaliar_em > '-infinity') THEN
      RAISE EXCEPTION 'TRUNCATE em % devia invalidar todas as linhas', v_t;
    END IF;
  END LOOP;
END $$;
ROLLBACK TO SAVEPOINT esvaziar;
-- upsert que só acrescenta linha dispara também o gatilho de INSERT: invalida
SAVEPOINT acrescentar;
INSERT INTO public.plan_entitlements (vertical, tier, feature, included) VALUES ('BARBER', 'free', 'prova-prontidao', false)
ON CONFLICT (vertical, tier, feature) DO UPDATE SET included = EXCLUDED.included;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE reavaliar_em > '-infinity') THEN
    RAISE EXCEPTION 'upsert que acrescenta linha em plan_entitlements devia invalidar todas as linhas';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT acrescentar;
-- plan_entitlements: invalida todas; a leitura continua exata; a rotina regrava
UPDATE public.plan_entitlements SET limit_value = coalesce(limit_value, 0) + 1
 WHERE feature = 'link_agendamento';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE reavaliar_em > '-infinity') THEN
    RAISE EXCEPTION 'mudança em plan_entitlements devia invalidar todas as linhas';
  END IF;
  -- invalidada, a leitura cai na função (exata)
  IF NOT EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = current_setting('brizu_teste.a')::uuid) THEN
    RAISE EXCEPTION 'com a linha invalidada, marketplace_shops devia seguir a função (A pronta)';
  END IF;
  IF public.brizu_reavaliar_prontidao() < 2 THEN
    RAISE EXCEPTION 'a rotina devia regravar ao menos as duas lojas da semente';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE reavaliar_em <= now()) THEN
    RAISE EXCEPTION 'sobrou linha vencida depois da rotina (havia menos de 500 lojas)';
  END IF;
  PERFORM pg_temp.confere(current_setting('brizu_teste.a')::uuid, true, 'depois da rotina');
END $$;

-- ===== 4) quem lê: a linha só antes do prazo =====
UPDATE public.shops SET claim_status = 'claimed' WHERE id = current_setting('brizu_teste.a')::uuid;
CREATE FUNCTION pg_temp.leitura(_id uuid) RETURNS text
  LANGUAGE sql AS $$
  SELECT coalesce((SELECT booking_enabled::text FROM dz23_public_projection.barber_catalog_profiles
                    WHERE shop_id = _id), 'fora') || '|' ||
         EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = _id)::text || '|' ||
         public.brizu_catalogo_atende_no_dia(_id, (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1, NULL)::text;
$$;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
BEGIN
  IF pg_temp.leitura(v_a) <> 'true|true|true' THEN
    RAISE EXCEPTION 'leitura com a linha certa: %', pg_temp.leitura(v_a);
  END IF;
  -- linha errada e VÁLIDA: as três leituras seguem a linha (prova de que leem a gravada)
  UPDATE private.brizu_prontidao_loja SET pronta = false, reavaliar_em = now() + interval '1 hour' WHERE shop_id = v_a;
  IF pg_temp.leitura(v_a) <> 'false|false|false' THEN
    RAISE EXCEPTION 'leitura com a linha válida (pronta = false): %', pg_temp.leitura(v_a);
  END IF;
  -- a mesma linha com o prazo vencido: a função (exata)
  UPDATE private.brizu_prontidao_loja SET reavaliar_em = now() WHERE shop_id = v_a;
  IF pg_temp.leitura(v_a) <> 'true|true|true' THEN
    RAISE EXCEPTION 'leitura com o prazo vencido: %', pg_temp.leitura(v_a);
  END IF;
  -- invalidada
  UPDATE private.brizu_prontidao_loja SET reavaliar_em = '-infinity' WHERE shop_id = v_a;
  IF pg_temp.leitura(v_a) <> 'true|true|true' THEN
    RAISE EXCEPTION 'leitura com a linha invalidada: %', pg_temp.leitura(v_a);
  END IF;
  -- sem linha
  DELETE FROM private.brizu_prontidao_loja WHERE shop_id = v_a;
  IF pg_temp.leitura(v_a) <> 'true|true|true' THEN
    RAISE EXCEPTION 'leitura sem linha: %', pg_temp.leitura(v_a);
  END IF;
  -- a rotina recria a linha que falta
  PERFORM public.brizu_reavaliar_prontidao();
  PERFORM pg_temp.confere(v_a, true, 'linha recriada pela rotina');
  -- o inverso: loja que não está pronta com linha válida dizendo pronta: as leituras seguem a linha
  UPDATE public.shops SET bookings_enabled = false WHERE id = v_a;
  UPDATE private.brizu_prontidao_loja SET pronta = true WHERE shop_id = v_a;
  -- bookings_enabled continua fora da linha (vem da loja): a vitrine não liga o agendamento
  IF split_part(pg_temp.leitura(v_a), '|', 1) <> 'false' THEN
    RAISE EXCEPTION 'agendamento desligado na loja tem de valer mesmo com a linha dizendo pronta: %', pg_temp.leitura(v_a);
  END IF;
  UPDATE public.shops SET bookings_enabled = true WHERE id = v_a;
  PERFORM pg_temp.confere(v_a, true, 'agendamento religado');
END $$;

-- ===== 5) o prazo =====
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_prazo timestamptz;
BEGIN
  UPDATE public.shops SET trial_ends_at = NULL, plan_expires_at = NULL WHERE id = v_a;
  SELECT reavaliar_em INTO v_prazo FROM private.brizu_prontidao_loja WHERE shop_id = v_a;
  IF v_prazo < now() + interval '1 day' OR v_prazo >= now() + interval '36 hours' THEN
    RAISE EXCEPTION 'sem instante na regra, o teto devia ficar entre 1 dia e 1 dia e meio: %', v_prazo;
  END IF;
  UPDATE public.shops SET trial_ends_at = now() + interval '5 hours' WHERE id = v_a;
  IF (SELECT reavaliar_em FROM private.brizu_prontidao_loja WHERE shop_id = v_a) <> now() + interval '5 hours' THEN
    RAISE EXCEPTION 'prazo devia ser o fim do teste';
  END IF;
  UPDATE public.shops SET plan_expires_at = now() + interval '2 hours' WHERE id = v_a;
  IF (SELECT reavaliar_em FROM private.brizu_prontidao_loja WHERE shop_id = v_a) <> now() + interval '2 hours' THEN
    RAISE EXCEPTION 'prazo devia ser o fim do plano pago';
  END IF;
  -- plano vencido há 2 dias e meio: o fim da carência (vencimento + 3 dias, daqui a 12 h) vem antes do
  -- fim do teste (20 h) e do teto (1 dia ou mais)
  UPDATE public.shops SET plan_expires_at = now() - interval '60 hours', trial_ends_at = now() + interval '20 hours'
   WHERE id = v_a;
  IF (SELECT reavaliar_em FROM private.brizu_prontidao_loja WHERE shop_id = v_a) <> now() + interval '12 hours' THEN
    RAISE EXCEPTION 'prazo devia ser o fim da carência de 3 dias';
  END IF;
  -- concessão ativa que vence antes; teto: 1 dia mais até 12 h, nunca depois de um instante da regra
  INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by, active, expires_at)
  SELECT v_a, 'pro', 'manual', 'grant', s.owner_id, true, now() + interval '1 hour'
    FROM public.shops s WHERE s.id = v_a;
  IF (SELECT reavaliar_em FROM private.brizu_prontidao_loja WHERE shop_id = v_a) <> now() + interval '1 hour' THEN
    RAISE EXCEPTION 'prazo devia ser o fim da concessão';
  END IF;
  -- concessão desligada não conta
  UPDATE public.subscription_overrides SET active = false WHERE shop_id = v_a AND action = 'grant';
  IF (SELECT reavaliar_em FROM private.brizu_prontidao_loja WHERE shop_id = v_a) <> now() + interval '12 hours' THEN
    RAISE EXCEPTION 'concessão desligada não devia contar no prazo';
  END IF;
  -- a linha segue a função em cada passo
  PERFORM pg_temp.confere(v_a, public.dz23_shop_ready_for_booking(v_a), 'prazo');
END $$;

-- ===== 6) a view inteira: o booking_enabled de antes, perfil a perfil =====
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM dz23_public_projection.barber_catalog_profiles v
      LEFT JOIN public.shops s ON s.id = v.shop_id
     WHERE v.booking_enabled IS DISTINCT FROM (
             CASE WHEN v.source_kind = 'SHOP'
                  THEN (s.bookings_enabled = true) AND public.dz23_shop_ready_for_booking(s.id)
                  ELSE (v.shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true)
                       AND (s.plan_status = 'active') AND public.dz23_shop_ready_for_booking(s.id)
             END)) THEN
    RAISE EXCEPTION 'booking_enabled da view diferente da expressão de antes';
  END IF;
  IF EXISTS (
    SELECT id FROM public.marketplace_shops
    EXCEPT
    SELECT id FROM public.shops
     WHERE marketplace_visible = true AND plan_status = 'active' AND public.dz23_shop_ready_for_booking(id)) OR EXISTS (
    SELECT id FROM public.shops
     WHERE marketplace_visible = true AND plan_status = 'active' AND public.dz23_shop_ready_for_booking(id)
    EXCEPT
    SELECT id FROM public.marketplace_shops) THEN
    RAISE EXCEPTION 'marketplace_shops diferente do filtro de antes';
  END IF;
END $$;

-- ===== 6b) o anônimo lê pela view, nunca a tabela; a barreira continua =====
DO $$
DECLARE
  v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['dz23_public_projection.barber_catalog_profiles',
                           'dz23_public_projection.barber_catalog_profiles_scoped',
                           'public.barber_catalog_profiles_scoped',
                           'dz23_public_projection.marketplace_shops', 'public.marketplace_shops'] LOOP
    IF NOT coalesce((SELECT 'security_barrier=true' = ANY (reloptions) FROM pg_class WHERE oid = v::regclass), false) THEN
      RAISE EXCEPTION '% perdeu a security_barrier', v;
    END IF;
  END LOOP;
END $$;
CREATE TEMP TABLE prontidao_como_dono ON COMMIT DROP AS
  SELECT (SELECT array_agg(profile_id::text || ':' || booking_enabled::text ORDER BY profile_id)
            FROM public.barber_catalog_profiles_scoped) AS catalogo,
         (SELECT array_agg(id ORDER BY id) FROM public.marketplace_shops) AS vitrine;
GRANT SELECT ON prontidao_como_dono TO anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF has_table_privilege('private.brizu_prontidao_loja', 'SELECT') THEN
    RAISE EXCEPTION 'o anônimo não devia ter SELECT na tabela da prontidão';
  END IF;
  BEGIN
    PERFORM count(*) FROM private.brizu_prontidao_loja;
    RAISE EXCEPTION 'o anônimo leu a tabela da prontidão direto';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  IF (SELECT array_agg(profile_id::text || ':' || booking_enabled::text ORDER BY profile_id)
        FROM public.barber_catalog_profiles_scoped) IS DISTINCT FROM (SELECT catalogo FROM prontidao_como_dono) THEN
    RAISE EXCEPTION 'o anônimo recebeu pela view do catálogo outro conjunto (ou outro booking_enabled)';
  END IF;
  IF (SELECT array_agg(id ORDER BY id) FROM public.marketplace_shops) IS DISTINCT FROM (SELECT vitrine FROM prontidao_como_dono) THEN
    RAISE EXCEPTION 'o anônimo recebeu por marketplace_shops outro conjunto';
  END IF;
END $$;
RESET ROLE;

-- ===== 7) as cidades da vitrine, como o anônimo chama =====
UPDATE public.shops SET claim_status = 'claimed', city = 'Cidade Prontidão', state = 'df'
 WHERE id IN (current_setting('brizu_teste.a')::uuid, current_setting('brizu_teste.b')::uuid);
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_n integer;
BEGIN
  SELECT c.perfis INTO v_n FROM jsonb_to_recordset(public.brizu_cidades_do_catalogo()) AS c(uf text, cidade text, perfis integer)
   WHERE c.uf = 'DF' AND c.cidade = 'Cidade Prontidão';
  IF v_n IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'cidades: DF / Cidade Prontidão devia ter 2 perfis (UF em maiúsculas): %', v_n;
  END IF;
  IF v_n IS DISTINCT FROM (SELECT count(*)::integer FROM public.barber_catalog_profiles_scoped
                            WHERE published AND upper(state) = 'DF' AND city = 'Cidade Prontidão') THEN
    RAISE EXCEPTION 'cidades: a contagem devia ser a da view';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(public.brizu_cidades_do_catalogo()) AS c(uf text, cidade text, perfis integer)
              WHERE c.uf IS DISTINCT FROM upper(c.uf) OR btrim(coalesce(c.cidade, '')) = '' OR c.perfis < 1) THEN
    RAISE EXCEPTION 'cidades: UF em maiúsculas, cidade preenchida e ao menos 1 perfil';
  END IF;
END $$;
RESET ROLE;

-- a API corta qualquer resposta em 1.000 LINHAS, sem avisar (PGRST_DB_MAX_ROWS): o que a vitrine lê de
-- uma vez tem de ser um valor só. Aqui, com 1.001 cidades a mais, vêm todas numa linha
DO $$
DECLARE
  v_import uuid;
BEGIN
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  SELECT owner_id, 'teste-muitas.csv', 'BARBER', 'manual' FROM public.shops
   WHERE slug = 'ci-semente-loja-a' RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (
    import_id, source, source_url, slug, status, readiness, identity_classification,
    record_hash, name, normalized_name, city, state, services, professionals, media,
    catalog_classification, provenance_status, catalog_visible, vertical
  )
  SELECT v_import, 'teste', 'https://teste.invalid/muitas/' || i, 'teste-muitas-' || i, 'PUBLISHED', 'READY',
         'UNIQUE', encode(sha256(convert_to('teste-muitas-' || i, 'UTF8')), 'hex'),
         'Muitas ' || i, 'muitas ' || i, 'Cidade de prova ' || i, 'DF', '[]', '[]', '[]',
         'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER'
    FROM generate_series(1, 1001) AS i;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_linhas integer;
  v_cidades integer;
  v_em_linhas text;
BEGIN
  SELECT count(*), sum((SELECT count(*) FROM jsonb_array_elements(r.v) AS c(x)
                         WHERE c.x ->> 'cidade' LIKE 'Cidade de prova %'))
    INTO v_linhas, v_cidades
    FROM (SELECT public.brizu_cidades_do_catalogo() AS v) AS r;
  IF v_linhas <> 1 OR v_cidades IS DISTINCT FROM 1001 THEN
    RAISE EXCEPTION 'cidades: 1.001 cidades deviam vir numa linha só (linhas %, cidades %)', v_linhas, v_cidades;
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_em_linhas
    FROM pg_proc AS p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('brizu_cidades_do_catalogo', 'search_barber_catalog', 'search_barber_catalog_nearby',
                       'brizu_sitemap_do_marketplace')
     AND (p.proretset OR p.prorettype <> 'jsonb'::regtype);
  IF v_em_linhas IS NOT NULL THEN
    RAISE EXCEPTION 'a API cortaria em 1.000 linhas, sem avisar: % devia devolver um jsonb só', v_em_linhas;
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
