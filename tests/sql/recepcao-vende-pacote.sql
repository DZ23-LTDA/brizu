-- Prova da 20261124003475: a recepção vende pacote pelo preço do catálogo.
--   P  nove papéis, um a um, em cada função, e em conexão nova;
--   A  a recepção vende: receita com ela como autora; preço diferente, sem preço e cortesia recusam sem gravar;
--      o preço que mudou no meio recusa; dinheiro só com caixa aberto; dois cliques, uma venda;
--   B  chave desligada: a recepção não vende, a repetição da venda que entrou ainda é dita, a gestão continua;
--      e a recepção continua sem cancelar;
--   C  a tela recebe só o que a pessoa pode vender, com o nome do que saiu do catálogo; outro estabelecimento fica de fora.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- tem de ser a primeira prova: depois do primeiro set_config a configuração existe, vazia
DO $$
DECLARE v_sql text; x constant uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  FOREACH v_sql IN ARRAY ARRAY[format('SELECT public.brizu_venda_de_pacotes(%L)', x),
    format('SELECT public.brizu_definir_recepcao_vende_pacote(%L, true)', x),
    format('SELECT * FROM public.brizu_vender_pacote(%L, %L, %L, ''pix'', %L, 100)', x, x, x, x)] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('conta'), ('estranho'),
  ('ex'), ('loja'), ('outra'), ('cli'), ('pkg'), ('gratis'), ('fora'), ('alheio');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda _sql com a sessão de _quem; devolve o texto do resultado ou a recusa
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  BEGIN
    -- como a API: numa sessão do banco, o plano bloqueado não bloqueia
    SET SESSION AUTHORIZATION authenticator;
    SET LOCAL ROLE authenticated;
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
-- 'ok', 'repetida', o código da recusa ou o texto da exceção
CREATE FUNCTION pg_temp.vender(_quem text, _pacote text, _preco integer, _forma text DEFAULT 'pix', _pedido uuid DEFAULT gen_random_uuid())
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT CASE WHEN v.ja_vendido THEN ''repetida'' WHEN v.ok THEN ''ok'' ELSE v.erro END FROM public.brizu_vender_pacote(%L, %L, %L, %L, %L, %L) v',
    pg_temp.id('loja'), pg_temp.id('cli'), pg_temp.id(_pacote), _forma, _pedido, _preco))
$f$;
CREATE FUNCTION pg_temp.vendidos() RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.client_packages WHERE shop_id = pg_temp.id('loja')
$f$;
CREATE FUNCTION pg_temp.tela(_quem text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_venda_de_pacotes(%L)::text', pg_temp.id('loja')))::jsonb
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3475-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, city, ramos)
  SELECT pg_temp.id(l), pg_temp.id(CASE l WHEN 'loja' THEN 'dona' ELSE 'estranho' END), 'Teste 3475', 'teste-3475-' || pg_temp.id(l),
         'America/Sao_Paulo', now() + interval '20 days', true, 'Prova', ARRAY['barbearia'] FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
  VALUES (pg_temp.id('cli'), pg_temp.id('loja'), 'Cliente', '11933334475', pg_temp.id('conta'));
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, price_cents, validity_days, active)
  VALUES (pg_temp.id('pkg'), pg_temp.id('loja'), 'Quatro cortes', 4, 20000, 90, true),
         (pg_temp.id('gratis'), pg_temp.id('loja'), 'Cortesia', 1, 0, 0, true),
         (pg_temp.id('fora'), pg_temp.id('loja'), 'Antigo', 2, 5000, 0, false),
         (pg_temp.id('alheio'), pg_temp.id('outra'), 'De outro', 2, 5000, 0, true);
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- P. 'dona' abriu o estabelecimento, 'owner' é a sócia, 'ex' já não é da equipe, 'conta' é a cliente
DO $$
DECLARE v_papel text; v_pode text; e text; j jsonb; v_antes bigint;
BEGIN
  FOR v_papel, v_pode IN VALUES ('dona', 'tudo'), ('owner', 'tudo'), ('admin', 'gestao'), ('manager', 'gestao'),
    ('reception', 'catalogo'), ('professional', 'nada'), ('conta', 'nada'), ('estranho', 'nada'), ('ex', 'nada') LOOP
    v_antes := pg_temp.vendidos();
    e := pg_temp.vender(v_papel, 'pkg', 20000);
    PERFORM pg_temp.confere(e = CASE WHEN v_pode = 'nada' THEN 'forbidden' ELSE 'ok' END, format('P: %s pelo catálogo: %s', v_papel, e));
    e := pg_temp.vender(v_papel, 'pkg', 15000);
    PERFORM pg_temp.confere(e = CASE v_pode WHEN 'nada' THEN 'forbidden' WHEN 'catalogo' THEN 'preco_so_da_gestao' ELSE 'ok' END,
      format('P: %s com outro preço: %s', v_papel, e));
    e := pg_temp.vender(v_papel, 'gratis', 0);
    PERFORM pg_temp.confere(e = CASE v_pode WHEN 'nada' THEN 'forbidden' WHEN 'catalogo' THEN 'cortesia_so_da_gestao' ELSE 'ok' END,
      format('P: %s com cortesia: %s', v_papel, e));
    PERFORM pg_temp.confere(pg_temp.vendidos() - v_antes = CASE v_pode WHEN 'nada' THEN 0 WHEN 'catalogo' THEN 1 ELSE 3 END,
      format('P: %s gravou %s pacotes', v_papel, pg_temp.vendidos() - v_antes));

    e := pg_temp.como(v_papel, format('SELECT public.brizu_definir_recepcao_vende_pacote(%L, true)::text', pg_temp.id('loja')));
    PERFORM pg_temp.confere(e = CASE v_pode WHEN 'tudo' THEN 'true' ELSE 'forbidden' END, format('P: %s mudou a chave: %s', v_papel, e));

    IF v_pode = 'nada' THEN
      PERFORM pg_temp.confere(pg_temp.como(v_papel, format('SELECT public.brizu_venda_de_pacotes(%L)::text', pg_temp.id('loja'))) = 'forbidden',
        format('P: %s leu a tela', v_papel));
    ELSE
      j := pg_temp.tela(v_papel);
      PERFORM pg_temp.confere(j @> jsonb_build_object('recepcao_vende', true, 'pode_vender', true, 'pode_mudar', v_pode = 'tudo',
        'preco_livre', v_pode <> 'catalogo'), format('P: %s na tela: %s', v_papel, j));
    END IF;
  END LOOP;
  PERFORM pg_temp.confere(NOT has_function_privilege(r, f, 'EXECUTE'), format('P: %s executa %s', r, f))
    FROM unnest(ARRAY['anon', 'service_role']) r,
         unnest(ARRAY['public.brizu_venda_de_pacotes(uuid)', 'public.brizu_definir_recepcao_vende_pacote(uuid, boolean)']) f;
  PERFORM pg_temp.confere(NOT has_column_privilege('authenticated', 'public.shops', 'recepcao_vende_pacote', 'UPDATE'), 'P: a API grava a chave');
END $$;

-- A
DO $$
DECLARE v_pedido constant uuid := gen_random_uuid(); v_antes bigint; e text;
BEGIN
  e := pg_temp.vender('reception', 'pkg', 20000, 'pix', v_pedido);
  PERFORM pg_temp.confere(e = 'ok' AND EXISTS (
    SELECT 1 FROM public.client_packages cp JOIN public.finance_entries fe ON fe.client_package_id = cp.id AND fe.kind = 'income'
     WHERE cp.pedido_id = v_pedido AND cp.price_paid_cents = 20000 AND cp.total_sessions = 4
       AND cp.expires_at BETWEEN now() + interval '89 days' AND now() + interval '91 days'
       AND fe.amount_cents = 20000 AND fe.created_by = pg_temp.id('reception')), 'A: a venda da recepção: ' || e);
  v_antes := pg_temp.vendidos();
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 20000, 'pix', v_pedido) = 'repetida', 'A: dois cliques');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', NULL) = 'preco_so_da_gestao', 'A: vendeu sem dizer o preço que viu');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 0) = 'preco_so_da_gestao', 'A: vendeu de graça');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'gratis', 100) = 'cortesia_so_da_gestao', 'A: pôs preço na cortesia');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'fora', 5000) = 'pacote_indisponivel', 'A: vendeu o que saiu do catálogo');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'alheio', 5000) = 'pacote_indisponivel', 'A: vendeu o de outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 20000, 'cash') = 'caixa_fechado', 'A: vendeu em dinheiro sem caixa');
  UPDATE public.service_packages SET price_cents = 25000 WHERE id = pg_temp.id('pkg');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 20000) = 'preco_so_da_gestao', 'A: vendeu pelo preço de antes');
  PERFORM pg_temp.confere(pg_temp.vendidos() = v_antes, 'A: uma recusa gravou pacote');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 25000) = 'ok', 'A: não vendeu pelo preço novo');

  -- B
  PERFORM pg_temp.como('owner', format('SELECT public.brizu_definir_recepcao_vende_pacote(%L, false)::text', pg_temp.id('loja')));
  v_antes := pg_temp.vendidos();
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 25000) = 'recepcao_nao_vende', 'B: desligada, a recepção vendeu');
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 20000, 'pix', v_pedido) = 'repetida', 'B: a venda que entrou não foi dita');
  PERFORM pg_temp.confere(pg_temp.vendidos() = v_antes AND pg_temp.vender('manager', 'pkg', 100) = 'ok', 'B: a gestão parou de vender');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.tela('reception') -> 'pacotes') p WHERE (p ->> 'a_venda')::boolean)
    AND pg_temp.tela('reception') @> '{"pode_vender": false, "recepcao_vende": false}', 'B: a tela oferece vender');
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_definir_recepcao_vende_pacote(%L, true)::text', pg_temp.id('loja')));

  -- cancelar continua fora: a política não acha a linha
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id('reception'), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE public.client_packages SET status = 'canceled';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.client_packages WHERE shop_id = pg_temp.id('loja') AND status = 'canceled'),
    'B: a recepção cancelou');

  -- bloqueado pela plataforma: ninguém vende nem muda a chave
  INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, reason, granted_by)
  VALUES (pg_temp.id('loja'), 'free', 'manual', 'block', 'prova 3475', pg_temp.id('estranho'));
  PERFORM pg_temp.confere(pg_temp.vender('reception', 'pkg', 25000) = 'read_only', 'B: vendeu bloqueado');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_definir_recepcao_vende_pacote(%L, false)::text', pg_temp.id('loja')))
    = 'shop_read_only', 'B: mudou a chave bloqueado');
END $$;

-- C
DO $$
DECLARE v_vendaveis text; j jsonb;
BEGIN
  j := pg_temp.tela('reception');
  SELECT string_agg(p ->> 'name', ',' ORDER BY p ->> 'name') INTO v_vendaveis FROM jsonb_array_elements(j -> 'pacotes') p WHERE (p ->> 'a_venda')::boolean;
  PERFORM pg_temp.confere(v_vendaveis = 'Quatro cortes', 'C: a recepção vê à venda: ' || coalesce(v_vendaveis, 'nada'));
  PERFORM pg_temp.confere(jsonb_array_length(j -> 'pacotes') = 2 AND j::text NOT LIKE '%Antigo%' AND j::text NOT LIKE '%De outro%', 'C: o catálogo: ' || j::text);
  PERFORM pg_temp.confere(pg_temp.tela('manager')::text LIKE '%Antigo%', 'C: a gerência não vê o que saiu do catálogo');
  -- o que saiu do catálogo aparece para a recepção quando alguém já comprou
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions) VALUES (pg_temp.id('loja'), pg_temp.id('cli'), pg_temp.id('fora'), 2);
  PERFORM pg_temp.confere(pg_temp.tela('reception')::text LIKE '%Antigo%', 'C: a recepção não acha o pacote que já foi vendido');
  SELECT string_agg(p ->> 'name', ',' ORDER BY p ->> 'name') INTO v_vendaveis
    FROM jsonb_array_elements(pg_temp.tela('manager') -> 'pacotes') p WHERE (p ->> 'a_venda')::boolean;
  PERFORM pg_temp.confere(v_vendaveis = 'Cortesia,Quatro cortes', 'C: a gerência vê à venda: ' || coalesce(v_vendaveis, 'nada'));
END $$;

ROLLBACK;
