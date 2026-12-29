-- Item 1.308 (20261124003580): o código do QR de chegada só chega à equipe do estabelecimento.
--   1. ATAQUE: ninguém lê appointments.check_in_token pela tabela, nem filtrando por ele;
--   2. pela função: dona, sócia, admin, gerente e recepção, de qualquer horário do estabelecimento; o profissional, só dos dele;
--   3. ATAQUE: suporte, cliente, estranho, super_admin de fora e a equipe de outro estabelecimento são recusados, e horário que não
--      existe recebe a mesma recusa;
--   4. ninguém grava em appointments com a própria sessão, então nenhuma gravação pede a linha de volta; o servidor grava e a recebe.
-- Tempo real e colunas que continuam lendo: tests/sql/anotacao-do-horario.sql.
-- Roda como supabase_admin numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('desligado'), ('cliente'),
  ('estranho'), ('dona_de_outro'), ('equipe'), ('equipe_s'), ('suporte_s'), ('loja'), ('outra_loja'), ('prof'), ('prof_desligado'),
  ('servico'), ('ficha'), ('dele'), ('do_colega'), ('de_fora'), ('inexistente');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.confere(_o text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o, _quer, _veio; END IF;
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', nome || '-' || id || '@teste.invalid', now(), now()
  FROM ids WHERE nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'desligado', 'cliente', 'estranho',
                          'dona_de_outro', 'equipe');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, timezone, ramos)
SELECT pg_temp.id(l), pg_temp.id(d), 'Prova código', 'prova-codigo-' || pg_temp.id(l), now() + interval '10 days',
       'America/Sao_Paulo', ARRAY['barbearia']
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'profissional', 'professional'), ('loja', 'desligado', 'professional'),
               ('outra_loja', 'dona_de_outro', 'owner')) AS x(l, p, r)
ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, user_id, active)
VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'Quem atende', pg_temp.id('profissional'), true),
       (pg_temp.id('prof_desligado'), pg_temp.id('loja'), 'Quem saiu', pg_temp.id('desligado'), false);
INSERT INTO public.services (id, shop_id, name) VALUES (pg_temp.id('servico'), pg_temp.id('loja'), 'Serviço');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Cliente', '+5511900013080', pg_temp.id('cliente'));
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, check_in_token)
SELECT pg_temp.id(h), pg_temp.id(l), pg_temp.id(p), pg_temp.id('servico'), pg_temp.id('ficha'),
       now() + d * interval '1 day', now() + d * interval '1 day' + interval '30 minutes', 'confirmed', 40, 'CODIGO-' || h
  FROM (VALUES ('dele', 'loja', 'prof', 1), ('do_colega', 'loja', 'prof_desligado', 2),
               ('de_fora', 'outra_loja', 'prof', 3)) AS x(h, l, p, d);
SET LOCAL session_replication_role = origin;

-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) IS NOT NULL AS ligado FROM aberta;

CREATE FUNCTION pg_temp.como(_pessoa text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', (CASE _pessoa
      WHEN 'visitante' THEN jsonb_build_object('role', 'anon')
      WHEN 'suporte' THEN jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id('suporte_s'))
      ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_pessoa)) END)::text, true),
    set_config('brizu.sem_suporte', '', true);
  EXECUTE CASE WHEN _pessoa = 'visitante' THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := 'RECUSADO';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v, 'NADA');
END $f$;
CREATE FUNCTION pg_temp.pede(_pessoa text, _horario text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_pessoa, format('SELECT public.brizu_codigo_do_checkin(%L)', pg_temp.id(_horario))) $f$;

DO $$
DECLARE
  p text;
  h text;
  v_dele uuid := pg_temp.id('dele');
BEGIN
  PERFORM pg_temp.confere('a sessão é mesmo de suporte', pg_temp.como('suporte', 'SELECT public.brizu_estado_da_sessao()'), 'suporte');
  PERFORM pg_temp.confere('e lê o horário', pg_temp.como('suporte',
    format('SELECT status::text FROM public.appointments WHERE id = %L', pg_temp.id('dele'))), 'confirmed');
  FOREACH p IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'desligado', 'cliente', 'estranho',
                           'dona_de_outro', 'equipe', 'suporte', 'visitante'] LOOP
    -- 1) a tabela
    PERFORM pg_temp.confere(p || ' lê o código na tabela',
      pg_temp.como(p, format('SELECT check_in_token FROM public.appointments WHERE id = %L', pg_temp.id('dele'))), 'RECUSADO');
    PERFORM pg_temp.confere(p || ' adivinha o código pelo filtro',
      pg_temp.como(p, 'SELECT count(*) FROM public.appointments WHERE check_in_token LIKE ''CODIGO%'''), 'RECUSADO');
    -- 4) gravar pedindo a linha de volta
    PERFORM pg_temp.confere(p || ' altera e pede a linha de volta', pg_temp.como(p, format(
      'UPDATE public.appointments SET price = price WHERE id = %L RETURNING id', pg_temp.id('dele'))), 'RECUSADO');
    PERFORM pg_temp.confere(p || ' insere e pede a linha de volta', pg_temp.como(p, format(
      'INSERT INTO public.appointments (shop_id, starts_at, ends_at) VALUES (%L, now(), now()) RETURNING id', pg_temp.id('loja'))), 'RECUSADO');
    -- 2) e 3) a função
    FOREACH h IN ARRAY ARRAY['dele', 'do_colega', 'de_fora', 'inexistente'] LOOP
      PERFORM pg_temp.confere(p || ' pede o código: ' || h, pg_temp.pede(p, h), CASE
        WHEN h IN ('dele', 'do_colega') AND p IN ('dona', 'socia', 'admin', 'gerente', 'recepcao') THEN 'CODIGO-' || h
        WHEN h = 'dele' AND p = 'profissional' THEN 'CODIGO-dele'
        WHEN h = 'de_fora' AND p = 'dona_de_outro' THEN 'CODIGO-de_fora'
        ELSE 'RECUSADO' END);
    END LOOP;
  END LOOP;
  PERFORM pg_temp.confere('a função não está nas portas do suporte',
    ('brizu_codigo_do_checkin' = ANY (private.brizu_suporte_portas('funcao')))::text, 'false');
  SET LOCAL ROLE service_role;
  EXECUTE format('WITH g AS (UPDATE public.appointments SET price = price WHERE id = %L RETURNING *) SELECT check_in_token FROM g',
                 v_dele) INTO p;
  RESET ROLE;
  PERFORM pg_temp.confere('o servidor grava e recebe a linha inteira', p, 'CODIGO-dele');
END $$;
SELECT 'ok: o código de chegada só chega à equipe' AS resultado;
ROLLBACK;
