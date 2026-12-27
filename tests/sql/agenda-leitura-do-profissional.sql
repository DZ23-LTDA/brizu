-- O que cada papel lê de public.appointments pela API (RLS), pela sessão com o
-- papel e o JWT de cada pessoa. O Início do painel e as telas do profissional
-- não filtram por pessoa no navegador: quem segura "o profissional vê só os
-- dele" é o banco.
--   dona: todos os atendimentos da loja;
--   profissional: só os da própria ficha, na loja em que é membro;
--   usuário sem vínculo: nenhum.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text) TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid();
  v_bia uuid := gen_random_uuid(); v_solto uuid := gen_random_uuid();
  v_loja uuid; v_ficha_ana uuid; v_ficha_bia uuid; v_vistos uuid[];
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-agd-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_ana, v_bia, v_solto]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Agd', 'prova-agd-' || replace(v_dona::text, '-', ''), now() + interval '10 days',
          'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_ana, 'professional'), (v_loja, v_bia, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja, 'Ana Prova', v_ana) RETURNING id INTO v_ficha_ana;
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja, 'Bia Prova', v_bia) RETURNING id INTO v_ficha_bia;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at)
  VALUES (v_loja, v_ficha_ana, gen_random_uuid(), now(), now() + interval '30 minutes'),
         (v_loja, v_ficha_bia, gen_random_uuid(), now(), now() + interval '30 minutes'),
         (v_loja, v_ficha_bia, gen_random_uuid(), now() + interval '1 hour', now() + interval '90 minutes');
  SET LOCAL session_replication_role = origin;

  PERFORM pg_temp.como(v_dona);
  SELECT array_agg(professional_id) INTO v_vistos FROM public.appointments WHERE shop_id = v_loja;
  PERFORM pg_temp.confere(cardinality(v_vistos) = 3, 'a dona deveria ver os 3, viu ' || coalesce(cardinality(v_vistos), 0));
  RESET ROLE;

  PERFORM pg_temp.como(v_ana);
  SELECT array_agg(professional_id) INTO v_vistos FROM public.appointments WHERE shop_id = v_loja;
  PERFORM pg_temp.confere(v_vistos = ARRAY[v_ficha_ana], 'Ana deveria ver só o dela, viu ' || coalesce(v_vistos::text, 'nada'));
  RESET ROLE;

  PERFORM pg_temp.como(v_bia);
  SELECT array_agg(professional_id) INTO v_vistos FROM public.appointments WHERE shop_id = v_loja;
  PERFORM pg_temp.confere(v_vistos = ARRAY[v_ficha_bia, v_ficha_bia], 'Bia deveria ver só os 2 dela, viu ' || coalesce(v_vistos::text, 'nada'));
  RESET ROLE;

  PERFORM pg_temp.como(v_solto);
  SELECT array_agg(professional_id) INTO v_vistos FROM public.appointments WHERE shop_id = v_loja;
  PERFORM pg_temp.confere(v_vistos IS NULL, 'usuário sem vínculo não deveria ver nada, viu ' || v_vistos::text);
  RESET ROLE;
END $$;

ROLLBACK;
