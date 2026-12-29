-- A plataforma responde o Pedido LGPD sem gestão com acesso (20261124003480): só nesse caso, e com rastro.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- como o servidor; ERRO:SQLSTATE:mensagem quando recusa. Nunca nulo: nulo é resposta errada
CREATE FUNCTION pg_temp.srv(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  BEGIN
    EXECUTE _sql INTO v;
    RESET ROLE;
    RETURN COALESCE(v, 'NULO');
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
END $f$;
CREATE FUNCTION pg_temp.atender(_quem text, _pedido uuid, _acao text, _conf text DEFAULT NULL, _motivo text DEFAULT NULL, _just text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_plataforma_atender(%L, %L, %L, %L, %L, %L)', pg_temp.id(_quem), _pedido, _acao, _conf, _motivo, _just))
$f$;
CREATE FUNCTION pg_temp.abrir(_quem text, _pedido uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_plataforma_abrir_pedido(%L, %L)::text', pg_temp.id(_quem), _pedido))
$f$;
-- ficha e pedido novos na loja
CREATE FUNCTION pg_temp.pedido(_origem text, _prazo interval DEFAULT '15 days', _titular uuid DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_ficha uuid; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  -- uma conta tem uma ficha só em cada estabelecimento: a do bloco anterior deixa de ser dela
  UPDATE public.clients SET auth_user_id = NULL WHERE shop_id = pg_temp.id('loja') AND auth_user_id = _titular;
  INSERT INTO public.clients (shop_id, name, phone, notes, auth_user_id)
  VALUES (pg_temp.id('loja'), 'Cliente ' || _origem, '119' || lpad((random() * 99999999)::int::text, 8, '0'), 'SEGREDO', _titular) RETURNING id INTO v_ficha;
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, user_id, prazo_em, criado_em, origem, conferencia)
  VALUES (pg_temp.id('loja'), 'Prova 3480', v_ficha, _titular, now() + _prazo, now() - interval '1 day', _origem,
          CASE WHEN _origem = 'balcao' THEN 'documento' END) RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
-- bloqueia todos da gestão até quando se disser; null libera
CREATE FUNCTION pg_temp.bloqueia(_ate timestamptz, _menos text DEFAULT '') RETURNS void LANGUAGE sql AS $f$
  UPDATE auth.users SET banned_until = _ate
   WHERE id IN (SELECT id FROM ids WHERE nome IN ('dona', 'socia', 'administracao', 'gerencia') AND nome <> _menos);
  UPDATE auth.users SET banned_until = NULL WHERE id = pg_temp.id(_menos);
$f$;
-- bloqueia por um ano a partir da hora dada, e registra como o app: segundos depois, com a duração
CREATE FUNCTION pg_temp.bloqueia_com_registro(_quando timestamptz, _quem text DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  UPDATE auth.users SET banned_until = _quando + interval '8760 hours'
   WHERE id IN (SELECT id FROM ids WHERE nome = _quem OR (_quem IS NULL AND nome IN ('dona', 'socia', 'administracao', 'gerencia')));
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, created_at, metadata)
  SELECT 'user.banned', pg_temp.id('plataforma'), id, _quando + interval '5 seconds', '{"duration": "8760h"}' FROM ids
   WHERE nome = _quem OR (_quem IS NULL AND nome IN ('dona', 'socia', 'administracao', 'gerencia'));
$f$;

DO $$
DECLARE v_id uuid; x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH x IN ARRAY ARRAY['plataforma', 'dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_id, 'prova-3480-' || x || '@teste.invalid', now());
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3480', 'prova-3480') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('loja', v_id);
  -- com os gatilhos desligados nesta carga, a data entra à mão: a gestão não muda há 20 dias
  INSERT INTO private.lgpd_gestao_mudou VALUES (v_id, now() - interval '20 days');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_id, pg_temp.id('dona'), 'owner'), (v_id, pg_temp.id('socia'), 'owner'), (v_id, pg_temp.id('administracao'), 'admin'),
    (v_id, pg_temp.id('gerencia'), 'manager'), (v_id, pg_temp.id('recepcao'), 'reception'), (v_id, pg_temp.id('profissional'), 'professional'),
    (v_id, pg_temp.id('ex_membro'), 'admin');
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('ex_membro');
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. só o servidor executa; as de dentro, ninguém
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_plataforma_abrir_pedido(uuid, uuid)', 'public.lgpd_plataforma_atender(uuid, uuid, text, text, text, text)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure), f || ': SECURITY DEFINER e search_path');
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.lgpd_atendimentos_da_plataforma', 'SELECT, INSERT, UPDATE, DELETE'), 'o servidor grava a permissão');
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.lgpd_gestao_mudou', 'SELECT, INSERT, UPDATE, DELETE')
    AND NOT has_table_privilege('authenticated', 'private.lgpd_gestao_mudou', 'SELECT, INSERT, UPDATE, DELETE'), 'alguém mexe na data da mudança');
  PERFORM pg_temp.confere((SELECT prosecdef AND proowner = 'postgres'::regrole AND proconfig @> ARRAY['search_path=""'] FROM pg_proc
    WHERE oid = 'private.lgpd_marcar_mudanca_da_gestao()'::regprocedure), 'gatilho: dono, SECURITY DEFINER e search_path');
  -- a lista de papéis é a mesma de quem responde o pedido na tela do estabelecimento
  PERFORM pg_temp.confere((SELECT bool_and(private.lgpd_gerencia_loja(pg_temp.id('loja'), i.id) IS NOT DISTINCT FROM
      (i.id IN (SELECT private.lgpd_contas_da_gestao(pg_temp.id('loja'))))) FROM ids i WHERE i.nome <> 'loja'), 'as duas listas de gestão se separaram');
END $$;

-- 2. UMA pessoa da gestão com acesso basta para a plataforma não atender nem ver a ficha, mesmo vencido e suspenso
DO $$
DECLARE x text; p uuid := pg_temp.pedido('titular', '-3 days', pg_temp.id('cliente')); v text; antes text;
BEGIN
  UPDATE public.shops SET suspensa_em = now(), trial_ends_at = now() - interval '90 days' WHERE id = pg_temp.id('loja');
  SELECT t::text INTO antes FROM public.lgpd_pedidos_titular t WHERE id = p;
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia'] LOOP
    PERFORM pg_temp.bloqueia(now() + interval '1 year', x);
    FOREACH v IN ARRAY ARRAY[pg_temp.atender('plataforma', p, 'apagar', NULL, NULL, 'justificativa longa'),
                             pg_temp.atender('plataforma', p, 'recusar', NULL, 'motivo da recusa', 'justificativa longa'),
                             pg_temp.abrir('plataforma', p)::jsonb->>'situacao'] LOOP
      PERFORM pg_temp.confere(v = 'gestao_com_acesso', 'só ' || x || ' com acesso: ' || v);
    END LOOP;
    PERFORM pg_temp.confere(NOT private.lgpd_gestao_ausente(pg_temp.id('loja'), now()), 'a lista diz que falta gestão com ' || x);
  END LOOP;
  PERFORM pg_temp.confere((SELECT t::text = antes FROM public.lgpd_pedidos_titular t WHERE id = p), 'o pedido mudou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE metadata->>'pedido_id' = p::text), 'ficou registro do que não aconteceu');
END $$;

-- 3. bloqueio que termina antes do prazo não é ausência; conta excluída é
DO $$
DECLARE p uuid := pg_temp.pedido('titular', '10 days', pg_temp.id('cliente')); v text;
BEGIN
  PERFORM pg_temp.bloqueia(now() + interval '9 days');
  v := pg_temp.atender('plataforma', p, 'apagar', NULL, NULL, 'justificativa longa');
  PERFORM pg_temp.confere(v = 'gestao_com_acesso', 'bloqueio curto: ' || v);
  PERFORM pg_temp.bloqueia(now() + interval '11 days');
  PERFORM pg_temp.confere(private.lgpd_gestao_ausente(pg_temp.id('loja'), now() + interval '10 days'), 'bloqueio além do prazo não conta');
  UPDATE auth.users SET banned_until = NULL, deleted_at = now() WHERE id = pg_temp.id('gerencia');
  PERFORM pg_temp.confere(private.lgpd_gestao_ausente(pg_temp.id('loja'), now() + interval '10 days'), 'conta excluída conta como acesso');
  UPDATE auth.users SET deleted_at = NULL WHERE id = pg_temp.id('gerencia');
  PERFORM pg_temp.confere(NOT private.lgpd_gestao_ausente(gen_random_uuid(), now()), 'estabelecimento que não existe conta como sem gestão');
END $$;

-- 4. só super_admin, e as rotinas da tela do estabelecimento continuam recusando
DO $$
DECLARE x text; p uuid := pg_temp.pedido('titular', '15 days', pg_temp.id('cliente')); v text;
BEGIN
  PERFORM pg_temp.bloqueia_com_registro(now() - interval '10 days');
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'ninguem'] LOOP
    v := pg_temp.atender(x, p, 'apagar');
    PERFORM pg_temp.confere(v LIKE 'ERRO:42501:so_super_admin%', x || ' atendeu: ' || v);
    v := pg_temp.abrir(x, p);
    PERFORM pg_temp.confere(v LIKE 'ERRO:42501:so_super_admin%', x || ' abriu: ' || v);
  END LOOP;
  v := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('plataforma'), p));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'apagou pela rotina do estabelecimento: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_recusar_pedido(%L, %L, %L)', pg_temp.id('plataforma'), p, 'motivo da recusa'));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'recusou pela rotina do estabelecimento: ' || v);
  -- permissão gravada por outra transação, ou para outra pessoa, não serve
  INSERT INTO private.lgpd_atendimentos_da_plataforma VALUES (p, pg_temp.id('plataforma'), '3'::xid8);
  v := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('plataforma'), p));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'permissão de outra transação valeu: ' || v);
  UPDATE private.lgpd_atendimentos_da_plataforma SET transacao = pg_current_xact_id();
  v := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('estranho'), p));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'permissão de outra pessoa valeu: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('plataforma'), pg_temp.pedido('titular', '15 days', pg_temp.id('cliente'))));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'permissão de outro pedido valeu: ' || v);
  DELETE FROM private.lgpd_atendimentos_da_plataforma;
END $$;

-- 5. toda a gestão bloqueada antes do pedido: abre, apaga, e tudo fica registrado
DO $$
DECLARE p uuid := pg_temp.pedido('titular', '15 days', pg_temp.id('cliente')); v text; r jsonb; t public.lgpd_pedidos_titular; f public.clients; fone text;
BEGIN
  SELECT c.phone INTO fone FROM public.clients c JOIN public.lgpd_pedidos_titular q ON q.client_id = c.id WHERE q.id = p;
  r := pg_temp.abrir('plataforma', p)::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'aberto' AND r->>'cliente' = 'Cliente titular' AND r->>'final_do_telefone' = right(fone, 4)
    AND r->>'gestao_mudou_depois' = 'false' AND r::text NOT LIKE '%SEGREDO%' AND r::text NOT LIKE '%' || fone || '%', 'abrir: ' || r::text);
  PERFORM pg_temp.confere((SELECT count(*) = 1 FROM public.platform_audit_log WHERE action = 'lgpd.pedido.visto_pela_plataforma'
    AND actor_id = pg_temp.id('plataforma') AND metadata->>'pedido_id' = p::text), 'abrir não ficou registrado');
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', p, 'apagar', 'documento') LIKE 'ERRO:22023:conferencia_invalida%', 'conferência onde não cabe');
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', p, 'outra') LIKE 'ERRO:22023:acao_invalida%', 'ação que não existe');
  v := pg_temp.atender('plataforma', p, 'apagar');
  PERFORM pg_temp.confere(v = 'anonimizado', 'apagar: ' || v);
  SELECT * INTO t FROM public.lgpd_pedidos_titular WHERE id = p;
  SELECT * INTO f FROM public.clients WHERE id = t.client_id;
  PERFORM pg_temp.confere(t.status = 'anonimizado' AND t.pela_plataforma AND t.plataforma_justificativa IS NULL
    AND t.respondido_por = pg_temp.id('plataforma') AND f.anonimizada_em IS NOT NULL AND f.notes IS NULL, 'pedido ou ficha: ' || t::text);
  PERFORM pg_temp.confere((SELECT metadata->>'acao' = 'apagar' AND metadata->>'gestao_mudou_depois' = 'false' FROM public.platform_audit_log
    WHERE action = 'lgpd.pedido.atendido_pela_plataforma' AND metadata->>'pedido_id' = p::text AND actor_id = pg_temp.id('plataforma')), 'atender não ficou registrado');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_atendimentos_da_plataforma), 'a permissão sobrou');
  -- quem pediu: a ficha apagada já não é da conta, e a que continua é
  v := pg_temp.srv(format('SELECT public.lgpd_meus_pedidos(%L)::text', pg_temp.id('cliente')));
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(i->>'pela_plataforma' = 'true') FROM jsonb_array_elements(v::jsonb) l, jsonb_array_elements(l->'pedidos') i WHERE i->>'id' = p::text), 'o cliente não vê que foi o Brizu');
  PERFORM pg_temp.confere((SELECT count(*) > 0 AND bool_and(i->>'pela_plataforma' = 'false') FROM jsonb_array_elements(v::jsonb) l, jsonb_array_elements(l->'pedidos') i WHERE i->>'id' <> p::text), 'pedido aberto marcado para o cliente');
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', p, 'apagar') = 'ja_respondido' AND pg_temp.abrir('plataforma', p)::jsonb->>'situacao' = 'ja_respondido', 'respondido duas vezes');
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', gen_random_uuid(), 'apagar') = 'ja_respondido', 'pedido que não existe');
END $$;

-- 6. pedido da página: só com documento. O que o estabelecimento já conferiu vale
DO $$
DECLARE p uuid := pg_temp.pedido('telefone'); q uuid := pg_temp.pedido('telefone'); b uuid := pg_temp.pedido('balcao'); x text; v text;
BEGIN
  FOREACH x IN ARRAY ARRAY[NULL, 'pessoalmente', 'pelo_telefone', 'qualquer'] LOOP
    v := pg_temp.atender('plataforma', p, 'apagar', x);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:conferencia_invalida%', COALESCE(x, 'sem conferência') || ': ' || v);
  END LOOP;
  PERFORM pg_temp.confere((SELECT status = 'aberto' AND NOT pela_plataforma FROM public.lgpd_pedidos_titular WHERE id = p), 'a recusa deixou marca');
  v := pg_temp.atender('plataforma', p, 'apagar', 'documento');
  PERFORM pg_temp.confere(v = 'anonimizado' AND (SELECT conferencia = 'documento' FROM public.lgpd_pedidos_titular WHERE id = p), 'com documento: ' || v);
  UPDATE public.lgpd_pedidos_titular SET conferencia = 'pessoalmente' WHERE id = q;
  v := pg_temp.atender('plataforma', q, 'apagar');
  PERFORM pg_temp.confere(v = 'anonimizado' AND (SELECT conferencia = 'pessoalmente' FROM public.lgpd_pedidos_titular WHERE id = q), 'já conferido: ' || v);
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', b, 'apagar') = 'anonimizado', 'balcão');
END $$;

-- 7. recusar: motivo de sempre, e nada é apagado. Motivo ruim não deixa rastro de resposta
DO $$
DECLARE p uuid := pg_temp.pedido('titular', '15 days', pg_temp.id('cliente')); v text;
BEGIN
  v := pg_temp.atender('plataforma', p, 'recusar', NULL, 'curto');
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:motivo_invalido%', 'motivo curto: ' || v);
  PERFORM pg_temp.confere((SELECT status = 'aberto' AND NOT pela_plataforma FROM public.lgpd_pedidos_titular WHERE id = p)
    AND NOT EXISTS (SELECT 1 FROM private.lgpd_atendimentos_da_plataforma), 'a tentativa deixou marca');
  v := pg_temp.atender('plataforma', p, 'recusar', NULL, 'Processo em andamento');
  PERFORM pg_temp.confere(v = 'recusado' AND (SELECT t.motivo_recusa = 'Processo em andamento' AND t.pela_plataforma AND c.anonimizada_em IS NULL
    FROM public.lgpd_pedidos_titular t JOIN public.clients c ON c.id = t.client_id WHERE t.id = p), 'recusar: ' || v);
END $$;

-- 8. conta bloqueada DEPOIS do pedido, ou bloqueio sem registro: exige justificativa, que o estabelecimento lê
DO $$
DECLARE p uuid := pg_temp.pedido('balcao'); q uuid := pg_temp.pedido('balcao'); x text; v text; r jsonb;
BEGIN
  PERFORM pg_temp.bloqueia_com_registro(now() - interval '1 hour', 'socia');
  PERFORM pg_temp.confere(pg_temp.abrir('plataforma', p)::jsonb->>'gestao_mudou_depois' = 'true', 'a tela não avisa do bloqueio');
  FOREACH x IN ARRAY ARRAY[NULL, '', '   curta   ', repeat('x', 501)] LOOP
    v := pg_temp.atender('plataforma', p, 'apagar', NULL, NULL, x);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:justificativa_obrigatoria%', 'justificativa ruim: ' || v);
  END LOOP;
  v := pg_temp.atender('plataforma', p, 'apagar', NULL, NULL, '  Conta invadida, dona avisada  ');
  PERFORM pg_temp.confere(v = 'anonimizado', 'com justificativa: ' || v);
  PERFORM pg_temp.confere((SELECT metadata->>'justificativa' = 'Conta invadida, dona avisada' AND metadata->>'gestao_mudou_depois' = 'true'
    FROM public.platform_audit_log WHERE action = 'lgpd.pedido.atendido_pela_plataforma' AND metadata->>'pedido_id' = p::text), 'justificativa fora da auditoria');
  -- só o registro anterior ao pedido, e que explica o bloqueio de agora, dispensa a justificativa
  PERFORM pg_temp.bloqueia_com_registro(now() - interval '10 days');
  PERFORM pg_temp.confere(NOT private.lgpd_gestao_mudou_depois(pg_temp.id('loja'), now() - interval '1 day'), 'bloqueio antigo e registrado pediu justificativa');
  PERFORM pg_temp.confere(private.lgpd_gestao_mudou_depois(pg_temp.id('loja'), now() - interval '11 days'), 'bloqueio depois do pedido passou');
  UPDATE auth.users SET banned_until = now() + interval '8760 hours' WHERE id = pg_temp.id('gerencia');
  PERFORM pg_temp.confere(private.lgpd_gestao_mudou_depois(pg_temp.id('loja'), now() - interval '1 day'), 'novo bloqueio sem registro passou como antigo');
  PERFORM pg_temp.bloqueia_com_registro(now() - interval '10 days', 'gerencia');
  UPDATE public.platform_audit_log SET metadata = '{"duration": "sempre"}' WHERE action = 'user.banned' AND target_user_id = pg_temp.id('dona');
  PERFORM pg_temp.confere(private.lgpd_gestao_mudou_depois(pg_temp.id('loja'), now() - interval '1 day'), 'registro sem duração legível valeu');
  DELETE FROM public.platform_audit_log WHERE action = 'user.banned' AND target_user_id = pg_temp.id('dona');
  PERFORM pg_temp.confere(private.lgpd_gestao_mudou_depois(pg_temp.id('loja'), now() - interval '1 day'), 'bloqueio sem registro passou como antigo');
  -- a dona volta, e lê
  PERFORM pg_temp.bloqueia(now() + interval '1 year', 'dona');
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('dona'), pg_temp.id('loja')))::jsonb;
  PERFORM pg_temp.confere((SELECT x.i->>'pela_plataforma' = 'true' AND x.i->>'plataforma_justificativa' = 'Conta invadida, dona avisada'
    FROM jsonb_array_elements(r->'pedidos') x(i) WHERE x.i->>'id' = p::text), 'a dona não vê quem respondeu');
  PERFORM pg_temp.confere((SELECT x.i->>'pela_plataforma' = 'false' FROM jsonb_array_elements(r->'pedidos') x(i) WHERE x.i->>'id' = q::text), 'pedido aberto marcado');
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', q, 'apagar', NULL, NULL, 'justificativa longa') = 'gestao_com_acesso', 'atendeu com a dona de volta');
END $$;

-- 9. a lista da plataforma diz onde falta gestão
DO $$
DECLARE p uuid := pg_temp.pedido('titular', '15 days', pg_temp.id('cliente')); x text; r jsonb;
BEGIN
  FOREACH x IN ARRAY ARRAY['false', 'true'] LOOP
    PERFORM pg_temp.bloqueia(now() + interval '1 year', CASE x WHEN 'false' THEN 'gerencia' ELSE '' END);
    r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_plataforma(%L)::text', pg_temp.id('plataforma')))::jsonb;
    PERFORM pg_temp.confere((SELECT i->>'sem_gestao' = x FROM jsonb_array_elements(r->'pedidos') i WHERE i->>'id' = p::text), 'sem_gestao devia ser ' || x);
  END LOOP;
END $$;

-- 9b. a dona conta mesmo fora da equipe, e bloqueio que já acabou não é ausência, ainda que passe do prazo do pedido vencido
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('dona');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.bloqueia(now() + interval '1 year', 'dona');
  PERFORM pg_temp.confere(NOT private.lgpd_gestao_ausente(pg_temp.id('loja'), now()), 'a dona fora da equipe não contou');
  PERFORM pg_temp.bloqueia(now() - interval '1 day');
  PERFORM pg_temp.confere(NOT private.lgpd_gestao_ausente(pg_temp.id('loja'), now() - interval '3 days'), 'bloqueio que já acabou contou como ausência');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  SET LOCAL session_replication_role = origin;
END $$;

-- 10. qualquer mudança na gestão depois do pedido conta, por qualquer caminho; o resto da equipe, não
-- faz a mudança a partir de uma gestão parada há 20 dias, lê a resposta e desfaz
CREATE FUNCTION pg_temp.mudanca(_sql text, _loja text DEFAULT 'loja') RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  BEGIN
    UPDATE private.lgpd_gestao_mudou SET mudou_em = now() - interval '20 days' WHERE shop_id = pg_temp.id(_loja);
    PERFORM pg_temp.bloqueia_com_registro(now() - interval '10 days');
    PERFORM pg_temp.confere(NOT private.lgpd_gestao_mudou_depois(pg_temp.id(_loja), now() - interval '1 day'), 'partida: já constava mudança');
    EXECUTE _sql;
    v := private.lgpd_gestao_mudou_depois(pg_temp.id(_loja), now() - interval '1 day');
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    RETURN v;
  END;
END $f$;
DO $$
DECLARE
  m constant text := format('public.shop_members WHERE shop_id = %L AND user_id = ', pg_temp.id('loja'));
  muda constant text := format('UPDATE public.shop_members SET role = %%L WHERE shop_id = %L AND user_id = %%L', pg_temp.id('loja'));
  entra constant text := format('INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (%L, %%L, %%L)', pg_temp.id('loja'));
  x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['socia', 'administracao', 'gerencia'] LOOP
    PERFORM pg_temp.confere(pg_temp.mudanca('DELETE FROM ' || m || quote_literal(pg_temp.id(x))), 'retirada não conta: ' || x);
    PERFORM pg_temp.confere(pg_temp.mudanca(format(muda, 'reception', pg_temp.id(x))), 'rebaixar não conta: ' || x);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.mudanca(format(muda, 'admin', pg_temp.id('gerencia'))), 'troca de papel dentro da gestão não conta');
  FOREACH x IN ARRAY ARRAY['owner', 'admin', 'manager'] LOOP
    PERFORM pg_temp.confere(pg_temp.mudanca(format(entra, pg_temp.id('estranho'), x)), 'entrada não conta: ' || x);
    PERFORM pg_temp.confere(pg_temp.mudanca(format(muda, x, pg_temp.id('recepcao'))), 'subir não conta: ' || x);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.mudanca(format('DELETE FROM auth.users WHERE id = %L', pg_temp.id('gerencia'))), 'conta da gestão excluída não conta');
  PERFORM pg_temp.confere(pg_temp.mudanca(format('DELETE FROM private.lgpd_gestao_mudou WHERE shop_id = %L', pg_temp.id('loja'))), 'sem data nenhuma, passou como antiga');
  -- quem não é da gestão, e gravação que não muda nada
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional'] LOOP
    PERFORM pg_temp.confere(NOT pg_temp.mudanca('DELETE FROM ' || m || quote_literal(pg_temp.id(x))), 'retirada contou: ' || x);
  END LOOP;
  PERFORM pg_temp.confere(NOT pg_temp.mudanca(format(entra, pg_temp.id('estranho'), 'reception')), 'recepção nova contou');
  PERFORM pg_temp.confere(NOT pg_temp.mudanca(format(muda, 'manager', pg_temp.id('gerencia'))), 'gravar o mesmo papel contou');
  PERFORM pg_temp.confere(NOT pg_temp.mudanca(format('UPDATE public.shops SET name = %L WHERE id = %L', 'Outro nome', pg_temp.id('loja'))), 'trocar o nome contou');
  -- com a dona antiga fora da equipe e a nova já sócia, a troca não mexe em shop_members: só shops a revela
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('dona');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.mudanca(format('UPDATE public.shops SET owner_id = %L WHERE id = %L', pg_temp.id('socia'), pg_temp.id('loja'))), 'troca de dona sem mexer na equipe não conta');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  SET LOCAL session_replication_role = origin;
END $$;

-- 11. o ataque: chega o pedido, a plataforma passa o estabelecimento a uma conta que já estava bloqueada antes e já era da
-- equipe, e a auditoria da troca falha. Sem justificar, não responde
-- (a dona antiga sai da equipe na própria troca: gatilho da 20261124003158)
DO $$
DECLARE p uuid; v text;
BEGIN
  UPDATE private.lgpd_gestao_mudou SET mudou_em = now() - interval '20 days' WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.bloqueia_com_registro(now() - interval '10 days');
  UPDATE auth.users SET banned_until = NULL WHERE id = pg_temp.id('dona');
  p := pg_temp.pedido('titular', '15 days', pg_temp.id('cliente'));
  PERFORM pg_temp.confere(pg_temp.atender('plataforma', p, 'apagar') = 'gestao_com_acesso', 'atendeu com a dona livre');
  v := pg_temp.srv(format('UPDATE public.shops SET owner_id = %L WHERE id = %L RETURNING owner_id::text', pg_temp.id('administracao'), pg_temp.id('loja')));
  PERFORM pg_temp.confere(v = pg_temp.id('administracao')::text, 'a troca não aconteceu: ' || v);
  PERFORM pg_temp.confere(private.lgpd_gestao_ausente(pg_temp.id('loja'), now() + interval '15 days'), 'a dona antiga continua na gestão');
  PERFORM pg_temp.confere(pg_temp.abrir('plataforma', p)::jsonb->>'gestao_mudou_depois' = 'true', 'a tela não avisa da troca');
  FOREACH v IN ARRAY ARRAY[pg_temp.atender('plataforma', p, 'apagar'), pg_temp.atender('plataforma', p, 'recusar', NULL, 'motivo da recusa')] LOOP
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:justificativa_obrigatoria%', 'respondeu sem justificar: ' || v);
  END LOOP;
  PERFORM pg_temp.confere((SELECT status = 'aberto' FROM public.lgpd_pedidos_titular WHERE id = p), 'o pedido mudou');
  v := pg_temp.atender('plataforma', p, 'apagar', NULL, NULL, 'Dona trocada a pedido dela');
  PERFORM pg_temp.confere(v = 'anonimizado' AND (SELECT plataforma_justificativa = 'Dona trocada a pedido dela' FROM public.lgpd_pedidos_titular WHERE id = p), 'com justificativa: ' || v);
END $$;

-- 12. a data só anda para a frente, e a exclusão do estabelecimento sai quieta
DO $$
DECLARE v_loja uuid;
BEGIN
  UPDATE private.lgpd_gestao_mudou SET mudou_em = now() + interval '1 day' WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('gerencia');
  PERFORM pg_temp.confere((SELECT mudou_em = now() + interval '1 day' FROM private.lgpd_gestao_mudou WHERE shop_id = pg_temp.id('loja')), 'a data andou para trás');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], pg_temp.id('socia'), 'Prova 3480 b', 'prova-3480-b') RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('estranho'), 'manager')
  ON CONFLICT DO NOTHING;
  PERFORM pg_temp.confere((SELECT mudou_em BETWEEN now() AND clock_timestamp() FROM private.lgpd_gestao_mudou WHERE shop_id = v_loja), 'estabelecimento novo ficou sem data');
  DELETE FROM public.shops WHERE id = v_loja;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja) AND NOT EXISTS (SELECT 1 FROM private.lgpd_gestao_mudou WHERE shop_id = v_loja),
    'sobrou algo do estabelecimento excluído');
END $$;

ROLLBACK;
