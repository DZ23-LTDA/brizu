-- Avisos de prazo dos Pedidos LGPD (20261124003507): quem recebe, quando, e uma vez só.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE TEMP TABLE saiu (ordem serial, id uuid, reserva uuid, nome text, email text, vencido boolean, loja text, fuso text, loja_id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO service_role;
GRANT INSERT ON saiu TO service_role;
GRANT USAGE ON SEQUENCE saiu_ordem_seq TO service_role;

-- como o servidor: reserva tudo o que há e devolve quem recebeu, em ordem alfabética
CREATE FUNCTION pg_temp.rodada(_entrega boolean) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v text;
BEGIN
  DELETE FROM saiu;
  SET LOCAL ROLE service_role;
  FOR i IN 1..50 LOOP
    SELECT * INTO r FROM public.lgpd_reservar_aviso_de_prazo();
    EXIT WHEN r.id IS NULL;
    INSERT INTO saiu (id, reserva, nome, email, vencido, loja, fuso, loja_id) VALUES (r.id, r.reserva, (SELECT nome FROM ids WHERE id = r.user_id), r.email, r.marco >= 2, r.loja, r.fuso, r.loja_id);
    -- o aviso abre no estabelecimento do pedido
    IF NOT EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = r.loja_id AND s.name = r.loja) THEN
      RAISE EXCEPTION 'FALHOU: o estabelecimento do aviso não é o do pedido';
    END IF;
    IF _entrega AND NOT public.lgpd_aviso_entregue(r.id, r.reserva, ARRAY['email']) THEN
      RAISE EXCEPTION 'FALHOU: a entrega não foi registrada';
    END IF;
  END LOOP;
  RESET ROLE;
  SELECT string_agg(nome, ',' ORDER BY nome) INTO v FROM saiu;
  RETURN COALESCE(v, 'ninguém');
END $f$;

-- 0. o horário: das 9h às 21h no relógio do estabelecimento
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('America/Sao_Paulo', '2026-12-16 11:59Z', false), ('America/Sao_Paulo', '2026-12-16 12:00Z', true),
    ('America/Sao_Paulo', '2026-12-16 23:59Z', true), ('America/Sao_Paulo', '2026-12-17 00:00Z', false),
    ('America/Manaus', '2026-12-16 12:59Z', false), ('America/Manaus', '2026-12-16 13:00Z', true),
    ('America/Manaus', '2026-12-17 00:59Z', true), ('America/Manaus', '2026-12-17 01:00Z', false),
    ('America/Rio_Branco', '2026-12-16 13:59Z', false), ('America/Rio_Branco', '2026-12-16 14:00Z', true),
    ('America/Rio_Branco', '2026-12-17 01:59Z', true), ('America/Rio_Branco', '2026-12-17 02:00Z', false)) t(fuso, quando, esperado)
  LOOP
    PERFORM pg_temp.confere(private.lgpd_hora_de_avisar(r.fuso, r.quando::timestamptz) = r.esperado, 'horário: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_function_privilege('service_role', 'private.lgpd_hora_de_avisar(text, timestamptz)', 'EXECUTE'), 'o horário é executado de fora');
END $$;

-- a prova roda a qualquer hora: daqui em diante "é hora" nos fusos que ela disser. Desfeito no fim, com o resto
CREATE OR REPLACE FUNCTION private.lgpd_hora_de_avisar(_fuso text, _agora timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO '' AS $f$ SELECT _fuso = ANY (string_to_array(current_setting('prova.e_hora_em'), ',')) $f$;
SET LOCAL prova.e_hora_em = 'America/Sao_Paulo';

DO $$
DECLARE v_loja uuid; v_outra uuid; v_id uuid; x text;
BEGIN
  -- só os pedidos daqui contam
  SET LOCAL session_replication_role = replica;
  UPDATE public.lgpd_pedidos_titular SET client_id = NULL WHERE status = 'aberto';
  FOREACH x IN ARRAY ARRAY['administracao', 'bloqueada', 'de_fora', 'dona', 'estranho', 'ex_membro', 'excluida', 'gerencia', 'profissional', 'recepcao', 'socia'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_id, 'prova-3507-' || x || '@teste.invalid', now());
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  UPDATE auth.users SET banned_until = now() + interval '1 year' WHERE id = pg_temp.id('bloqueada');
  UPDATE auth.users SET deleted_at = now() WHERE id = pg_temp.id('excluida');
  -- suspenso e com o plano vencido: continua recebendo
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, suspensa_em)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3507', 'prova-3507', now() - interval '90 days', now()) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('administracao'), 'admin'),
    (v_loja, pg_temp.id('bloqueada'), 'admin'), (v_loja, pg_temp.id('excluida'), 'admin'), (v_loja, pg_temp.id('gerencia'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'), (v_loja, pg_temp.id('ex_membro'), 'owner');
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('ex_membro');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova 3507 B', 'prova-3507-b') RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_outra, pg_temp.id('de_fora'), 'admin');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'SEGREDO', '11977773507') RETURNING id INTO v_id;
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem)
  VALUES (v_loja, 'Prova 3507', v_id, now() + interval '15 days', 'telefone') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('pedido', v_id);
  SET LOCAL session_replication_role = origin;
END $$;

DO $$
DECLARE f text; v text; r record; e record;
BEGIN
  -- 1. só o servidor executa, e nem ele lê a tabela
  FOREACH f IN ARRAY ARRAY['public.lgpd_reservar_aviso_de_prazo()', 'public.lgpd_aviso_entregue(uuid, uuid, text[])'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure), f || ': SECURITY DEFINER e search_path');
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.lgpd_avisos_de_prazo', 'SELECT, INSERT, UPDATE, DELETE'), 'o servidor mexe na tabela');

  -- 2. chegou: gestão inteira, uma vez. Bloqueada, excluída, ex-sócia, recepção, profissional, estranho e gestão de outro lugar não recebem
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'administracao,dona,gerencia,socia', 'chegada: ' || v);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM saiu WHERE vencido OR email IS DISTINCT FROM 'prova-3507-' || nome || '@teste.invalid'
    OR loja <> 'Prova 3507' OR fuso <> 'America/Sao_Paulo'), 'chegada: endereço ou situação errada');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'ninguém', 'chegada repetida: ' || v);
  UPDATE private.lgpd_avisos_de_prazo SET proxima_em = now();
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'ninguém', 'o entregue saiu de novo depois da espera: ' || v);

  -- 3. faltando 5 dias no calendário de lá, a qualquer hora do dia: sem a gerência
  UPDATE public.lgpd_pedidos_titular SET prazo_em = (((now() AT TIME ZONE 'America/Sao_Paulo')::date + 6)::timestamp AT TIME ZONE 'America/Sao_Paulo') WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'ninguém', 'antes dos 5 dias: ' || v);
  UPDATE public.lgpd_pedidos_titular SET prazo_em = (((now() AT TIME ZONE 'America/Sao_Paulo')::date + 6)::timestamp AT TIME ZONE 'America/Sao_Paulo') - interval '1 minute' WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'administracao,dona,socia', 'faltam 5 dias: ' || v);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM saiu WHERE vencido), 'faltam 5 dias saiu como vencido');

  -- 4. venceu, e de novo só depois de 7 dias
  UPDATE public.lgpd_pedidos_titular SET prazo_em = now() WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'administracao,dona,socia', 'venceu: ' || v);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM saiu WHERE NOT vencido), 'venceu saiu como se houvesse prazo');
  UPDATE public.lgpd_pedidos_titular SET prazo_em = now() - interval '6 days 23 hours' WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'ninguém', 'antes de uma semana vencido: ' || v);

  -- 5. sem entrega: fica reservado, volta depois da espera, e a espera dobra
  UPDATE public.lgpd_pedidos_titular SET prazo_em = now() - interval '7 days' WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(false);
  PERFORM pg_temp.confere(v = 'administracao,dona,socia', 'uma semana vencido: ' || v);
  SELECT * INTO e FROM saiu WHERE nome = 'dona';
  v := pg_temp.rodada(false);
  PERFORM pg_temp.confere(v = 'ninguém', 'reservado saiu de novo: ' || v);
  UPDATE private.lgpd_avisos_de_prazo SET proxima_em = now() WHERE user_id = pg_temp.id('dona') AND entregue_em IS NULL;
  v := pg_temp.rodada(false);
  PERFORM pg_temp.confere(v = 'dona', 'nova tentativa: ' || v);
  SELECT a.tentativas, a.proxima_em - now() AS espera INTO r FROM private.lgpd_avisos_de_prazo a WHERE a.id = e.id;
  PERFORM pg_temp.confere(r.tentativas = 2 AND r.espera = interval '20 minutes', 'a espera não dobrou: ' || r::text);
  UPDATE private.lgpd_avisos_de_prazo SET proxima_em = now(), tentativas = 500 WHERE id = e.id;
  PERFORM pg_temp.rodada(false);
  PERFORM pg_temp.confere((SELECT a.proxima_em - now() = interval '1 day' FROM private.lgpd_avisos_de_prazo a WHERE a.id = e.id), 'a espera passou de um dia');

  -- 6. a reserva antiga não registra entrega, e entrega sem canal é recusada
  PERFORM pg_temp.confere(NOT public.lgpd_aviso_entregue(e.id, e.reserva, ARRAY['email']), 'a reserva antiga valeu');
  BEGIN
    PERFORM public.lgpd_aviso_entregue(e.id, (SELECT reserva FROM saiu WHERE nome = 'dona'), '{}');
    RAISE EXCEPTION 'FALHOU: entrega sem canal';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.lgpd_aviso_entregue(e.id, (SELECT reserva FROM saiu WHERE nome = 'dona'), ARRAY['email', 'sms']);
    RAISE EXCEPTION 'FALHOU: entrega por canal que não existe';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM pg_temp.confere((SELECT a.entregue_em IS NULL FROM private.lgpd_avisos_de_prazo a WHERE a.id = e.id), 'entrega recusada ficou registrada');

  -- 7. conta do WhatsApp e e-mail por confirmar: só no aparelho
  UPDATE auth.users SET email = 'wa_5511977773507@dz23.local' WHERE id = pg_temp.id('dona');
  UPDATE auth.users SET email_confirmed_at = NULL WHERE id = pg_temp.id('socia');
  UPDATE public.lgpd_pedidos_titular SET prazo_em = now() - interval '14 days' WHERE id = pg_temp.id('pedido');
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'administracao,dona,socia', 'duas semanas vencido: ' || v);
  PERFORM pg_temp.confere((SELECT count(email) = 1 FROM saiu), 'endereço que não recebe foi usado');

  -- 8. respondido no meio: nada mais sai
  UPDATE public.lgpd_pedidos_titular SET prazo_em = now() - interval '21 days' WHERE id = pg_temp.id('pedido');
  SET LOCAL session_replication_role = replica;
  UPDATE public.lgpd_pedidos_titular SET status = 'cancelado', respondido_em = now() WHERE id = pg_temp.id('pedido');
  SET LOCAL session_replication_role = origin;
  v := pg_temp.rodada(true);
  PERFORM pg_temp.confere(v = 'ninguém', 'pedido respondido: ' || v);
END $$;

-- 8b. a mesma pessoa com estabelecimentos em fusos diferentes: cada aviso pela loja dele
DO $$
DECLARE v_loja uuid; v_ficha uuid; v text; r record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOR r IN SELECT * FROM (VALUES
    ('Respondeu Rio Branco', 'America/Rio_Branco', 1302603), -- o que ele disse vale mais que o município
    ('Fica em Manaus', NULL, 1302603),
    ('Sem município', NULL, NULL)) t(nome, escolhido, ibge)
  LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, fuso_escolhido, codigo_ibge)
    VALUES (ARRAY['barbearia'], pg_temp.id('estranho'), r.nome, 'prova-3507-' || md5(r.nome), r.escolhido, r.ibge) RETURNING id INTO v_loja;
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'SEGREDO', '11977773508') RETURNING id INTO v_ficha;
    INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem)
    VALUES (v_loja, r.nome, v_ficha, now() + interval '15 days', 'telefone');
  END LOOP;
  SET LOCAL session_replication_role = origin;
  FOR r IN SELECT * FROM (VALUES
    ('America/Noronha', NULL), ('America/Rio_Branco', 'Respondeu Rio Branco'), ('America/Manaus', 'Fica em Manaus'),
    ('America/Sao_Paulo', 'Sem município')) t(fuso, esperado)
  LOOP
    PERFORM set_config('prova.e_hora_em', r.fuso, true);
    PERFORM pg_temp.rodada(true);
    SELECT string_agg(s.loja, ',') INTO v FROM saiu s;
    PERFORM pg_temp.confere(v IS NOT DISTINCT FROM r.esperado, 'hora de ' || r.fuso || ': ' || COALESCE(v, 'nenhum'));
    PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM saiu s WHERE s.fuso <> r.fuso), 'fuso errado em ' || r.fuso);
  END LOOP;
END $$;

-- 9. a plataforma vê o último aviso, e null quando nenhum foi entregue
DO $$
DECLARE v_id uuid := gen_random_uuid(); r jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_id, 'prova-3507-plataforma@teste.invalid');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_id, 'super_admin');
  UPDATE public.lgpd_pedidos_titular SET status = 'aberto', respondido_em = NULL WHERE id = pg_temp.id('pedido');
  SET LOCAL session_replication_role = origin;
  SELECT x INTO r FROM jsonb_array_elements(public.lgpd_listar_pedidos_plataforma(v_id)->'pedidos') x WHERE x->>'id' = pg_temp.id('pedido')::text;
  PERFORM pg_temp.confere((r->>'ultimo_aviso_em')::timestamptz = now(), 'último aviso: ' || COALESCE(r::text, 'nulo'));
  UPDATE private.lgpd_avisos_de_prazo SET entregue_em = NULL, canais = '{}';
  SELECT x INTO r FROM jsonb_array_elements(public.lgpd_listar_pedidos_plataforma(v_id)->'pedidos') x WHERE x->>'id' = pg_temp.id('pedido')::text;
  PERFORM pg_temp.confere(r ? 'ultimo_aviso_em' AND r->>'ultimo_aviso_em' IS NULL, 'sem entrega: ' || COALESCE(r::text, 'nulo'));

  -- 10. o registro cai com a conta e com o pedido
  DELETE FROM private.lgpd_avisos_de_prazo WHERE user_id <> pg_temp.id('gerencia');
  PERFORM pg_temp.confere((SELECT count(*) = 1 FROM private.lgpd_avisos_de_prazo), 'preparo da cascata');
  DELETE FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pedido');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_avisos_de_prazo), 'o aviso ficou sem o pedido');
END $$;

ROLLBACK;
