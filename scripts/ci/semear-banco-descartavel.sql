-- Semente mínima do banco DESCARTÁVEL do CI (job banco-descartavel).
--
-- O banco do CI é recriado só com as migrações e não tem nenhuma loja nem
-- usuário. Várias verificações de supabase/verificacoes/ e tests/sql/ partem de
-- "a primeira loja pronta" ou "o profissional da dona" do banco, como no banco
-- do PC. Esta semente cria o mínimo que elas pressupõem:
--   - duas lojas prontas para agendar, cada uma com dona própria (a dona é
--     também profissional ativa), serviço ativo e público ligado ao
--     profissional, horário nos 7 dias, endereço, telefone fictício e plano
--     ativo (o onboarding do assistente exige o contato completo);
--   - as lojas são do tipo 'barbearia' (exigido pelo teste do assistente);
--   - dois usuários comuns sem vínculo com as lojas.
-- Todos os e-mails são @teste.invalid e os slugs começam com "ci-semente-".
--
-- Só roda em banco marcado como local (private.ambiente_local), nunca em
-- produção. Uso no CI, depois das migrações e da marca de banco local:
--   docker exec -i brizu-supabase-db psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 -q < scripts/ci/semear-banco-descartavel.sql
\set ON_ERROR_STOP 1

DO $semente$
DECLARE
  v_dona_a uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_dona_b uuid := 'c1000000-0000-4000-8000-0000000000b1';
  v_comum_1 uuid := 'c1000000-0000-4000-8000-0000000000c1';
  v_comum_2 uuid := 'c1000000-0000-4000-8000-0000000000c2';
  v_loja uuid;
  v_prof uuid;
  v_serv uuid;
  v_par record;
BEGIN
  -- as duas marcas que só o banco local tem (as mesmas que o executor de
  -- testes scripts/test-db-local.mjs e a loja de demonstração exigem)
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local (private.ambiente_local e app.ambiente=local)';
  END IF;
  -- idempotente só se a semente estiver COMPLETA; estado parcial é recusado
  IF EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'ci-semente-%')
     OR EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'ci-semente-%@teste.invalid') THEN
    IF (SELECT count(*) FROM public.shops
         WHERE slug IN ('ci-semente-loja-a', 'ci-semente-loja-b')
           AND owner_id IN (v_dona_a, v_dona_b)
           AND nullif(btrim(coalesce(phone, '')), '') IS NOT NULL) = 2
       AND (SELECT count(*) FROM auth.users
             WHERE id IN (v_dona_a, v_dona_b, v_comum_1, v_comum_2)) = 4 THEN
      RAISE NOTICE 'semente já aplicada e completa; nada a fazer';
      RETURN;
    END IF;
    RAISE EXCEPTION 'recusado: semente parcial ou estranha no banco (ci-semente-*); recrie o banco';
  END IF;

  INSERT INTO auth.users (id, email, email_confirmed_at)
  VALUES (v_dona_a, 'ci-semente-dona-a@teste.invalid', now()),
         (v_dona_b, 'ci-semente-dona-b@teste.invalid', now()),
         (v_comum_1, 'ci-semente-comum-1@teste.invalid', now()),
         (v_comum_2, 'ci-semente-comum-2@teste.invalid', now());

  FOR v_par IN
    SELECT * FROM (VALUES
      (v_dona_a, 'CI Semente Barbearia A', 'ci-semente-loja-a', 'barbearia', interval '2 minutes'),
      -- mesmo tipo: a restrição shops_motor_brizu amarra o tipo aos ramos
      (v_dona_b, 'CI Semente Barbearia B', 'ci-semente-loja-b', 'barbearia', interval '1 minute')
    ) AS t(dona, nome, slug, tipo, antes)
  LOOP
    -- created_at distintos: "a primeira loja" (ORDER BY created_at) é sempre a A
    INSERT INTO public.shops
      (ramos, owner_id, name, slug, business_type, address, city, state, phone,
       plan_status, marketplace_visible, bookings_enabled, created_at)
    VALUES (ARRAY['barbearia'], v_par.dona, v_par.nome, v_par.slug, v_par.tipo,
            'Rua da Semente, 100', 'Brasília', 'DF', '61900000000', 'active', true, true,
            now() - v_par.antes)
    RETURNING id INTO v_loja;

    INSERT INTO public.professionals (shop_id, name, user_id, active)
    VALUES (v_loja, v_par.nome || ' (dona)', v_par.dona, true)
    RETURNING id INTO v_prof;

    INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
    VALUES (v_loja, 'Corte da semente', 50, 30, true, true)
    RETURNING id INTO v_serv;

    INSERT INTO public.professional_services (shop_id, professional_id, service_id)
    VALUES (v_loja, v_prof, v_serv);

    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja, d, '08:00', '20:00', false FROM generate_series(0, 6) d;

    IF NOT coalesce((SELECT ready FROM public.shop_ready_for_bookings(v_loja) LIMIT 1), false) THEN
      RAISE EXCEPTION 'semente: % não ficou pronta para agendar: %', v_par.slug,
        (SELECT missing FROM public.shop_ready_for_bookings(v_loja) LIMIT 1);
    END IF;
  END LOOP;

  RAISE NOTICE 'semente do CI aplicada: 2 lojas prontas, 4 usuários de teste';
END $semente$;
