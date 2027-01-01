-- Pedido de quem não tem conta (20261124003392): no balcão, pela ficha, e na página, com o número provado.
-- Só o service_role executa as funções. Quem age vem no argumento, e a função confere o papel.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- como o servidor; devolve o resultado em texto ou ERRO:SQLSTATE:mensagem. Nunca nulo: nulo é resposta errada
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
CREATE FUNCTION pg_temp.balcao(_quem text, _ficha text, _como text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_registrar_pedido_no_balcao(%L, %L, %L)::text', pg_temp.id(_quem), pg_temp.id(_ficha), _como))
$f$;
CREATE FUNCTION pg_temp.pagina(_slug text, _fone text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_pedir_pelo_telefone(%L, %L)::text', _slug, _fone))
$f$;
CREATE FUNCTION pg_temp.conferir(_quem text, _pedido uuid, _como text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_registrar_conferencia(%L, %L, %L)', pg_temp.id(_quem), _pedido, _como))
$f$;
CREATE FUNCTION pg_temp.apagar(_quem text, _pedido uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id(_quem), _pedido))
$f$;
CREATE FUNCTION pg_temp.aberto(_ficha text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT p.id FROM public.lgpd_pedidos_titular p WHERE p.client_id = pg_temp.id(_ficha) AND p.status = 'aberto'
$f$;

DO $$
DECLARE
  v_loja uuid; v_outra uuid; v_id uuid; x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email) VALUES (v_id, 'prova-3392-' || v_id || '@teste.invalid');
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3392', 'prova-3392', now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova 3392 B', 'prova-3392-b', now() + interval '10 days') RETURNING id INTO v_outra;
  INSERT INTO ids VALUES ('loja', v_loja), ('outra', v_outra);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('administracao'), 'admin'), (v_loja, pg_temp.id('gerencia'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'),
    (v_loja, pg_temp.id('ex_membro'), 'manager'), (v_outra, pg_temp.id('gerente_de_fora'), 'manager');
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('ex_membro');
  INSERT INTO public.clients (shop_id, name, phone, notes) VALUES (v_loja, 'Sem Conta', '11977773392', 'SEGREDO') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha', v_id);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Com Conta', '11977773393', pg_temp.id('cliente')) RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha_da_conta', v_id);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Mãe', '11977773394') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('mae', v_id);
  -- o filho, com o número da mãe: só existe assim enquanto o telefone está em conciliação
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'Filho', '+55 (11) 97777-3394', true) RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('filho', v_id);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_outra, 'De Fora', '11977773392') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha_de_fora', v_id);
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. só o servidor executa
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text, text, text[])', 'public.lgpd_pedir_pelo_telefone(text, text, text, text[])',
    'public.lgpd_registrar_conferencia(uuid, uuid, text)', 'public.lgpd_listar_pedidos_da_loja(uuid, uuid)']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure), f || ': SECURITY DEFINER e search_path');
  END LOOP;
END $$;

-- 2. balcão: cada papel. Quem não pode não cria nada
DO $$
DECLARE x text; v text;
BEGIN
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    v := pg_temp.balcao(x, 'ficha', 'pessoalmente');
    PERFORM pg_temp.confere(v LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' registrou no balcão: ' || v);
  END LOOP;
  v := pg_temp.srv(format('SELECT public.lgpd_registrar_pedido_no_balcao(NULL, %L, ''documento'')::text', pg_temp.id('ficha')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501%', 'sem conta registrou: ' || v);
  PERFORM pg_temp.confere(pg_temp.aberto('ficha') IS NULL, 'recusa deixou pedido');
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia'] LOOP
    v := pg_temp.balcao(x, 'ficha', 'pelo_telefone');
    PERFORM pg_temp.confere(v::jsonb->>'situacao' = 'criado' AND (v::jsonb->>'prazo_em')::timestamptz = now() + interval '15 days', x || ' não registrou: ' || v);
    PERFORM pg_temp.confere((SELECT p.origem = 'balcao' AND p.conferencia = 'pelo_telefone' AND p.user_id IS NULL AND p.shop_id = pg_temp.id('loja') AND p.prazo_em = now() + interval '15 days'
                               FROM public.lgpd_pedidos_titular p WHERE p.id = (v::jsonb->>'id')::uuid), x || ': pedido errado');
    PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(a.actor_id = pg_temp.id(x) AND a.metadata::text NOT LIKE '%Sem Conta%') FROM public.platform_audit_log a
                              WHERE a.action = 'lgpd.pedido.criado' AND a.metadata->>'pedido_id' = v::jsonb->>'id'), x || ': registro errado');
    -- repetir não abre outro
    PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', 'documento')::jsonb->>'situacao' = 'ja_aberto', 'abriu dois pedidos na mesma ficha');
    DELETE FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('ficha');
  END LOOP;
  -- ficha de outro estabelecimento e ficha que não existe: a mesma resposta
  v := pg_temp.balcao('dona', 'ficha_de_fora', 'documento');
  PERFORM pg_temp.confere(v LIKE 'ERRO:42501:sem_permissao_na_loja%', 'ficha de outro estabelecimento: ' || v);
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_registrar_pedido_no_balcao(%L, gen_random_uuid(), ''documento'')::text', pg_temp.id('dona'))) = v, 'dá para saber se a ficha existe');
  FOREACH x IN ARRAY ARRAY['', 'outra'] LOOP
    PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', x) LIKE 'ERRO:22023:conferencia_invalida%', 'conferência aceita: ' || x);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', NULL) LIKE 'ERRO:22023:conferencia_invalida%', 'balcão sem conferência');
END $$;

-- 3. página: nada na resposta diz se havia ficha, publicado ou não
DO $$
DECLARE v_com text; v_sem text; v_loja text;
BEGIN
  v_com := pg_temp.pagina('prova-3392', '5511977773392');
  v_sem := pg_temp.pagina('prova-3392', '5511900000000');
  v_loja := pg_temp.pagina('endereco-que-nao-existe-3392', '5511977773392');
  PERFORM pg_temp.confere(v_com = v_sem AND v_sem = v_loja AND v_com NOT LIKE 'ERRO%', format('a resposta muda: %s / %s / %s', v_com, v_sem, v_loja));
  PERFORM pg_temp.confere((SELECT p.origem = 'telefone' AND p.conferencia IS NULL AND p.user_id IS NULL AND p.prazo_em = now() + interval '15 days'
                             FROM public.lgpd_pedidos_titular p WHERE p.id = pg_temp.aberto('ficha')), 'pedido da página errado');
  PERFORM pg_temp.confere(pg_temp.aberto('ficha_de_fora') IS NULL, 'o pedido foi parar em outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.aberto('mae') IS NULL AND pg_temp.aberto('filho') IS NULL AND pg_temp.aberto('ficha_da_conta') IS NULL, 'o pedido abriu na ficha de outro número');
  PERFORM pg_temp.pagina('prova-3392', '5511977773392');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('ficha')) = 1, 'repetir abriu outro');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.platform_audit_log a WHERE a.action LIKE 'lgpd.pedido.%' AND a.metadata::text ~ '97777|Sem Conta'), 'o registro leva número ou nome');
  PERFORM pg_temp.confere(pg_temp.pagina('prova-3392', '+7 999 123 4567') LIKE 'ERRO:22023%', 'número estrangeiro aceito');
END $$;

-- 4. sem conferência não se apaga, nem direto na tabela; falar pelo mesmo número não confere
DO $$
DECLARE x text; v text; v_ped uuid := pg_temp.aberto('ficha');
BEGIN
  v := pg_temp.apagar('dona', v_ped);
  PERFORM pg_temp.confere(v LIKE 'ERRO:23514:%lgpd_pedidos_titular_conferencia_check%', 'apagou sem conferência: ' || v);
  PERFORM pg_temp.confere((SELECT c.name = 'Sem Conta' AND c.anonimizada_em IS NULL FROM public.clients c WHERE c.id = pg_temp.id('ficha')), 'a ficha mudou');
  BEGIN
    UPDATE public.lgpd_pedidos_titular SET status = 'anonimizado', respondido_em = now() WHERE id = v_ped;
    v := 'passou';
  EXCEPTION WHEN check_violation THEN v := 'recusou'; END;
  PERFORM pg_temp.confere(v = 'recusou', 'escrita direta passou sem conferência');
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    v := pg_temp.conferir(x, v_ped, 'documento');
    PERFORM pg_temp.confere(v LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' conferiu: ' || v);
  END LOOP;
  FOREACH x IN ARRAY ARRAY['pelo_telefone', '', 'outra', NULL] LOOP
    v := pg_temp.conferir('dona', v_ped, x);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:conferencia_invalida%', format('conferência %L aceita: %s', x, v));
  END LOOP;
  PERFORM pg_temp.confere((SELECT conferencia IS NULL FROM public.lgpd_pedidos_titular WHERE id = v_ped), 'recusa gravou conferência');
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia'] LOOP
    v := pg_temp.conferir(x, v_ped, 'documento');
    PERFORM pg_temp.confere(v = 'registrada', x || ' não conferiu: ' || v);
  END LOOP;
END $$;

-- 5. suspenso, com o plano vencido e fora da vitrine: o pedido entra, e a gestão continua podendo responder
DO $$
DECLARE v text;
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '90 days', suspensa_em = now(), marketplace_visible = false WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  v := pg_temp.apagar('gerencia', pg_temp.aberto('ficha'));
  PERFORM pg_temp.confere(v::jsonb->>'situacao' = 'anonimizado', 'suspenso não atende o pedido: ' || v);
  PERFORM pg_temp.confere(pg_temp.pagina('prova-3392', '11977773394') NOT LIKE 'ERRO%', 'suspenso recusou o pedido');
  PERFORM pg_temp.confere(pg_temp.aberto('mae') IS NOT NULL AND pg_temp.aberto('filho') IS NOT NULL, 'suspenso não recebeu o pedido');
  -- ficha já apagada não recebe outro
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', 'documento') LIKE 'ERRO:22023:ficha_ja_apagada%', 'pedido para ficha já apagada');
END $$;

-- 6. duas fichas com o mesmo número: a tela é avisada, e apagar uma não apaga a outra
DO $$
DECLARE v jsonb; v_ped uuid := pg_temp.aberto('mae'); v_prof uuid; v_serv uuid;
BEGIN
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (pg_temp.id('loja'), pg_temp.id('mae'), 'Caçula');
  -- não contam: quem foi arquivado, a ficha já apagada e a de outro estabelecimento, todas com o mesmo número
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido, archived_at) VALUES (pg_temp.id('loja'), pg_temp.id('mae'), 'Arquivado', now());
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('outra'), 'Mãe de fora', '11977773394');
  -- só conta o horário por vir, marcado e com nome de outra pessoa: o passado, o cancelado e o da própria mãe não
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao, anonimizada_em) VALUES (pg_temp.id('loja'), 'Apagada', '11977773394', true, now());
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Profissional') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name) VALUES (pg_temp.id('loja'), 'Corte') RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, atendido_nome)
  SELECT pg_temp.id('loja'), v_prof, v_serv, pg_temp.id('mae'), now() + h.em, now() + h.em + interval '30 minutes', h.situacao::public.appointment_status, 50, h.nome
    FROM (VALUES (interval '2 days', 'confirmed', 'Caçula'), (interval '3 days', 'pending', 'Caçula'), (interval '4 days', 'canceled', 'Caçula'),
                 (interval '-2 days', 'confirmed', 'Caçula'), (interval '5 days', 'confirmed', NULL)) AS h(em, situacao, nome);
  SET LOCAL session_replication_role = origin;
  v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('dona'), pg_temp.id('loja')))::jsonb;
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and((x->>'outras_fichas')::int = 1 AND (x->>'atendidos')::int = 1 AND (x->>'horarios_sem_nome')::int = 2 AND x->>'origem' = 'telefone' AND x->'conferencia' = 'null'::jsonb)
                             FROM jsonb_array_elements(v->'pedidos') x WHERE x->>'id' = v_ped::text), 'aviso de outras fichas: ' || v::text);
  PERFORM pg_temp.confere((SELECT bool_and((x->>'outras_fichas')::int = 0 AND (x->>'horarios_sem_nome')::int = 0) FROM jsonb_array_elements(v->'pedidos') x WHERE x->>'situacao' <> 'aberto'), 'pedido fechado conta fichas');
  PERFORM pg_temp.confere(v::text !~ '97777|Caçula|SEGREDO', 'a lista leva número, apelido ou nota');
  PERFORM pg_temp.conferir('dona', v_ped, 'pessoalmente');
  PERFORM pg_temp.confere(pg_temp.apagar('dona', v_ped)::jsonb->>'situacao' = 'anonimizado', 'não apagou a ficha da mãe');
  PERFORM pg_temp.confere((SELECT count(*) = 5 AND bool_and(a.atendido_nome IS NULL) FROM public.appointments a WHERE a.client_id = pg_temp.id('mae')), 'horário sumiu ou ficou com o nome');
  PERFORM pg_temp.confere((SELECT c.name = 'Filho' AND c.anonimizada_em IS NULL FROM public.clients c WHERE c.id = pg_temp.id('filho')) AND pg_temp.aberto('filho') IS NOT NULL, 'a outra ficha foi junto');
END $$;

-- 7. o pedido não some quando a ficha é ligada a uma conta ou essa conta é excluída; e a página para no terceiro em 30 dias
DO $$
DECLARE v_ped uuid; i integer;
BEGIN
  PERFORM pg_temp.pagina('prova-3392', '11977773393');
  v_ped := pg_temp.aberto('ficha_da_conta');
  UPDATE public.clients SET auth_user_id = NULL WHERE id = pg_temp.id('ficha_da_conta');
  UPDATE public.clients SET auth_user_id = pg_temp.id('cliente') WHERE id = pg_temp.id('ficha_da_conta');
  PERFORM pg_temp.confere(pg_temp.aberto('ficha_da_conta') = v_ped, 'mudar a conta da ficha encerrou o pedido da página');
  FOR i IN 1..4 LOOP
    UPDATE public.lgpd_pedidos_titular SET status = 'recusado', respondido_em = now(), motivo_recusa = 'motivo de teste' WHERE client_id = pg_temp.id('ficha_da_conta') AND status = 'aberto';
    PERFORM pg_temp.pagina('prova-3392', '11977773393');
  END LOOP;
  PERFORM pg_temp.confere((SELECT count(*) FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('ficha_da_conta')) = 3, 'a página passou de 3 em 30 dias');
  -- no balcão ainda dá
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha_da_conta', 'documento')::jsonb->>'situacao' = 'criado', 'o limite da página travou o balcão');
  DELETE FROM auth.users WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(p.origem = 'balcao') FROM public.lgpd_pedidos_titular p WHERE p.client_id = pg_temp.id('ficha_da_conta') AND p.status = 'aberto'), 'excluir a conta mexeu no pedido do balcão');
END $$;

-- 8. o código pedido antes desta migração, sem finalidade, é de login; outra finalidade é recusada
DO $$
DECLARE v text;
BEGIN
  INSERT INTO public.wa_otp_codes (phone, code_hash, expires_at) VALUES ('5511977773392', 'x', now() + interval '5 minutes') RETURNING finalidade INTO v;
  PERFORM pg_temp.confere(v = 'login', 'código antigo não é de login: ' || v);
  BEGIN
    INSERT INTO public.wa_otp_codes (phone, code_hash, expires_at, finalidade) VALUES ('5511977773392', 'x', now(), 'outra');
    v := 'passou';
  EXCEPTION WHEN check_violation THEN v := 'recusou'; END;
  PERFORM pg_temp.confere(v = 'recusou', 'finalidade desconhecida aceita');
END $$;

-- 9. pedido de outro tipo nunca apaga a ficha, nem conferido
DO $$
DECLARE v text; v_ped uuid := pg_temp.aberto('filho');
BEGIN
  ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT lgpd_pedidos_titular_tipo_check;
  UPDATE public.lgpd_pedidos_titular SET tipo = 'copia' WHERE id = v_ped;
  PERFORM pg_temp.conferir('dona', v_ped, 'documento');
  v := pg_temp.apagar('dona', v_ped);
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_nao_e_de_exclusao%', 'pedido de cópia apagou: ' || v);
  PERFORM pg_temp.confere((SELECT c.name = 'Filho' AND c.anonimizada_em IS NULL FROM public.clients c WHERE c.id = pg_temp.id('filho')) AND pg_temp.aberto('filho') = v_ped, 'a ficha ou o pedido mudou');
  -- de volta ao tipo de exclusão, o mesmo pedido apaga: foi o tipo que segurou
  UPDATE public.lgpd_pedidos_titular SET tipo = 'exclusao_na_loja' WHERE id = v_ped;
  PERFORM pg_temp.confere(pg_temp.apagar('dona', v_ped)::jsonb->>'situacao' = 'anonimizado', 'a trava do tipo segurou a exclusão');
END $$;

-- 10. a página: o endereço do pré-cadastro vale, ficha já apagada não recebe pedido, e o limite é da página, em 30 dias
DO $$
DECLARE v_id uuid; v text; x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Nova', '11977773395') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('nova', v_id);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao, anonimizada_em) VALUES (pg_temp.id('loja'), 'Apagada', '11977773395', true, now()) RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('apagada', v_id);
  INSERT INTO public.pre_registered_businesses (import_id, source, source_url, slug, status, readiness, identity_classification, record_hash, name, normalized_name, city, state, vertical, claimed_shop_id)
  VALUES (gen_random_uuid(), 'teste', 'https://teste.invalid/3392', 'prova-3392-antigo', 'CLAIMED', 'READY', 'UNIQUE', encode(sha256('prova-3392'), 'hex'), 'Prova', 'prova', 'Cidade Teste', 'ZZ', 'BARBER', pg_temp.id('loja'));
  -- três pedidos do balcão, de agora, e três da página, de mais de 30 dias: nenhum conta para o limite
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, criado_em, origem, conferencia, status, respondido_em, motivo_recusa)
  SELECT pg_temp.id('loja'), 'Prova 3392', pg_temp.id('nova'), now(), now() - CASE o WHEN 'telefone' THEN interval '31 days' ELSE interval '1 day' END, o,
         CASE o WHEN 'balcao' THEN 'documento' END, 'recusado', now(), 'motivo de teste' FROM unnest(ARRAY['balcao', 'telefone']) o, generate_series(1, 3);
  SET LOCAL session_replication_role = origin;
  v := pg_temp.pagina('prova-3392-antigo', '11977773395');
  PERFORM pg_temp.confere(pg_temp.aberto('nova') IS NOT NULL, 'o endereço do pré-cadastro, ou o limite, barrou o pedido: ' || v);
  PERFORM pg_temp.confere(pg_temp.aberto('apagada') IS NULL, 'ficha já apagada recebeu pedido pela página');
  -- pedido respondido não se confere mais, e o do balcão já nasce conferido
  v := pg_temp.conferir('dona', (SELECT p.id FROM public.lgpd_pedidos_titular p WHERE p.client_id = pg_temp.id('nova') AND p.origem = 'telefone' AND p.status = 'recusado' LIMIT 1), 'documento');
  PERFORM pg_temp.confere(v = 'ja_respondido', 'conferiu pedido respondido: ' || v);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular p WHERE p.client_id = pg_temp.id('nova') AND p.origem = 'telefone' AND p.conferencia IS NOT NULL), 'gravou conferência em pedido respondido');
  v := pg_temp.conferir('dona', pg_temp.aberto('ficha_da_conta'), 'documento');
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:conferencia_invalida%', 'conferiu de novo o pedido do balcão: ' || v);
  -- a lista é só da gestão
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id(x), pg_temp.id('loja')));
    PERFORM pg_temp.confere(v LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' leu a lista: ' || left(v, 60));
  END LOOP;
END $$;

SELECT 'OK: pedido de quem não tem conta';
ROLLBACK;
