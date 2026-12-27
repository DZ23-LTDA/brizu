-- Fixture do e2e do feriado municipal fechado (fatia 4 do
-- G0-feriados-estaduais-e-municipais): a dona fecha, em Funcionamento, um feriado
-- da cidade da loja, e o cliente não consegue agendar naquele dia.
--
-- Cria, com IDs FIXOS (e5f00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona, com login pela senha sorteada;
--   - a loja L em Campinas/SP (código IBGE 3509502), na vitrine e recebendo agendamentos,
--     aberta das 08:00 às 20:00 todos os dias, um profissional e um serviço de
--     30 min a R$ 50;
--   - num dia-alvo D (de hoje + 3 a hoje + 10, no fuso da loja), um feriado
--     MUNICIPAL de Campinas com o nome "Feriado E2E <token>", como a importação
--     gravaria em brizu_feriados_regionais. D não é feriado nacional nem tem
--     outro feriado de Campinas ou de SP, e o dia seguinte (o dia de controle C)
--     também não;
--   - a marca de carga do ano de D (brizu_feriados_regionais_cargas), SÓ se o
--     ano ainda não tiver carga (fonte 'e2e-feriado-municipal', versão = token):
--     sem carga a tela não oferece os feriados da região.
-- Tudo sai no fim por scripts/e2e/remover-feriado-municipal.sql.
--
-- A senha é sorteada AQUI, no banco. A ÚNICA saída é uma linha
-- "<senha>|<D>|<C>", lida pelo executor (scripts/e2e/feriado-municipal-banco-local.sh),
-- que guarda a senha numa variável e não a imprime. O token da execução entra no
-- nome da loja e do feriado. Só roda em banco marcado como local, e recusa se
-- qualquer um dos IDs já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_dias', '', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e5f00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e5f00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e5f00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e5f00000-0000-4000-8000-0000000000a2';
  v_codigo constant integer := 3509502; -- Campinas/SP
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_dia date;
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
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
  IF to_regprocedure('public.brizu_definir_dias_fechados(uuid,boolean,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'recusado: o banco não tem a migração 20261124002750 (dias fechados pela gestão)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_municipios WHERE codigo_ibge = v_codigo AND uf = 'SP') THEN
    RAISE EXCEPTION 'recusado: Campinas/SP (3509502) não está na lista de municípios';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-feriado-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-feriado-municipal')
     OR EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                 WHERE nome ~ '^Feriado E2E [0-9a-f]{12}$')
     OR EXISTS (SELECT 1 FROM public.brizu_feriados_regionais_cargas
                 WHERE fonte = 'e2e-feriado-municipal') THEN
    RAISE EXCEPTION 'recusado: dados do e2e do feriado municipal já existem; rode scripts/e2e/remover-feriado-municipal.sql';
  END IF;

  -- o dia-alvo: livre de feriado nacional e de feriado de Campinas ou de SP, ele e
  -- o dia seguinte (o de controle, que tem de mostrar horários)
  SELECT d INTO v_dia
    FROM generate_series(v_hoje + 3, v_hoje + 10, interval '1 day') AS g(t),
         LATERAL (SELECT g.t::date AS d) x
   WHERE NOT EXISTS (
           SELECT 1 FROM unnest(ARRAY[x.d, x.d + 1]) AS c(dia)
            WHERE c.dia IN (SELECT public.brizu_feriados_nacionais(extract(year FROM c.dia)::int))
               OR EXISTS (SELECT 1 FROM public.brizu_feriados_regionais f
                           WHERE f.data = c.dia
                             AND ((f.tipo = 'municipal' AND f.codigo_ibge = v_codigo)
                                  OR (f.tipo = 'estadual' AND f.uf = 'SP'))))
   ORDER BY d
   LIMIT 1;
  IF v_dia IS NULL THEN
    RAISE EXCEPTION 'não achei um dia-alvo livre entre hoje + 3 e hoje + 10';
  END IF;

  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-feriado-dona@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, codigo_ibge, phone,
     timezone, plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Feriado ' || v_token, 'e2e-feriado-municipal', 'barbearia',
          'Rua do E2E, 900', 'Campinas', 'SP', v_codigo, '19900000091',
          'America/Sao_Paulo', 'active', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Feriado', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Feriado', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  -- o feriado de Campinas no dia-alvo, como a importação gravaria
  INSERT INTO public.brizu_feriados_regionais (ano, data, nome, tipo, uf, codigo_ibge)
  VALUES (extract(year FROM v_dia)::int, v_dia, 'Feriado E2E ' || v_token, 'municipal', 'SP', v_codigo);
  -- sem carga do ano a tela não oferece a região: marca uma, só se faltar
  INSERT INTO public.brizu_feriados_regionais_cargas (ano, fonte, versao, estaduais, municipais, descartados)
  VALUES (extract(year FROM v_dia)::int, 'e2e-feriado-municipal', v_token, 0, 1, '{}'::jsonb)
  ON CONFLICT (ano) DO NOTHING;

  -- as premissas do e2e: a loja recebe agendamentos e nada da loja está fechado
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja)) = 'RESTRICTED' THEN
    RAISE EXCEPTION 'a loja do e2e do feriado municipal ficou em modo de leitura';
  END IF;
  IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a loja do e2e do feriado municipal já nasceu com bloqueio';
  END IF;

  PERFORM set_config('brizu.e2e_dias', v_dia::text || '|' || (v_dia + 1)::text, false);
  RAISE NOTICE 'fixture do e2e do feriado municipal pronta (loja %, dia %)', v_loja, v_dia;
END $fixture$;

-- a única saída: "<senha>|<dia-alvo>|<dia de controle>", para o executor
SELECT current_setting('brizu.e2e_senha') || '|' || current_setting('brizu.e2e_dias');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
RESET brizu.e2e_dias;
