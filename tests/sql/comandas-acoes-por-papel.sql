-- Abrir comanda, cancelar e remover item por papel (migração 20261124002240,
-- PLANO-BRIZU R28), pela API de verdade: sessão authenticator com o papel e o
-- JWT de cada pessoa (por isso roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   equipe (dona pelo owner_id, admin, gerente, recepção): abre, inclui item,
--     remove item e cancela comanda ABERTA da própria loja;
--   ninguém cancela comanda já fechada (nem a recepção, nem a gestão);
--   profissional, cliente, usuário sem vínculo e dona de OUTRA loja: 42501 nas três;
--   anon: sem EXECUTE.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_gerente uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid(); v_cliente uuid := gen_random_uuid();
  v_solto uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_c uuid; v_i uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-acao-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recep, v_prof, v_cliente, v_solto, v_dona_b]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Ação A', 'prova-acao-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Ação B', 'prova-acao-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional'), (v_loja_b, v_dona_b, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, user_id)
  VALUES (v_loja, 'Cliente Prova', '+5511900000001', v_cliente);
  INSERT INTO ids VALUES ('dona', v_dona), ('admin', v_admin), ('gerente', v_gerente), ('recep', v_recep),
    ('prof', v_prof), ('cliente', v_cliente), ('solto', v_solto), ('dona_b', v_dona_b),
    ('loja', v_loja), ('loja_b', v_loja_b);
  -- alvos para quem NÃO pode: uma aberta com item, e uma fechada antiga
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at) VALUES (v_loja, 'open', 500, now())
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('alvo', v_c);
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_c, v_loja, 'other', 'alvo_item', 500, 1, 500) RETURNING id INTO v_i;
  INSERT INTO ids VALUES ('alvo_item', v_i);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 900, now() - interval '3 days')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_antiga', v_c);
  -- loja em modo SOMENTE LEITURA (suspensa; só vencida, encerraria o que existe: 20261124003389), com a
  -- mesma dona e a mesma recepção, uma comanda aberta e um item
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Ação RO', 'prova-acao-ro-' || replace(v_dona::text, '-', ''), now() - interval '60 days')
  RETURNING id INTO v_c; INSERT INTO ids VALUES ('loja_ro', v_c);
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_c;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_c, v_dona, 'owner'), (v_c, v_recep, 'reception')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at) VALUES (pg_temp.id('loja_ro'), 'open', 300, now())
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('alvo_ro', v_c);
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_c, pg_temp.id('loja_ro'), 'other', 'alvo_ro_item', 300, 1, 300) RETURNING id INTO v_i;
  INSERT INTO ids VALUES ('alvo_ro_item', v_i);
  SET LOCAL session_replication_role = origin;
END $$;

-- quem é equipe (is_shop_staff), conferido como supabase_admin
DO $$
BEGIN
  PERFORM pg_temp.confere(public.is_shop_staff(pg_temp.id('loja'), pg_temp.id('dona'))
    AND public.is_shop_staff(pg_temp.id('loja'), pg_temp.id('admin'))
    AND public.is_shop_staff(pg_temp.id('loja'), pg_temp.id('gerente'))
    AND public.is_shop_staff(pg_temp.id('loja'), pg_temp.id('recep')),
    'dona, admin, gerente e recepção deveriam ser equipe');
  PERFORM pg_temp.confere(NOT public.is_shop_staff(pg_temp.id('loja'), pg_temp.id('prof')),
    'o profissional NÃO deveria ser equipe');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.dz23_open_comanda(uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.dz23_cancel_comanda(uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.dz23_remove_comanda_item(uuid, uuid)', 'EXECUTE'),
    'anon executa uma das RPCs de escrita de comanda');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- a equipe: abre, inclui item, remove item, cancela a aberta; não cancela a fechada
DO $$
DECLARE q record; v_c record; v_item uuid; r record; v_status text; v_closed timestamptz;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('dona'), ('admin'), ('gerente'), ('recep')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    SELECT * INTO v_c FROM public.dz23_open_comanda(pg_temp.id('loja'));
    PERFORM pg_temp.confere(v_c.id IS NOT NULL AND v_c.status = 'open' AND v_c.opened_by = pg_temp.id(q.quem),
      q.quem || ': deveria abrir a comanda (aberta e em nome de quem abriu)');
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (v_c.id, pg_temp.id('loja'), 'other', 'item_' || q.quem, 700, 1, 700) RETURNING id INTO v_item;
    -- o gatilho do total soma o item (o "volta a 0" abaixo não é vazio)
    PERFORM pg_temp.confere((SELECT c.total_cents FROM public.comandas c WHERE c.id = v_c.id) = 700,
      q.quem || ': com o item de 700 o total da comanda deveria ser 700');
    SELECT * INTO r FROM public.dz23_remove_comanda_item(pg_temp.id('loja'), v_item);
    PERFORM pg_temp.confere(r.ok AND r.total_cents = 0, q.quem || ': deveria remover o item (total volta a 0), veio '
      || coalesce(r.reason, 'ok') || '/' || r.total_cents);
    SELECT * INTO r FROM public.dz23_cancel_comanda(pg_temp.id('loja'), v_c.id);
    PERFORM pg_temp.confere(r.ok, q.quem || ': deveria cancelar a comanda aberta: ' || coalesce(r.reason, '?'));
    SELECT c.status, c.closed_at INTO v_status, v_closed FROM public.comandas c WHERE c.id = v_c.id;
    PERFORM pg_temp.confere(v_status = 'canceled' AND v_closed IS NOT NULL,
      q.quem || ': a cancelada deveria continuar visível, com closed_at (status ' || coalesce(v_status, 'invisível') || ')');
    -- comanda já fechada (de 3 dias atrás): ninguém cancela
    SELECT * INTO r FROM public.dz23_cancel_comanda(pg_temp.id('loja'), pg_temp.id('fechada_antiga'));
    PERFORM pg_temp.confere(NOT r.ok AND r.reason = 'comanda_nao_esta_aberta',
      q.quem || ': não deveria cancelar a comanda fechada antiga, veio ' || coalesce(r.reason, 'ok'));
    RESET ROLE;
  END LOOP;
END $$;

-- quem não é equipe: 42501 nas três, e nada muda
DO $$
DECLARE q record; v_c record; r record;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('prof'), ('cliente'), ('solto'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO v_c FROM public.dz23_open_comanda(pg_temp.id('loja'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % abriu comanda na loja A', q.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO r FROM public.dz23_remove_comanda_item(pg_temp.id('loja'), pg_temp.id('alvo_item'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % removeu item da loja A (%)', q.quem, r.ok;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO r FROM public.dz23_cancel_comanda(pg_temp.id('loja'), pg_temp.id('alvo'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % cancelou comanda da loja A (%)', q.quem, r.ok;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
    END;
  END LOOP;
END $$;

-- loja somente leitura: nem a dona nem a recepção abrem, cancelam ou tiram item
DO $$
DECLARE q record; v_c record; r record;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('dona'), ('recep')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO v_c FROM public.dz23_open_comanda(pg_temp.id('loja_ro'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % abriu comanda na loja somente leitura', q.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM = 'shop_is_read_only', q.quem || ': abrir deveria dizer shop_is_read_only, disse ' || SQLERRM);
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO r FROM public.dz23_cancel_comanda(pg_temp.id('loja_ro'), pg_temp.id('alvo_ro'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % cancelou comanda na loja somente leitura (%)', q.quem, r.ok;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM = 'shop_is_read_only', q.quem || ': cancelar deveria dizer shop_is_read_only, disse ' || SQLERRM);
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT * INTO r FROM public.dz23_remove_comanda_item(pg_temp.id('loja_ro'), pg_temp.id('alvo_ro_item'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % tirou item na loja somente leitura (%)', q.quem, r.ok;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM = 'shop_is_read_only', q.quem || ': remover deveria dizer shop_is_read_only, disse ' || SQLERRM);
    END;
  END LOOP;
END $$;

RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  -- a loja somente leitura ficou como estava
  PERFORM pg_temp.confere(
    (SELECT c.status FROM public.comandas c WHERE c.id = pg_temp.id('alvo_ro')) = 'open'
    AND (SELECT count(*) FROM public.comanda_items i WHERE i.id = pg_temp.id('alvo_ro_item')) = 1
    AND (SELECT count(*) FROM public.comandas c WHERE c.shop_id = pg_temp.id('loja_ro')) = 1,
    'a loja somente leitura mudou (comanda cancelada, item tirado ou comanda aberta)');
  PERFORM pg_temp.confere(
    (SELECT c.status FROM public.comandas c WHERE c.id = pg_temp.id('alvo')) = 'open'
    AND (SELECT count(*) FROM public.comanda_items i WHERE i.id = pg_temp.id('alvo_item')) = 1
    AND (SELECT count(*) FROM public.comandas c WHERE c.shop_id = pg_temp.id('loja') AND c.status = 'open') = 1,
    'quem não é equipe mudou alguma coisa (alvo cancelado, item removido ou comanda aberta)');
END $$;

ROLLBACK;
