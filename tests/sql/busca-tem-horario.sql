-- R57 F1 (20261124003100): a busca da vitrine com o dia (_data) e a busca perto com a caixa.
-- Usa as duas lojas prontas da semente (ci-semente-loja-a e -b: abertas os 7 dias, 08:00-20:00, com
-- "Corte da semente" ligado à dona) e muda o que precisa DENTRO desta transação, que é desfeita.
--   1) com o dia: só a loja aberta naquele dia da semana, sem fechamento do dia inteiro e com um
--      serviço (o pedido) feito por alguém ativo; sem o dia, nada muda;
--   2) dia fora da janela (ontem, hoje+31): nenhuma loja;
--   3) a função do dia devolve SÓ um booleano e o anônimo pode chamá-la (a busca roda como anon);
--      loja oculta ou sem agendamento responde falso;
--   4) a busca perto: a caixa não muda o resultado do haversine (dentro do raio fica, fora sai,
--      inclusive do outro lado de ±180°);
--   5) permissões: a busca para todos, a perto só para service_role.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

DO $$
DECLARE
  v_a uuid;
  v_b uuid;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  SELECT id INTO v_a FROM public.shops WHERE slug = 'ci-semente-loja-a';
  SELECT id INTO v_b FROM public.shops WHERE slug = 'ci-semente-loja-b';
  IF v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'pré-condição: as duas lojas da semente (ci-semente-loja-a e -b)';
  END IF;
  -- as duas no catálogo, reivindicadas, com agendamento e coordenadas próprias (Brasília)
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true,
         latitude = -15.7939, longitude = -47.8828
   WHERE id = v_a;
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true,
         latitude = -15.8000, longitude = -47.8900
   WHERE id = v_b;
  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped
       WHERE shop_id IN (v_a, v_b) AND booking_enabled) <> 2 THEN
    RAISE EXCEPTION 'pré-condição: as duas lojas da semente no catálogo com agendamento';
  END IF;
  PERFORM set_config('brizu_teste.a', v_a::text, true);
  PERFORM set_config('brizu_teste.b', v_b::text, true);
  PERFORM set_config('brizu_teste.dia', (v_hoje + 2)::text, true);
END $$;

-- a loja B fecha no dia da semana de hoje+2 (só esse dia)
DELETE FROM public.business_hours
 WHERE shop_id = current_setting('brizu_teste.b')::uuid
   AND weekday = extract(dow FROM current_setting('brizu_teste.dia')::date)::int;

-- ===== como visitante (anon), como a vitrine chama =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_b uuid := current_setting('brizu_teste.b')::uuid;
  v_dia date := current_setting('brizu_teste.dia')::date;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_ids uuid[];
  ids_de constant text := $q$SELECT coalesce(array_agg((i->>'shop_id')::uuid), '{}')
                             FROM jsonb_array_elements($1->'items') i
                            WHERE (i->>'shop_id')::uuid = ANY ($2)$q$;
BEGIN
  -- sem o dia: as duas, como antes
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_b];
  IF NOT (v_ids @> ARRAY[v_a, v_b]) THEN
    RAISE EXCEPTION 'sem o dia, a busca deveria trazer as duas lojas: %', v_ids;
  END IF;
  -- com o dia: só a A (a B não abre nesse dia da semana)
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 48, v_dia), ARRAY[v_a, v_b];
  IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN
    RAISE EXCEPTION 'com o dia, só a loja aberta naquele dia: %', v_ids;
  END IF;
  -- com o dia e o serviço: o nome casa (sem diferenciar maiúsculas) e o que ninguém faz não traz nada
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, 'corte DA semente', NULL, 0, 48, v_dia), ARRAY[v_a, v_b];
  IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN
    RAISE EXCEPTION 'o serviço pedido, feito na loja aberta, deveria trazê-la: %', v_ids;
  END IF;
  -- fora da janela: ontem e hoje+31 não trazem nenhuma; hoje+30 ainda traz
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 48, v_hoje - 1), ARRAY[v_a, v_b];
  IF v_ids <> '{}' THEN RAISE EXCEPTION 'dia passado trouxe loja: %', v_ids; END IF;
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 48, v_hoje + 31), ARRAY[v_a, v_b];
  IF v_ids <> '{}' THEN RAISE EXCEPTION 'dia além de 30 dias trouxe loja: %', v_ids; END IF;
  IF NOT public.brizu_catalogo_atende_no_dia(v_a, v_hoje + 30, NULL) THEN
    RAISE EXCEPTION 'hoje+30 ainda está na janela';
  END IF;
  -- a função do dia: o anônimo chama e recebe só verdadeiro ou falso; loja inexistente é falso
  IF public.brizu_catalogo_atende_no_dia(v_b, v_dia, NULL) OR NOT public.brizu_catalogo_atende_no_dia(v_a, v_dia, NULL)
     OR public.brizu_catalogo_atende_no_dia(gen_random_uuid(), v_dia, NULL)
     OR public.brizu_catalogo_atende_no_dia(v_a, NULL, NULL) THEN
    RAISE EXCEPTION 'brizu_catalogo_atende_no_dia respondeu errado para o anônimo';
  END IF;
  -- a UF em minúscula acha o mesmo que em maiúscula: o pré-filtro que desce pela
  -- barreira da view lista as grafias e não pode perder loja nenhuma
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog(NULL, 'df', NULL, NULL, NULL, NULL, 0, 48, v_dia), ARRAY[v_a, v_b];
  IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN
    RAISE EXCEPTION 'UF minúscula deveria achar o mesmo que maiúscula: %', v_ids;
  END IF;
  -- e o anônimo continua sem ler as tabelas por trás (nem a loja, nem o expediente)
  BEGIN
    PERFORM 1 FROM public.business_hours LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'o anônimo leu business_hours'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM public.shops WHERE id = v_a AND latitude IS NOT NULL;
    IF FOUND THEN RAISE EXCEPTION 'o anônimo leu shops por fora da vitrine'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

-- serviço que existe mas ninguém faz: a loja sai; o fechamento do dia inteiro também a tira
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_dia date := current_setting('brizu_teste.dia')::date;
  v_serv uuid;
BEGIN
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_a, 'Escova sem ninguem', 40, 30, true, true) RETURNING id INTO v_serv;
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia, 'Escova sem ninguem') THEN
    RAISE EXCEPTION 'serviço sem profissional ligado não pode contar como atendido';
  END IF;
  IF NOT public.brizu_catalogo_atende_no_dia(v_a, v_dia, NULL) THEN
    RAISE EXCEPTION 'sem serviço pedido, o Corte (com vínculo) mantém a loja';
  END IF;
  -- '%' e '_' digitados são texto: não casam com qualquer serviço
  IF NOT public.brizu_catalogo_atende_no_dia(v_a, v_dia, 'cort')
     OR public.brizu_catalogo_atende_no_dia(v_a, v_dia, '50%')
     OR public.brizu_catalogo_atende_no_dia(v_a, v_dia, '%')
     OR public.brizu_catalogo_atende_no_dia(v_a, v_dia, 'Cort_') THEN
    RAISE EXCEPTION 'o filtro de serviço tratou %% ou _ como curinga';
  END IF;
  -- profissional inativo: o vínculo não vale
  UPDATE public.professionals SET active = false WHERE shop_id = v_a;
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia, NULL) THEN
    RAISE EXCEPTION 'vínculo só com profissional inativo não pode contar';
  END IF;
  UPDATE public.professionals SET active = true WHERE shop_id = v_a;
  -- a loja inteira fechada o dia local todo (feriado)
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
  VALUES (v_a, NULL, v_dia::timestamp AT TIME ZONE 'America/Sao_Paulo',
          (v_dia + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo', 'teste: fechado o dia todo');
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia, NULL) THEN
    RAISE EXCEPTION 'loja fechada o dia inteiro não pode atender';
  END IF;
  IF NOT public.brizu_catalogo_atende_no_dia(v_a, v_dia + 7, NULL) THEN
    RAISE EXCEPTION 'o fechamento de um dia não pode tirar a semana seguinte';
  END IF;
  -- loja fora da vitrine ou sem agendamento: falso (a função não vira oráculo do expediente dela)
  UPDATE public.shops SET marketplace_visible = false WHERE id = v_a;
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia + 7, NULL) THEN
    RAISE EXCEPTION 'loja oculta não pode responder pela função do dia';
  END IF;
  UPDATE public.shops SET marketplace_visible = true, bookings_enabled = false WHERE id = v_a;
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia + 7, NULL) THEN
    RAISE EXCEPTION 'loja sem agendamento não pode responder pela função do dia';
  END IF;
  UPDATE public.shops SET bookings_enabled = true WHERE id = v_a;
  -- plano inativo e loja não reivindicada (o ramo do pré-cadastro pede plano ativo): falso
  UPDATE public.shops SET plan_status = 'canceled', claim_status = 'invited' WHERE id = v_a;
  IF public.brizu_catalogo_atende_no_dia(v_a, v_dia + 7, NULL) THEN
    RAISE EXCEPTION 'loja sem plano ativo e não reivindicada não pode responder pela função do dia';
  END IF;
  UPDATE public.shops SET plan_status = 'active', claim_status = 'claimed' WHERE id = v_a;
END $$;

-- horário especial: abre na busca o dia fechado na semana (a loja B em hoje+2); dia fechado continua vencendo
DO $$
DECLARE
  v_b uuid := current_setting('brizu_teste.b')::uuid;
  v_dia date := current_setting('brizu_teste.dia')::date;
BEGIN
  INSERT INTO public.brizu_horarios_especiais (shop_id, dia, abre, fecha) VALUES (v_b, v_dia, '10:00', '14:00');
  IF NOT public.brizu_catalogo_atende_no_dia(v_b, v_dia, NULL) THEN
    RAISE EXCEPTION 'o horário especial deveria abrir o dia na busca';
  END IF;
  IF public.brizu_catalogo_atende_no_dia(v_b, v_dia + 7, NULL) THEN
    RAISE EXCEPTION 'o especial de uma data não vale na semana seguinte';
  END IF;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
  VALUES (v_b, NULL, v_dia::timestamp AT TIME ZONE 'America/Sao_Paulo',
          (v_dia + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo', 'teste: fechado apesar do especial');
  IF public.brizu_catalogo_atende_no_dia(v_b, v_dia, NULL) THEN
    RAISE EXCEPTION 'dia fechado vence o horário especial';
  END IF;
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = v_b AND reason = 'teste: fechado apesar do especial';
END $$;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_b uuid := current_setting('brizu_teste.b')::uuid;
  v_dia date := current_setting('brizu_teste.dia')::date;
  v_r jsonb;
BEGIN
  v_r := public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 48, v_dia);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid = v_b) THEN
    RAISE EXCEPTION 'a busca por data deveria trazer o estabelecimento aberto pelo horário especial';
  END IF;
END $$;
RESET ROLE;

-- ===== a busca perto (só service_role): a caixa não muda o resultado do haversine =====
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_b uuid := current_setting('brizu_teste.b')::uuid;
  v_r jsonb;
  v_ids uuid[];
BEGIN
  -- centro na A; a B fica a ~1,05 km: raio 1 km a deixa fora, raio 2 km a traz
  v_r := public.search_barber_catalog_nearby(NULL, NULL, NULL, NULL, NULL, NULL, 0, 48, -15.7939, -47.8828, 1);
  SELECT coalesce(array_agg((i->>'shop_id')::uuid), '{}') INTO v_ids
    FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid IN (v_a, v_b);
  IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN
    RAISE EXCEPTION 'raio 1 km: só a A, veio %', v_ids;
  END IF;
  v_r := public.search_barber_catalog_nearby(NULL, NULL, NULL, NULL, NULL, NULL, 0, 48, -15.7939, -47.8828, 2);
  SELECT coalesce(array_agg((i->>'shop_id')::uuid ORDER BY (i->>'distance_km')::float8), '{}') INTO v_ids
    FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid IN (v_a, v_b);
  IF v_ids IS DISTINCT FROM ARRAY[v_a, v_b] THEN
    RAISE EXCEPTION 'raio 2 km: A e depois B, veio %', v_ids;
  END IF;
  -- borda da caixa em longitude: um ponto a ~0,95 km a LESTE (mesma latitude) fica dentro do raio 1 km
  UPDATE public.shops SET latitude = -15.7939, longitude = -47.8828 + 0.95 / (111.195 * cos(radians(15.7939)))
   WHERE id = v_b;
  v_r := public.search_barber_catalog_nearby(NULL, NULL, NULL, NULL, NULL, NULL, 0, 48, -15.7939, -47.8828, 1);
  SELECT coalesce(array_agg((i->>'shop_id')::uuid), '{}') INTO v_ids
    FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid = v_b;
  IF v_ids IS DISTINCT FROM ARRAY[v_b] THEN
    RAISE EXCEPTION 'a caixa cortou um ponto dentro do raio (borda leste)';
  END IF;
  -- antimeridiano: centro em 179,95° e loja em -179,95° (~11 km pelo haversine) fica no raio de 20 km
  UPDATE public.shops SET latitude = 0, longitude = -179.95 WHERE id = v_b;
  v_r := public.search_barber_catalog_nearby(NULL, NULL, NULL, NULL, NULL, NULL, 0, 48, 0, 179.95, 20);
  SELECT coalesce(array_agg((i->>'shop_id')::uuid), '{}') INTO v_ids
    FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid = v_b;
  IF v_ids IS DISTINCT FROM ARRAY[v_b] THEN
    RAISE EXCEPTION 'a caixa cortou um ponto dentro do raio do outro lado de ±180°';
  END IF;
  -- perto do polo: centro em 89,5°/0° e loja em 89,5°/90° (~79 km pelo haversine) fica no raio de 100 km
  UPDATE public.shops SET latitude = 89.5, longitude = 90 WHERE id = v_b;
  v_r := public.search_barber_catalog_nearby(NULL, NULL, NULL, NULL, NULL, NULL, 0, 48, 89.5, 0, 100);
  SELECT coalesce(array_agg((i->>'shop_id')::uuid), '{}') INTO v_ids
    FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid = v_b;
  IF v_ids IS DISTINCT FROM ARRAY[v_b] THEN
    RAISE EXCEPTION 'a caixa cortou um ponto dentro do raio perto do polo';
  END IF;
END $$;
RESET ROLE;

-- ===== permissões =====
DO $$
BEGIN
  IF NOT has_function_privilege('anon', 'public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer,date,text)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.brizu_catalogo_atende_no_dia(uuid,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'o anônimo deveria poder buscar e conferir o dia';
  END IF;
  IF has_function_privilege('anon', 'public.search_barber_catalog_nearby(text,text,text,text,text,boolean,integer,integer,double precision,double precision,integer,date,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.search_barber_catalog_nearby(text,text,text,text,text,boolean,integer,integer,double precision,double precision,integer,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a busca perto é só de service_role';
  END IF;
  -- as assinaturas antigas saíram (nada de sobrecarga ambígua)
  IF to_regprocedure('public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)') IS NOT NULL
     OR to_regprocedure('public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer,date)') IS NOT NULL
     OR to_regprocedure('public.search_barber_catalog_nearby(text,text,text,text,text,boolean,integer,integer,double precision,double precision,integer,date)') IS NOT NULL
     OR to_regprocedure('public.search_barber_catalog_nearby(text,text,text,text,text,boolean,integer,integer,double precision,double precision,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'a assinatura antiga da busca continua existindo';
  END IF;
END $$;

ROLLBACK;
