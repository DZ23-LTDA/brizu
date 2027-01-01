-- O que falta para receber agendamento (20261124003546, item 1.285): responde à gestão, e só a ela.
-- Cada persona entra como a API: sessão authenticator (o atalho do service_role e do dono do banco não vale),
-- papel authenticated (ou anon) e o JWT dela.
-- Roda como supabase_admin numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'),
  ('ex_gerente'), ('cliente'), ('estranho'), ('dona_de_outro'), ('super_admin'), ('loja'), ('outra_loja');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       nome || '-' || id || '@teste.invalid', now()
  FROM ids WHERE nome NOT IN ('loja', 'outra_loja');
INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, timezone, ramos)
SELECT pg_temp.id(l), pg_temp.id(d), 'Prova prontidão', 'prova-prontidao-' || pg_temp.id(l),
       now() + interval '10 days', 'America/Sao_Paulo', ARRAY['salao']
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id('loja'), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('socia', 'owner'), ('admin', 'admin'), ('gerente', 'manager'), ('recepcao', 'reception'),
               ('profissional', 'professional'), ('ex_gerente', 'manager')) AS x(p, r);
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super_admin'), 'super_admin') ON CONFLICT DO NOTHING;
SET LOCAL session_replication_role = origin;
-- o ex-gerente saiu da equipe
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('ex_gerente');

-- os itens que faltam, como a pessoa vê; 'SEM PERMISSÃO' quando a função recusa
CREATE FUNCTION pg_temp.como(_pessoa text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v text;
  v_loja uuid := pg_temp.id('loja');
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN _pessoa = 'visitante' THEN '{"role":"anon"}'
    ELSE json_build_object('sub', pg_temp.id(_pessoa), 'role', 'authenticated', 'aal', 'aal1')::text END, true);
  EXECUTE CASE WHEN _pessoa = 'visitante' THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    SELECT array_to_string(missing, ',') INTO v FROM public.barber_onboarding_readiness(v_loja);
  EXCEPTION WHEN insufficient_privilege THEN
    v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  RETURN v;
END $f$;

GRANT SELECT ON ids TO PUBLIC;
SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
  p text;
  v_dona text := pg_temp.como('dona');
BEGIN
  IF v_dona = 'SEM PERMISSÃO' OR coalesce(v_dona, '') = '' THEN
    RAISE EXCEPTION 'FALHOU: a dona deveria ler o que falta, veio "%"', v_dona;
  END IF;
  FOREACH p IN ARRAY ARRAY['socia', 'admin', 'gerente'] LOOP
    IF pg_temp.como(p) IS DISTINCT FROM v_dona THEN
      RAISE EXCEPTION 'FALHOU: % deveria ler o mesmo que a dona, veio "%"', p, pg_temp.como(p);
    END IF;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['recepcao', 'profissional', 'ex_gerente', 'cliente', 'estranho', 'dona_de_outro',
                           'super_admin', 'visitante'] LOOP
    IF pg_temp.como(p) IS DISTINCT FROM 'SEM PERMISSÃO' THEN
      RAISE EXCEPTION 'FALHOU: % não pode ler o que falta, veio "%"', p, pg_temp.como(p);
    END IF;
  END LOOP;
  RAISE NOTICE 'OK: o que falta só para a gestão do estabelecimento';
END $$;
ROLLBACK;
