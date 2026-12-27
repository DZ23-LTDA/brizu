-- Excluir serviço ou produto já vendido numa comanda fechada (migração 20261124003374), como a dona, pela API de
-- verdade (roda como supabase_admin; ver scripts/test-db-local.mjs). O item continua com nome, preço e total cobrados,
-- a comanda e o livro não mudam. E o ataque ao lado: ninguém altera item de comanda fechada por esse caminho.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- a sessão também vira a da API (authenticator): dz23_can_write e is_shop_staff olham session_user
CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
-- roda o comando como a pessoa e devolve 'passou', o resultado da consulta ou o código do erro
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  EXECUTE _sql INTO v;
  RESET SESSION AUTHORIZATION;
  RETURN coalesce(v, 'passou');
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLSTATE;
END $f$;

DO $$
DECLARE v_loja uuid; v uuid; n text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'recepcao'] LOOP
    v := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-cadastro-' || v || '@teste.invalid', now());
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Cadastro', 'prova-cadastro-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('recepcao'), 'reception');
  FOREACH n IN ARRAY ARRAY['corte', 'barba', 'agendado'] LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, n, 50, 30) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  INSERT INTO public.products (shop_id, name, price_cents) VALUES (v_loja, 'pomada', 3000) RETURNING id INTO v;
  INSERT INTO ids VALUES ('pomada', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  -- três comandas com corte e pomada: fechada com desconto, cancelada e aberta
  FOREACH n IN ARRAY ARRAY['fechada', 'cancelada', 'aberta'] LOOP
    PERFORM pg_temp.como(pg_temp.id('recepcao'));
    SELECT id INTO v FROM public.dz23_open_comanda(v_loja);
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v, v_loja, 'service', pg_temp.id('corte'), 'corte', 5000, 1, 5000);
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, product_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v, v_loja, 'product', pg_temp.id('pomada'), 'pomada', 3500, 2, 7000);
    IF n = 'fechada' THEN
      PERFORM pg_temp.igual('fecha com desconto', (SELECT ok || ':' || total_cents FROM public.dz23_close_comanda(v_loja, v, 'pix', 1000)), 'true:11000');
    ELSIF n = 'cancelada' THEN
      PERFORM public.dz23_cancel_comanda(v_loja, v);
    END IF;
    RESET SESSION AUTHORIZATION;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
END $$;

-- tudo o que não pode mudar: a comanda, os itens (menos o vínculo) e o livro
CREATE FUNCTION pg_temp.retrato(_n text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT (to_jsonb(c) - 'updated_at')::text
      || (SELECT jsonb_agg(to_jsonb(i) - 'service_id' - 'product_id' ORDER BY i.name)::text FROM public.comanda_items i WHERE i.comanda_id = c.id)
      || coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id)::text FROM public.finance_entries f WHERE f.comanda_id = c.id), 'sem livro')
    FROM public.comandas c WHERE c.id = pg_temp.id(_n)
$f$;
CREATE FUNCTION pg_temp.vinculos(_n text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT string_agg(i.name || ':' || (i.service_id IS NOT NULL OR i.product_id IS NOT NULL), ',' ORDER BY i.name)
    FROM public.comanda_items i WHERE i.comanda_id = pg_temp.id(_n)
$f$;
CREATE FUNCTION pg_temp.recusa(_n text, _set text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE item text;
BEGIN
  -- um item por vez: a recusa de um não pode esconder o outro
  FOREACH item IN ARRAY ARRAY['corte', 'pomada'] LOOP
    BEGIN
      EXECUTE format('UPDATE public.comanda_items SET %s WHERE comanda_id = %L AND name = %L', _set, pg_temp.id(_n), item);
      RAISE EXCEPTION 'FALHOU: comanda %, % aceitou: %', _n, item, _set;
    EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
    END;
  END LOOP;
END $f$;

-- 1) o ataque, com o cadastro ainda existindo: nem quem grava direto no banco altera item de comanda que não está aberta
DO $$
DECLARE m text; c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['fechada', 'cancelada'] LOOP
    FOREACH m IN ARRAY ARRAY[
      'service_id = NULL', 'product_id = NULL', 'service_id = NULL, product_id = NULL', 'total_cents = total_cents',
      format('service_id = %L', pg_temp.id('barba')), 'name = ''outro''', 'unit_price_cents = 100, total_cents = 100 * quantity',
      'quantity = 3, total_cents = unit_price_cents * 3', 'preco_cadastro_cents = unit_price_cents', 'incluido_por = NULL'] LOOP
      PERFORM pg_temp.recusa(c, m);
    END LOOP;
    PERFORM pg_temp.igual('a API não altera item, ' || c, pg_temp.tenta('dona', format(
      'UPDATE public.comanda_items SET service_id = NULL WHERE comanda_id = %L RETURNING ''alterou''', pg_temp.id(c))), '42501');
  END LOOP;
END $$;

-- 2) a dona exclui o serviço, e o servidor, o produto: só o vínculo sai
DO $$
DECLARE c text; antes jsonb;
BEGIN
  SELECT jsonb_object_agg(n, pg_temp.retrato(n)) INTO antes FROM unnest(ARRAY['fechada', 'cancelada', 'aberta']) AS n;
  PERFORM pg_temp.igual('a recepção não exclui', pg_temp.tenta('recepcao', format('DELETE FROM public.services WHERE id = %L RETURNING ''excluiu''', pg_temp.id('corte'))), 'passou');
  PERFORM pg_temp.igual('serviço', pg_temp.tenta('dona', format('DELETE FROM public.services WHERE id = %L RETURNING ''excluiu''', pg_temp.id('corte'))), 'excluiu');
  -- produto a API não exclui: só o servidor
  PERFORM pg_temp.igual('produto pela API', pg_temp.tenta('dona', format('DELETE FROM public.products WHERE id = %L RETURNING ''excluiu''', pg_temp.id('pomada'))), '42501');
  SET LOCAL ROLE service_role;
  DELETE FROM public.products WHERE id = pg_temp.id('pomada');
  RESET ROLE;
  FOREACH c IN ARRAY ARRAY['fechada', 'cancelada', 'aberta'] LOOP
    PERFORM pg_temp.igual('comanda ' || c || ' intacta', pg_temp.retrato(c), antes ->> c);
    PERFORM pg_temp.igual('só o vínculo saiu, ' || c, pg_temp.vinculos(c), 'corte:false,pomada:false');
  END LOOP;
  -- a comanda aberta segue viva: recebe item, tira item e recalcula
  PERFORM pg_temp.igual('inclui na aberta', pg_temp.tenta('recepcao', format(
    'INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) VALUES (%L, %L, ''other'', ''avulso'', 500, 1, 500) RETURNING ''incluiu''',
    pg_temp.id('aberta'), pg_temp.id('loja'))), 'incluiu');
  PERFORM pg_temp.igual('soma o item novo', (SELECT total_cents::text FROM public.comandas WHERE id = pg_temp.id('aberta')), '12500');
  UPDATE public.comanda_items SET quantity = 1, total_cents = 3500 WHERE comanda_id = pg_temp.id('aberta') AND name = 'pomada';
  PERFORM pg_temp.igual('soma a quantidade nova', (SELECT total_cents::text FROM public.comandas WHERE id = pg_temp.id('aberta')), '9000');
END $$;

-- 3) com o cadastro já excluído, o caminho não serve para mudar mais nada, nem para pôr outro vínculo
DO $$
DECLARE m text; c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['fechada', 'cancelada'] LOOP
    FOREACH m IN ARRAY ARRAY['service_id = NULL, name = ''outro''', 'service_id = NULL, unit_price_cents = 0, total_cents = 0',
                             format('service_id = %L', pg_temp.id('barba')), 'service_id = NULL, total_cents = total_cents'] LOOP
      PERFORM pg_temp.recusa(c, m);
    END LOOP;
  END LOOP;
END $$;

-- 4) serviço com agendamento continua protegido
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('agendado'), now(), now() + interval '30 minutes', 50, 'completed');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('serviço com agendamento', left(pg_temp.tenta('dona', format('DELETE FROM public.services WHERE id = %L RETURNING ''excluiu''', pg_temp.id('agendado'))), 2), '23');
END $$;

ROLLBACK;
