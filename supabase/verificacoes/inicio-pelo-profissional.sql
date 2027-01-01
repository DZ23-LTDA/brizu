-- Prova da migração 20261124002770 (F27-6 fatia 5):
--   * a opção nasce desligada e aparece em marketplace_shops para anon;
--   * ligam a dona e a gerência; profissional, estranho e anon não ligam;
--   * list_public_booking_team devolve só profissional ativo com serviço
--     público, com os serviços de cada um, e nada de loja com a opção
--     desligada, fora da vitrine
--     nem de loja visível que ainda não está pronta para agendar.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000027f001', 'dona-2700@teste.invalid'),
  ('00000000-0000-4000-8000-00000027f002', 'gerente-2700@teste.invalid'),
  ('00000000-0000-4000-8000-00000027f003', 'prof-2700@teste.invalid'),
  ('00000000-0000-4000-8000-00000027f004', 'estranho-2700@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, marketplace_visible, plan_status, bookings_enabled, city) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f001', 'Loja 2700', 'loja-2700', 'America/Sao_Paulo', true, 'active', true, 'Prova'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000027f011', '00000000-0000-4000-8000-00000027f001', 'Loja 2700 fora', 'loja-2700-fora', 'America/Sao_Paulo', false, 'active', true, 'Prova'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000027f012', '00000000-0000-4000-8000-00000027f001', 'Loja 2700 sem horário', 'loja-2700-sem-horario', 'America/Sao_Paulo', true, 'active', true, 'Prova');
-- teste em curso libera o link de agendamento; só a 010 recebe horário de funcionamento
UPDATE public.shops SET trial_ends_at = now() + interval '10 days'
  WHERE id IN ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f012');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES
  ('00000000-0000-4000-8000-00000027f010', 1, '09:00', '18:00', false);
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f002', 'manager'),
  ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f003', 'professional');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES
  ('00000000-0000-4000-8000-00000027f020', '00000000-0000-4000-8000-00000027f010', 'Ana 2700', true),
  ('00000000-0000-4000-8000-00000027f021', '00000000-0000-4000-8000-00000027f010', 'Bia inativa', false),
  ('00000000-0000-4000-8000-00000027f022', '00000000-0000-4000-8000-00000027f010', 'Caio sem servico', true),
  ('00000000-0000-4000-8000-00000027f023', '00000000-0000-4000-8000-00000027f011', 'Dani fora', true),
  ('00000000-0000-4000-8000-00000027f024', '00000000-0000-4000-8000-00000027f012', 'Edu sem horário', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible) VALUES
  ('00000000-0000-4000-8000-00000027f030', '00000000-0000-4000-8000-00000027f010', 'Corte 2700', 50, 30, true, true),
  ('00000000-0000-4000-8000-00000027f031', '00000000-0000-4000-8000-00000027f010', 'Interno 2700', 50, 30, true, false),
  ('00000000-0000-4000-8000-00000027f032', '00000000-0000-4000-8000-00000027f011', 'Corte fora', 50, 30, true, true),
  ('00000000-0000-4000-8000-00000027f033', '00000000-0000-4000-8000-00000027f012', 'Corte sem horário', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES
  ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f020', '00000000-0000-4000-8000-00000027f030'),
  ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f020', '00000000-0000-4000-8000-00000027f031'),
  ('00000000-0000-4000-8000-00000027f010', '00000000-0000-4000-8000-00000027f021', '00000000-0000-4000-8000-00000027f030'),
  ('00000000-0000-4000-8000-00000027f011', '00000000-0000-4000-8000-00000027f023', '00000000-0000-4000-8000-00000027f032'),
  ('00000000-0000-4000-8000-00000027f012', '00000000-0000-4000-8000-00000027f024', '00000000-0000-4000-8000-00000027f033');
SET LOCAL session_replication_role = origin;

DO $$
BEGIN
  IF (SELECT booking_start_with_professional FROM public.shops WHERE id = '00000000-0000-4000-8000-00000027f010') THEN
    RAISE EXCEPTION 'a opção tem de nascer desligada';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_definir_inicio_pelo_profissional(uuid, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode executar a gravação da opção';
  END IF;
  IF NOT has_function_privilege('anon', 'public.list_public_booking_team(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon tem de ler a equipe pública';
  END IF;
END $$;

SET LOCAL ROLE authenticated;

-- gerência liga
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000027f002","role":"authenticated"}', true);
SELECT public.brizu_definir_inicio_pelo_profissional('00000000-0000-4000-8000-00000027f010', true);
RESET ROLE;
DO $$
BEGIN
  IF NOT (SELECT booking_start_with_professional FROM public.shops WHERE id = '00000000-0000-4000-8000-00000027f010') THEN
    RAISE EXCEPTION 'a gerência devia ter ligado a opção';
  END IF;
END $$;

-- dona desliga
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000027f001","role":"authenticated"}', true);
SELECT public.brizu_definir_inicio_pelo_profissional('00000000-0000-4000-8000-00000027f010', false);
RESET ROLE;
DO $$
BEGIN
  IF (SELECT booking_start_with_professional FROM public.shops WHERE id = '00000000-0000-4000-8000-00000027f010') THEN
    RAISE EXCEPTION 'a dona devia ter desligado a opção';
  END IF;
END $$;

-- profissional e estranho são recusados
SET LOCAL ROLE authenticated;
DO $$
DECLARE quem text;
BEGIN
  FOREACH quem IN ARRAY ARRAY['00000000-0000-4000-8000-00000027f003', '00000000-0000-4000-8000-00000027f004'] LOOP
    PERFORM set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', quem), true);
    BEGIN
      PERFORM public.brizu_definir_inicio_pelo_profissional('00000000-0000-4000-8000-00000027f010', true);
      RAISE EXCEPTION 'quem não é dona nem gerência ligou a opção: %', quem;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END $$;
RESET ROLE;

-- com a opção desligada (a dona acabou de desligar) a equipe não sai
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.list_public_booking_team('00000000-0000-4000-8000-00000027f010')) THEN
    RAISE EXCEPTION 'loja com a opção desligada não pode listar equipe';
  END IF;
END $$;
RESET ROLE;

-- ligada nas três: o que segura as outras duas é a vitrine e a prontidão
UPDATE public.shops SET booking_start_with_professional = true
 WHERE id IN ('00000000-0000-4000-8000-00000027f010',
              '00000000-0000-4000-8000-00000027f011',
              '00000000-0000-4000-8000-00000027f012');

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
DECLARE v text;
BEGIN
  -- a loja da prova não precisa estar pronta: basta a coluna existir e ser legível
  IF NOT has_column_privilege('anon', 'public.marketplace_shops', 'booking_start_with_professional', 'SELECT') THEN
    RAISE EXCEPTION 'marketplace_shops devia mostrar a opção para anon';
  END IF;
  PERFORM booking_start_with_professional FROM public.marketplace_shops LIMIT 1;
  SELECT string_agg(name || ':' || array_to_string(service_ids, ','), ';') INTO v
    FROM public.list_public_booking_team('00000000-0000-4000-8000-00000027f010');
  IF v IS DISTINCT FROM 'Ana 2700:00000000-0000-4000-8000-00000027f030' THEN
    RAISE EXCEPTION 'equipe pública inesperada: %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_public_booking_team('00000000-0000-4000-8000-00000027f011')) THEN
    RAISE EXCEPTION 'loja fora da vitrine não pode listar equipe';
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_public_booking_team('00000000-0000-4000-8000-00000027f012')) THEN
    RAISE EXCEPTION 'loja que ainda não agenda não pode listar equipe';
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
