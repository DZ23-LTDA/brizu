-- Pedidos do titular às lojas (LGPD fase 2, F2, migração 20261124002610).
-- Roda como supabase_admin (scripts/test-db-local.mjs); as funções são
-- chamadas com o papel service_role, o único que as executa.
--   T (titular): fichas na loja 1 (auth_user_id) e na loja 2 (user_id);
--   P (outra pessoa): ficha na loja 1; T não pede pela ficha de P;
--   G1 (gerente da loja 1, membro 'manager'), D1 (dona da loja 1, owner_id),
--   R1 (recepção da loja 1), G2 (gerente da loja 2), S (super_admin);
--   um aberto por ficha; repetir devolve o mesmo; cancelar só o titular;
--   recusar só quem gerencia a loja DO PEDIDO, com motivo de 10 a 500;
--   listas da loja e da plataforma com isolamento e sem conteúdo da ficha;
--   limite de 10 pedidos novos por titular em 24 h; registro sem conteúdo;
--   exportação traz "pedidos_lgpd"; ACL: só service_role.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- executa como o servidor (service_role); devolve o resultado em texto ou o SQLSTATE:mensagem
CREATE FUNCTION pg_temp.srv(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  BEGIN
    EXECUTE _sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

DO $$
DECLARE
  v_t uuid := gen_random_uuid(); v_p uuid := gen_random_uuid(); v_g1 uuid := gen_random_uuid();
  v_d1 uuid := gen_random_uuid(); v_r1 uuid := gen_random_uuid(); v_g2 uuid := gen_random_uuid();
  v_s uuid := gen_random_uuid();
  v_l1 uuid; v_l2 uuid; v_ft1 uuid; v_ft2 uuid; v_fp uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-lgpd-pedidos-' || u || '@teste.invalid' FROM unnest(ARRAY[v_t, v_p, v_g1, v_d1, v_r1, v_g2, v_s]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_d1, 'Prova Pedidos Loja Um', 'prova-pedidos-um-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l1;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova Pedidos Loja Dois', 'prova-pedidos-dois-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_l1, v_g1, 'manager'), (v_l1, v_r1, 'reception'), (v_l2, v_g2, 'manager');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_s, 'super_admin');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, notes)
  VALUES (v_l1, 'Titular Um', '11977770001', v_t, 'SEGREDO-NOTA') RETURNING id INTO v_ft1;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_l2, 'Titular Dois', '11977770002', v_t) RETURNING id INTO v_ft2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_l1, 'PESSOA-ALHEIA', '11977779999', v_p) RETURNING id INTO v_fp;
  INSERT INTO ids VALUES ('t', v_t), ('p', v_p), ('g1', v_g1), ('d1', v_d1), ('r1', v_r1), ('g2', v_g2), ('s', v_s),
    ('l1', v_l1), ('l2', v_l2), ('ft1', v_ft1), ('ft2', v_ft2), ('fp', v_fp);
  SET LOCAL session_replication_role = origin;
END $$;

-- ACL: só service_role, tabela fechada para a API
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_pedir_exclusao_na_loja(uuid, uuid, text)', 'public.lgpd_cancelar_pedido(uuid, uuid)',
    'public.lgpd_recusar_pedido(uuid, uuid, text)', 'public.lgpd_meus_pedidos(uuid)',
    'public.lgpd_listar_pedidos_da_loja(uuid, uuid)', 'public.lgpd_listar_pedidos_plataforma(uuid)']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure),
      f || ' sem SECURITY DEFINER ou com search_path aberto');
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.lgpd_pedidos_titular', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.lgpd_pedidos_titular', 'INSERT')
    AND NOT has_table_privilege('anon', 'public.lgpd_pedidos_titular', 'SELECT'), 'a API lê ou grava a tabela de pedidos');
  PERFORM pg_temp.confere((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.lgpd_pedidos_titular'::regclass), 'tabela sem RLS');
END $$;

-- pedir
DO $$
DECLARE r jsonb; v text; v_id uuid;
BEGIN
  v := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('fp')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501:ficha_nao_e_do_titular%', 'titular pediu pela ficha de outra pessoa: ' || v);
  r := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('ft1')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'criado'
    AND (r->>'prazo_em')::timestamptz BETWEEN now() + interval '15 days' - interval '1 minute' AND now() + interval '15 days' + interval '1 minute',
    'pedido não criado com prazo de 15 dias: ' || r::text);
  v_id := (r->>'id')::uuid;
  INSERT INTO ids VALUES ('ped1', v_id);
  r := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('ft1')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'ja_aberto' AND NOT r ? 'id'
    AND (r->>'prazo_em')::timestamptz = (SELECT prazo_em FROM public.lgpd_pedidos_titular WHERE id = v_id),
    'repetir abriu outro pedido ou expôs o id: ' || r::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('ft1')) = 1, 'dois pedidos na mesma ficha');
  r := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('ft2')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'criado', 'pedido na loja 2: ' || r::text);
  INSERT INTO ids VALUES ('ped2', (r->>'id')::uuid);
  -- dois abertos na mesma ficha: o índice recusa até uma escrita direta
  BEGIN
    INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em)
    VALUES (pg_temp.id('t'), pg_temp.id('l1'), 'x', pg_temp.id('ft1'), now() + interval '15 days');
    v := 'passou';
  EXCEPTION WHEN unique_violation THEN v := 'recusou'; END;
  PERFORM pg_temp.confere(v = 'recusou', 'índice de um aberto por ficha não segurou');
END $$;

-- meus pedidos: cada loja onde o titular tem ficha, com o último pedido
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('t')))::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r) = 2
    AND (SELECT bool_and(jsonb_array_length(x->'pedidos') = 1 AND x->'pedidos'->0->>'situacao' = 'aberto') FROM jsonb_array_elements(r) x), 'meus pedidos: ' || r::text);
  PERFORM pg_temp.confere(position('PESSOA-ALHEIA' IN r::text) = 0 AND position('SEGREDO' IN r::text) = 0, 'meus pedidos vaza dado');
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('p')))::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r) = 1 AND jsonb_array_length(r->0->'pedidos') = 0, 'P vê pedido que não fez: ' || r::text);
END $$;

-- listas: loja e plataforma
DO $$
DECLARE r jsonb; v text;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('g1'), pg_temp.id('l1')))::jsonb;
  PERFORM pg_temp.confere((r->>'total')::int = 1, 'total da loja: ' || r::text);
  r := r->'pedidos';
  PERFORM pg_temp.confere(jsonb_array_length(r) = 1 AND (r->0->>'id')::uuid = pg_temp.id('ped1') AND r->0->>'cliente' = 'Titular Um',
    'lista da loja 1 para a gerente: ' || r::text);
  PERFORM pg_temp.confere(position('SEGREDO' IN r::text) = 0, 'lista da loja vaza nota interna');
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('d1'), pg_temp.id('l1')))::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r->'pedidos') = 1, 'a dona (owner_id) não vê os pedidos da loja');
  v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('r1'), pg_temp.id('l1')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'recepção vê os pedidos: ' || left(v, 100));
  v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('g2'), pg_temp.id('l1')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'gerente da loja 2 vê os pedidos da loja 1: ' || left(v, 100));
  v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('g1')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501:so_super_admin%', 'gerente vê a lista da plataforma: ' || left(v, 100));
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('s')))::jsonb;
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(r->'pedidos') x
                            WHERE (x->>'id')::uuid IN (pg_temp.id('ped1'), pg_temp.id('ped2'))) = 2
    AND (r->>'abertos')::int >= 2, 'plataforma não vê os pedidos abertos: ' || left(r::text, 300));
  PERFORM pg_temp.confere(position('Titular' IN r::text) = 0 AND position('11977770001' IN r::text) = 0,
    'lista da plataforma traz dado da ficha');
  -- atrasado e vencido pela idade
  UPDATE public.lgpd_pedidos_titular SET criado_em = now() - interval '16 days', prazo_em = now() - interval '1 day'
   WHERE id = pg_temp.id('ped2');
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('s')))::jsonb;
  PERFORM pg_temp.confere((SELECT bool_and(NOT (x->>'atrasado')::boolean AND (x->>'vencido')::boolean) FROM jsonb_array_elements(r->'pedidos') x
                            WHERE (x->>'id')::uuid = pg_temp.id('ped2'))
    AND (SELECT NOT (x->>'atrasado')::boolean AND NOT (x->>'vencido')::boolean FROM jsonb_array_elements(r->'pedidos') x
          WHERE (x->>'id')::uuid = pg_temp.id('ped1'))
    AND (r->>'vencidos')::int >= 1,
    'atrasado/vencido errados: ' || left(r::text, 300));
  -- a ordem da plataforma põe o mais antigo (o vencido) antes
  PERFORM pg_temp.confere(
    (SELECT array_position(array_agg((x->>'id')::uuid), pg_temp.id('ped2')) < array_position(array_agg((x->>'id')::uuid), pg_temp.id('ped1'))
       FROM jsonb_array_elements(r->'pedidos') x),
    'plataforma não mostra o mais antigo primeiro');
END $$;

-- recusar e cancelar
DO $$
DECLARE v text; m text;
BEGIN
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('g2'), pg_temp.id('ped1'), 'Motivo valido da loja dois'));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'gerente de outra loja recusou: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('r1'), pg_temp.id('ped1'), 'Motivo valido da recepcao'));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'recepção recusou: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('g1'), pg_temp.id('ped1'), '   curto   '));
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:motivo_invalido%', 'recusa sem motivo suficiente: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', pg_temp.id('p'), pg_temp.id('ped1')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'outra pessoa cancelou o pedido de T: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('g1'), pg_temp.id('ped1'),
                          'Guardamos por obrigação fiscal os registros de venda'));
  PERFORM pg_temp.confere(v = 'recusado', 'gerente da loja não recusou: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('d1'), pg_temp.id('ped1'), 'Segunda recusa da dona'));
  PERFORM pg_temp.confere(v = 'ja_respondido', 'recusar de novo não avisou que já estava respondido: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', pg_temp.id('t'), pg_temp.id('ped1')));
  PERFORM pg_temp.confere(v = 'recusado', 'cancelou pedido já recusado: ' || v);
  PERFORM pg_temp.confere((SELECT motivo_recusa = 'Guardamos por obrigação fiscal os registros de venda' AND respondido_por = pg_temp.id('g1')
                             FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('ped1')), 'recusa não gravou motivo e quem respondeu');
  v := pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', pg_temp.id('t'), pg_temp.id('ped2')));
  PERFORM pg_temp.confere(v = 'cancelado', 'titular não cancelou: ' || v);
  -- depois de recusado, pode pedir de novo (o recusado fica uma hora antes,
  -- como seria em transações separadas)
  UPDATE public.lgpd_pedidos_titular SET criado_em = now() - interval '1 hour' WHERE id = pg_temp.id('ped1');
  v := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('ft1')));
  PERFORM pg_temp.confere((v::jsonb)->>'situacao' = 'criado', 'novo pedido depois da recusa: ' || v);
  -- o titular continua vendo a recusa anterior, com o motivo, abaixo do novo
  v := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('t')));
  PERFORM pg_temp.confere((SELECT jsonb_array_length(x->'pedidos') = 2
                                  AND x->'pedidos'->0->>'situacao' = 'aberto'
                                  AND x->'pedidos'->1->>'motivo_recusa' = 'Guardamos por obrigação fiscal os registros de venda'
                             FROM jsonb_array_elements(v::jsonb) x WHERE (x->>'ficha_id')::uuid = pg_temp.id('ft1')),
    'histórico do titular sem a recusa anterior: ' || v);
  -- registro sem conteúdo
  SELECT string_agg(action || coalesce(metadata::text, '') || coalesce(reason, ''), ' ') INTO m
    FROM public.platform_audit_log WHERE action LIKE 'lgpd.pedido.%' AND target_user_id = pg_temp.id('t');
  PERFORM pg_temp.confere(m LIKE '%lgpd.pedido.criado%' AND m LIKE '%lgpd.pedido.recusado%' AND m LIKE '%lgpd.pedido.cancelado%',
    'ações sem registro: ' || coalesce(m, 'nenhum'));
  PERFORM pg_temp.confere(position('obrigação fiscal' IN m) = 0 AND position('Titular' IN m) = 0, 'registro guarda conteúdo: ' || m);
END $$;

-- limite: 10 pedidos novos por titular em 24 h
DO $$
DECLARE v_c uuid; v_l uuid; r jsonb; i int;
BEGIN
  SET LOCAL session_replication_role = replica;
  -- uma ficha por pessoa em cada loja: cada ficha extra numa loja nova
  FOR i IN 1..9 LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
    VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova Pedidos Extra ' || i, 'prova-pedidos-extra-' || i || '-' || replace(pg_temp.id('t')::text, '-', ''),
            now() + interval '10 days') RETURNING id INTO v_l;
    INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
    VALUES (v_l, 'Ficha extra ' || i, '119777710' || lpad(i::text, 2, '0'), pg_temp.id('t')) RETURNING id INTO v_c;
    INSERT INTO ids VALUES ('extra' || i, v_c);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  -- nas últimas 24 h T tem 2 pedidos (ped1 e o novo; o ped2 foi envelhecido
  -- para 16 dias acima); mais 8 chega a 10
  FOR i IN 1..8 LOOP
    r := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('extra' || i)))::jsonb;
    PERFORM pg_temp.confere(r->>'situacao' = 'criado', 'pedido ' || i || ' antes do limite: ' || r::text);
  END LOOP;
  r := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('t'), pg_temp.id('extra9')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'limite', '11º pedido em 24 h não foi limitado: ' || r::text);
END $$;

-- o pedido sobrevive à exclusão da loja (prova de atendimento), com o nome dela
DO $$
DECLARE r jsonb;
BEGIN
  DELETE FROM public.shops WHERE id = pg_temp.id('l2');
  -- (o ped2 já estava cancelado; um aberto órfão da ficha apagada ainda pode ser
  -- encerrado por quem pediu)
  PERFORM pg_temp.confere((SELECT shop_id IS NULL AND loja_nome = 'Prova Pedidos Loja Dois'
                             FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('ped2')),
    'pedido sumiu ou perdeu o nome da loja com a exclusão da loja');
  r := pg_temp.srv(format('SELECT public.exportar_dados_do_titular(%L)::text', pg_temp.id('t')))::jsonb;
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(r->'arquivo'->'pedidos_lgpd') x
                            WHERE x->>'loja' = 'Prova Pedidos Loja Dois') = 1,
    'exportação perdeu o pedido da loja excluída');
  -- pedido aberto de loja excluída sai das contagens da plataforma (não há a quem cobrar)
  UPDATE public.lgpd_pedidos_titular SET status = 'aberto', respondido_em = NULL, respondido_por = NULL
   WHERE id = pg_temp.id('ped2');
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('s')))::jsonb;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'pedidos') x WHERE (x->>'id')::uuid = pg_temp.id('ped2')),
    'plataforma conta pedido de loja excluída');
  UPDATE public.lgpd_pedidos_titular SET status = 'cancelado', respondido_em = now() WHERE id = pg_temp.id('ped2');
  -- pedido aberto cuja ficha foi apagada: o titular continua vendo (pelo nome
  -- copiado da loja) e quem pediu ainda cancela; outra pessoa não
  UPDATE public.lgpd_pedidos_titular SET status = 'aberto', respondido_em = NULL, respondido_por = NULL
   WHERE id = pg_temp.id('ped2');
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('t')))::jsonb;
  PERFORM pg_temp.confere((SELECT x->'ficha_id' = 'null'::jsonb AND (x->>'sem_cadastro')::boolean
                                  AND x->'pedidos'->0->>'situacao' = 'aberto'
                                  AND (x->'pedidos'->0->>'id')::uuid = pg_temp.id('ped2')
                             FROM jsonb_array_elements(r) x WHERE x->>'loja' = 'Prova Pedidos Loja Dois'),
    'pedido sem ficha sumiu da tela do titular: ' || left(r::text, 400));
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('p')))::jsonb;
  PERFORM pg_temp.confere(position('Loja Dois' IN r::text) = 0, 'P vê o pedido sem ficha de T');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', pg_temp.id('p'), pg_temp.id('ped2'))) LIKE 'ERRO:42501%',
    'outra pessoa cancelou o pedido órfão');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', pg_temp.id('t'), pg_temp.id('ped2'))) = 'cancelado',
    'quem pediu não cancelou o pedido órfão');
END $$;

-- exportação traz os pedidos do titular, sem os de outra pessoa
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.srv(format('SELECT public.exportar_dados_do_titular(%L)::text', pg_temp.id('t')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'ok' AND jsonb_array_length(r->'arquivo'->'pedidos_lgpd') = 11
    AND r->'arquivo'->'sobre'->'secoes' ? 'pedidos_lgpd'
    AND (SELECT count(*) FROM jsonb_array_elements(r->'arquivo'->'pedidos_lgpd') x
          WHERE x->>'motivo_da_recusa' = 'Guardamos por obrigação fiscal os registros de venda') = 1,
    'exportação sem os pedidos: ' || left(coalesce(r->'arquivo'->>'pedidos_lgpd', r::text), 300));
  r := pg_temp.srv(format('SELECT public.exportar_dados_do_titular(%L)::text', pg_temp.id('p')))::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r->'arquivo'->'pedidos_lgpd') = 0, 'P recebe pedidos de T');
END $$;

-- ficha passada a outra conta (ou apagada) com pedido aberto: o pedido é
-- ENCERRADO; quem pediu continua vendo (encerrado); a nova conta não vê, não
-- cancela; a loja não o tem como aberto e a plataforma não o conta
DO $$
DECLARE r jsonb; v text; v_n uuid := gen_random_uuid(); v_aberto uuid; v_extra uuid;
BEGIN
  SELECT id INTO v_aberto FROM public.lgpd_pedidos_titular
   WHERE client_id = pg_temp.id('ft1') AND status = 'aberto';
  PERFORM pg_temp.confere(v_aberto IS NOT NULL, 'sem pedido aberto na ficha 1 para o teste');
  INSERT INTO auth.users (id, email) VALUES (v_n, 'prova-lgpd-pedidos-nova-' || v_n || '@teste.invalid');
  UPDATE public.clients SET auth_user_id = v_n WHERE id = pg_temp.id('ft1');
  PERFORM pg_temp.confere((SELECT status = 'encerrado' AND respondido_em IS NOT NULL
                             FROM public.lgpd_pedidos_titular WHERE id = v_aberto),
    'pedido aberto não foi encerrado quando a ficha passou a outra conta');
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('t')))::jsonb;
  PERFORM pg_temp.confere((SELECT (x->>'sem_cadastro')::boolean AND x->'pedidos'->0->>'situacao' = 'encerrado'
                             FROM jsonb_array_elements(r) x WHERE x->>'loja' = 'Prova Pedidos Loja Um'),
    'quem pediu perdeu o pedido quando a ficha mudou de dono: ' || left(r::text, 300));
  r := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', v_n))::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r) = 1 AND jsonb_array_length(r->0->'pedidos') = 0,
    'a nova conta da ficha vê o pedido de quem pediu antes: ' || r::text);
  v := pg_temp.srv(format('SELECT public.lgpd_cancelar_pedido(%L, %L)', v_n, v_aberto));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'a nova conta cancelou o pedido de T: ' || v);
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('g1'), pg_temp.id('l1')))::jsonb;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'pedidos') x WHERE x->>'situacao' = 'aberto'),
    'a loja ainda tem como aberto o pedido da conta anterior');
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('s')))::jsonb;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'pedidos') x WHERE (x->>'id')::uuid = v_aberto),
    'a plataforma conta o pedido da conta anterior');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_audit_log
                                   WHERE action = 'lgpd.pedido.encerrado' AND metadata->>'pedido_id' = v_aberto::text
                                     AND metadata->>'motivo' = 'ficha_mudou_de_dono'), 'encerramento sem registro');
  -- ficha apagada com pedido aberto: encerrado também
  SELECT p.client_id, p.id INTO v_extra, v_aberto FROM public.lgpd_pedidos_titular p
   WHERE p.client_id = pg_temp.id('extra1') AND p.status = 'aberto';
  DELETE FROM public.clients WHERE id = pg_temp.id('extra1');
  PERFORM pg_temp.confere((SELECT status = 'encerrado' AND client_id IS NULL FROM public.lgpd_pedidos_titular WHERE id = v_aberto),
    'pedido aberto de ficha apagada não foi encerrado');
END $$;

ROLLBACK;
