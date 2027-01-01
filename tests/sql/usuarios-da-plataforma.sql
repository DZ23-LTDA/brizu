-- Busca de usuários da plataforma (20261124003730): acha quem está além da primeira página, o total é
-- o de todos os que casam, e só o servidor executa. Termina em ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users (id, email, created_at, aud, role)
SELECT gen_random_uuid(), 'massa-' || n || '@busca.invalid', '2000-01-01'::timestamptz + n * interval '1 minute',
       'authenticated', 'authenticated'
  FROM generate_series(1, 1200) AS n;

DO $$
DECLARE
  v_total bigint;
  v_linhas integer;
  v_achou text;
BEGIN
  SELECT count(*), max(total) INTO v_linhas, v_total
    FROM public.brizu_usuarios_da_plataforma('@busca.invalid', NULL, 100, 0);
  IF v_linhas <> 100 OR v_total <> 1200 THEN
    RAISE EXCEPTION 'primeira página: % linhas de % (esperado 100 de 1200)', v_linhas, v_total;
  END IF;

  -- a conta mais antiga fica na última página: a busca tem de achá-la mesmo assim
  SELECT email INTO v_achou FROM public.brizu_usuarios_da_plataforma('massa-1@busca', NULL, 100, 0);
  IF v_achou IS DISTINCT FROM 'massa-1@busca.invalid' THEN
    RAISE EXCEPTION 'não achou a conta além da primeira página: %', v_achou;
  END IF;

  SELECT count(*) INTO v_linhas FROM public.brizu_usuarios_da_plataforma('@busca.invalid', NULL, 100, 1100);
  IF v_linhas <> 100 THEN RAISE EXCEPTION 'última página com % linhas', v_linhas; END IF;

  -- curingas são texto
  SELECT count(*) INTO v_linhas FROM public.brizu_usuarios_da_plataforma('massa-%@busca', NULL, 100, 0);
  IF v_linhas <> 0 THEN RAISE EXCEPTION 'o %% virou curinga'; END IF;

  SELECT count(*) INTO v_linhas FROM public.brizu_usuarios_da_plataforma('@busca.invalid', 'super_admin', 100, 0);
  IF v_linhas <> 0 THEN RAISE EXCEPTION 'filtro de função ignorado'; END IF;

  IF has_function_privilege('anon', 'public.brizu_usuarios_da_plataforma(text,text,integer,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_usuarios_da_plataforma(text,text,integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_usuarios_da_plataforma(text,text,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissão errada na busca de usuários';
  END IF;
  RAISE NOTICE 'ok: busca de usuários da plataforma';
END $$;

ROLLBACK;
