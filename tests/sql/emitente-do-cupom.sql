-- Emitente do cupom (20261124003427): dona, gerência e recepção da loja leem nome, razão social e CNPJ de comanda
-- fechada; profissional, recepção de outra loja, comanda aberta ou cancelada e anônimo não. CPF de MEI não sai e
-- CNPJ fora do formato não sai.
-- Roda numa transação e DESFAZ tudo (ROLLBACK):  npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.le(_uid uuid, _comanda uuid) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.brizu_emitente_da_comanda(_comanda);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid(); -- recepção de outra loja
  v_loja uuid; v_loja2 uuid; v_fechada uuid; v_aberta uuid; v_cancelada uuid; v_u uuid; v_j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'em-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_gerente, v_recepcao, v_prof, v_outra]) u;
  INSERT INTO public.shops (owner_id, name, slug, legal_name, cnpj, ramos)
  VALUES (v_dona, 'Salão da Prova', 'em-' || replace(v_dona::text, '-', ''), 'Maria Souza 123.456.789-09',
          '11.222.333/0001-81', ARRAY['barbearia']) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_outra, 'Outra', 'em-' || replace(v_outra::text, '-', ''), ARRAY['barbearia']) RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_gerente, 'manager'), (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional'),
    (v_loja2, v_outra, 'reception');
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at)
  VALUES (v_loja, 'closed', 5000, now()) RETURNING id INTO v_fechada;
  INSERT INTO public.comandas (shop_id, status) VALUES (v_loja, 'open') RETURNING id INTO v_aberta;
  INSERT INTO public.comandas (shop_id, status) VALUES (v_loja, 'canceled') RETURNING id INTO v_cancelada;
  SET LOCAL session_replication_role = origin;

  FOREACH v_u IN ARRAY ARRAY[v_dona, v_gerente, v_recepcao] LOOP
    v_j := pg_temp.le(v_u, v_fechada);
    IF v_j IS NULL OR v_j->>'cnpj' <> '11222333000181' OR v_j->>'estabelecimento' <> 'Salão da Prova'
       OR v_j->>'razao_social' <> 'Maria Souza' THEN
      RAISE EXCEPTION 'emitente errado: %', v_j;
    END IF;
  END LOOP;
  FOREACH v_u IN ARRAY ARRAY[v_prof, v_outra, gen_random_uuid()] LOOP
    IF pg_temp.le(v_u, v_fechada) IS NOT NULL THEN RAISE EXCEPTION 'leu quem não devia'; END IF;
  END LOOP;
  IF pg_temp.le(v_dona, v_aberta) IS NOT NULL OR pg_temp.le(v_dona, v_cancelada) IS NOT NULL THEN
    RAISE EXCEPTION 'comanda não fechada devolveu emitente';
  END IF;
  -- cadastro antigo: hoje o banco recusa CNPJ inválido (20261124003602)
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET cnpj = '123' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF pg_temp.le(v_dona, v_fechada)->>'cnpj' IS NOT NULL THEN RAISE EXCEPTION 'CNPJ inválido saiu'; END IF;

  IF has_function_privilege('anon', 'public.brizu_emitente_da_comanda(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_emitente(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'aberto para quem não deve';
  END IF;
END $$;

ROLLBACK;
