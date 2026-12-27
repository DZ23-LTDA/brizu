-- Fixture das capturas da homologação (item 15: 15a, Agenda e Início; 15b,
-- Clientes, Configurações, Sofia, página pública e /agendar), em 390 e 1280 nos
-- dois temas. O repositório é público e as capturas saem como
-- artefato do CI: TUDO aqui é sintético e claramente fictício (nomes "Exemplo",
-- e-mails @exemplo.test, telefones 61 9 0000-01NN), sem segredo, chave nem URL real
-- (o único endereço é https://e2e.exemplo.test/…, domínio reservado).
--
-- Cria, com IDs FIXOS (e5c00000-…), sem tocar na semente do CI:
--   - a dona (e2e-homolog-dona@exemplo.test) e a recepção
--     (e2e-homolog-recepcao@exemplo.test), com a mesma senha sorteada no banco;
--   - a loja, com expediente 08:00–20:00 e o dia da semana de daqui a 3 dias
--     FECHADO (a Semana mostra o dia fechado);
--   - dois profissionais, dois serviços e oito clientes fictícios;
--   - atendimentos: nos últimos 29 dias, concluídos (o faturamento do Início) e
--     algumas faltas; hoje, um de cada situação (concluído, chegou, confirmado,
--     pendente, falta e cancelado); amanhã e depois, confirmados.
-- Tudo sai no fim por scripts/e2e/remover-homologacao-capturas.sql.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é ela, lida pelo executor
-- (scripts/e2e/homologacao-capturas-banco-local.sh), que não a imprime. O nome da
-- loja é limpo ("Barbearia Exemplo"): é o que a homologação vê. O token da execução
-- entra no slug (e2e-homologacao-capturas-<token>, a página pública que o spec abre)
-- e no source_url (https://e2e.exemplo.test/capturas/<token>, que só aparece em
-- /platform/imports, fora das capturas e com índice único): é a marca de dono que a
-- remoção confere. Só roda em banco marcado como local, e recusa se qualquer um dos
-- IDs, ou uma loja de capturas de qualquer execução, já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e5c00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e5c00000-0000-4000-8000-0000000000d2';
  v_loja uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_prof_a uuid := 'e5c00000-0000-4000-8000-0000000000b1';
  v_prof_b uuid := 'e5c00000-0000-4000-8000-0000000000b2';
  v_corte uuid := 'e5c00000-0000-4000-8000-0000000000c1';
  v_barba uuid := 'e5c00000-0000-4000-8000-0000000000c2';
  v_nomes text[] := ARRAY['Ana Exemplo', 'Bruno Exemplo', 'Carla Exemplo', 'Diego Exemplo',
                          'Elisa Exemplo', 'Fábio Exemplo', 'Gabi Exemplo', 'Hugo Exemplo'];
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  -- o dia fechado cai na semana exibida (domingo a sábado da semana de hoje), longe
  -- de hoje, de amanhã e de depois de amanhã (que têm atendimentos)
  v_fechado int := CASE WHEN extract(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')::date)::int <= 3
                        THEN extract(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')::date)::int + 3
                        ELSE extract(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')::date)::int - 2 END;
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  i int;
  v_dia date;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF length(v_senha) < 16 THEN
    RAISE EXCEPTION 'recusado: senha do e2e curta demais (mínimo 16)';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_dona, v_recepcao)
                 OR email IN ('e2e-homolog-dona@exemplo.test', 'e2e-homolog-recepcao@exemplo.test'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug LIKE 'e2e-homologacao-capturas%'
                    OR source_url LIKE 'https://e2e.exemplo.test/capturas/%') THEN
    RAISE EXCEPTION 'recusado: dados das capturas da homologação já existem; rode scripts/e2e/remover-homologacao-capturas.sql';
  END IF;

  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-homolog-dona@exemplo.test', v_senha, true);
  PERFORM pg_temp.e2e_login_por_senha(v_recepcao, 'e2e-homolog-recepcao@exemplo.test', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, source_url, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'Barbearia Exemplo', 'e2e-homologacao-capturas-' || v_token,
          'https://e2e.exemplo.test/capturas/' || v_token, 'barbearia',
          'Rua Exemplo, 100', 'Brasília', 'DF', '61900000100', 'active', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof_a, v_loja, 'Rafael Exemplo', true), (v_prof_b, v_loja, 'Bruna Exemplo', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_corte, v_loja, 'Corte Exemplo', 50, 30, true, true),
         (v_barba, v_loja, 'Barba Exemplo', 35, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof_a, v_corte), (v_loja, v_prof_a, v_barba),
         (v_loja, v_prof_b, v_corte), (v_loja, v_prof_b, v_barba);
  FOR i IN 1 .. 8 LOOP
    INSERT INTO public.clients (id, shop_id, name, phone)
    VALUES (('e5c00000-0000-4000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, v_loja,
            v_nomes[i], '619000001' || lpad(i::text, 2, '0'));
  END LOOP;

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', d = v_fechado FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  -- os últimos 29 dias: concluídos (o faturamento por dia) e algumas faltas
  FOR i IN 1 .. 29 LOOP
    v_dia := v_hoje - i;
    IF i % 3 <> 0 THEN
      INSERT INTO public.appointments
        (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
      VALUES (v_loja, v_prof_a, v_corte,
              ('e5c00000-0000-4000-8000-0000000001' || lpad((1 + i % 8)::text, 2, '0'))::uuid,
              (v_dia + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
              (v_dia + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'completed', 50);
    END IF;
    IF i % 2 = 0 THEN
      INSERT INTO public.appointments
        (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
      VALUES (v_loja, v_prof_b, v_barba,
              ('e5c00000-0000-4000-8000-0000000001' || lpad((1 + (i + 3) % 8)::text, 2, '0'))::uuid,
              (v_dia + time '15:00') AT TIME ZONE 'America/Sao_Paulo',
              (v_dia + time '15:30') AT TIME ZONE 'America/Sao_Paulo', 'completed', 35);
    END IF;
    IF i % 7 = 0 THEN
      INSERT INTO public.appointments
        (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
      VALUES (v_loja, v_prof_a, v_barba,
              ('e5c00000-0000-4000-8000-0000000001' || lpad((1 + (i + 5) % 8)::text, 2, '0'))::uuid,
              (v_dia + time '11:00') AT TIME ZONE 'America/Sao_Paulo',
              (v_dia + time '11:30') AT TIME ZONE 'America/Sao_Paulo', 'no_show', 35);
    END IF;
  END LOOP;

  -- hoje: um de cada situação (o Dia, a Semana e "Por situação")
  INSERT INTO public.appointments
    (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, checked_in_at)
  VALUES
    (v_loja, v_prof_a, v_corte, 'e5c00000-0000-4000-8000-000000000101',
     (v_hoje + time '09:00') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '09:30') AT TIME ZONE 'America/Sao_Paulo', 'completed', 50, NULL),
    (v_loja, v_prof_a, v_corte, 'e5c00000-0000-4000-8000-000000000102',
     (v_hoje + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50, now()),
    (v_loja, v_prof_b, v_barba, 'e5c00000-0000-4000-8000-000000000103',
     (v_hoje + time '11:00') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '11:30') AT TIME ZONE 'America/Sao_Paulo', 'no_show', 35, NULL),
    (v_loja, v_prof_b, v_corte, 'e5c00000-0000-4000-8000-000000000104',
     (v_hoje + time '13:00') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '13:30') AT TIME ZONE 'America/Sao_Paulo', 'canceled', 50, NULL),
    (v_loja, v_prof_a, v_barba, 'e5c00000-0000-4000-8000-000000000105',
     (v_hoje + time '15:00') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '15:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 35, NULL),
    (v_loja, v_prof_b, v_corte, 'e5c00000-0000-4000-8000-000000000106',
     (v_hoje + time '16:30') AT TIME ZONE 'America/Sao_Paulo',
     (v_hoje + time '17:00') AT TIME ZONE 'America/Sao_Paulo', 'pending', 50, NULL);

  -- amanhã e depois: confirmados (a Semana com células ocupadas)
  FOR i IN 1 .. 2 LOOP
    v_dia := v_hoje + i;
    INSERT INTO public.appointments
      (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES
      (v_loja, v_prof_a, v_corte, 'e5c00000-0000-4000-8000-000000000107',
       (v_dia + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
       (v_dia + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50),
      (v_loja, v_prof_b, v_barba, 'e5c00000-0000-4000-8000-000000000108',
       (v_dia + time '14:00') AT TIME ZONE 'America/Sao_Paulo',
       (v_dia + time '14:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 35);
  END LOOP;

  RAISE NOTICE 'fixture das capturas da homologação pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
