-- Fixture do e2e da Sofia no WhatsApp (I1, F3b): a mensagem do cliente chega pelo
-- webhook da Evolution, a Sofia responde pela IA SIMULADA e a resposta sai pela
-- Evolution SIMULADA. Nada sai para o WhatsApp nem para um provedor de IA de verdade.
--
-- Cria, com IDs FIXOS (e17f0000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona da loja (sem login: ninguém entra no painel neste e2e);
--   - a loja, na vitrine e pronta para agendar (plano ativo: WhatsApp, agenda e
--     agendamento online liberados), com a resposta automática da Sofia LIGADA
--     (ai_auto_reply_enabled) e ligada à instância "dz23_e17f00000000400080000000" da Evolution
--     simulada (scripts/e2e/evolution-simulada.mjs);
--   - o segredo do webhook da loja (shop_secrets): gerado pelo executor para esta
--     execução e passado pelo ambiente do psql, nunca por argumento nem log;
--   - um profissional, um serviço de 30 min a R$ 50 e o horário da semana toda.
-- As conversas nascem pelo próprio webhook (o que o e2e testa).
-- Tudo sai no fim por scripts/e2e/remover-sofia-whatsapp.sql, pelos IDs.
--
-- Não há data fixa aqui: o horário da semana vale todos os dias e o instante das
-- mensagens vem do relógio do spec (datas relativas a "agora").
-- O token da execução entra no nome da loja. Só roda em banco marcado como local, e
-- recusa se qualquer um dos IDs já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?webhook_segredo}
\else
  \echo 'webhook_segredo é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_segredo', :'webhook_segredo', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e17f0000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e17f0000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e17f0000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e17f0000-0000-4000-8000-0000000000a2';
  v_token text := current_setting('brizu.e2e_token');
  v_segredo text := current_setting('brizu.e2e_segredo');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  IF length(v_segredo) < 32 THEN
    RAISE EXCEPTION 'recusado: segredo do webhook curto demais (mínimo 32 caracteres)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-sofia-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-sofia-whatsapp'
                    OR whatsapp_instance_name = 'dz23_e17f00000000400080000000') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da Sofia já existem; rode scripts/e2e/remover-sofia-whatsapp.sql';
  END IF;

  -- a dona só existe para ser owner_id da loja (sem senha: ninguém entra com ela)
  INSERT INTO auth.users (id, email, instance_id, aud, role, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
  VALUES (v_dona, 'e2e-sofia-dona@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now());

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled,
     active_whatsapp_provider, whatsapp_instance_name, whatsapp_status,
     ai_auto_reply_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Sofia ' || v_token, 'e2e-sofia-whatsapp',
          'barbearia', 'Rua do E2E, 700', 'Brasília', 'DF', '61900000032', 'active', true, true,
          'evolution', 'dz23_e17f00000000400080000000', 'connected',
          true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  -- o segredo do webhook desta loja (a linha pode já ter nascido com a loja)
  INSERT INTO public.shop_secrets (shop_id, evolution_webhook_secret)
  VALUES (v_loja, v_segredo)
  ON CONFLICT (shop_id) DO UPDATE SET evolution_webhook_secret = EXCLUDED.evolution_webhook_secret;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Sofia', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Sofia', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  IF NOT coalesce((SELECT ready FROM public.shop_ready_for_bookings(v_loja) LIMIT 1), false) THEN
    RAISE EXCEPTION 'a loja do e2e da Sofia não ficou pronta para agendar: %',
      (SELECT missing FROM public.shop_ready_for_bookings(v_loja) LIMIT 1);
  END IF;
  -- a Sofia só responde com o WhatsApp, a agenda e o agendamento online liberados no
  -- plano da loja (sofia-barber.server.ts): sem eles o e2e passaria "mudo" por outro motivo
  IF NOT (public.brizu_recurso_liberado(v_loja, 'whatsapp')
          AND public.brizu_recurso_liberado(v_loja, 'agenda')
          AND public.brizu_recurso_liberado(v_loja, 'link_agendamento')) THEN
    RAISE EXCEPTION 'a loja do e2e da Sofia não tem WhatsApp, agenda e agendamento online liberados';
  END IF;

  RAISE NOTICE 'fixture do e2e da Sofia pronta (loja %)', v_loja;
END $fixture$;

RESET brizu.e2e_token;
RESET brizu.e2e_segredo;
