-- Pedido de correção (20261124003567): só no que a pessoa marcou, só pela gestão, e nunca termina em dado apagado.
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
CREATE FUNCTION pg_temp.balcao(_quem text, _ficha text, _como text, _tipo text, _campos text[]) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_registrar_pedido_no_balcao(%L, %L, %L, %L, %L)::text', pg_temp.id(_quem), pg_temp.id(_ficha), _como, _tipo, _campos))
$f$;
CREATE FUNCTION pg_temp.pagina(_slug text, _fone text, _tipo text, _campos text[]) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_pedir_pelo_telefone(%L, %L, %L, %L)::text', _slug, _fone, _tipo, _campos))
$f$;
CREATE FUNCTION pg_temp.abrir(_quem text, _pedido uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_abrir_correcao(%L, %L)::text', pg_temp.id(_quem), _pedido))
$f$;
CREATE FUNCTION pg_temp.corrigir(_quem text, _pedido uuid, _valores jsonb, _como text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_atender_correcao(%L, %L, %L, %L)', pg_temp.id(_quem), _pedido, _valores, _como))
$f$;
CREATE FUNCTION pg_temp.aberto(_ficha text, _tipo text DEFAULT 'correcao') RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT p.id FROM public.lgpd_pedidos_titular p WHERE p.client_id = pg_temp.id(_ficha) AND p.tipo = _tipo AND p.status = 'aberto'
$f$;
CREATE FUNCTION pg_temp.ficha(_n text) RETURNS public.clients LANGUAGE sql STABLE AS $f$ SELECT c FROM public.clients c WHERE c.id = pg_temp.id(_n) $f$;

DO $$
DECLARE
  v_loja uuid; v_outra uuid; v_id uuid; x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email) VALUES (v_id, 'prova-3478-' || v_id || '@teste.invalid');
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3478', 'prova-3478', now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova 3478 B', 'prova-3478-b', now() + interval '10 days') RETURNING id INTO v_outra;
  INSERT INTO ids VALUES ('loja', v_loja), ('outra', v_outra);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('administracao'), 'admin'), (v_loja, pg_temp.id('gerencia'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'),
    (v_loja, pg_temp.id('ex_membro'), 'manager'), (v_outra, pg_temp.id('gerente_de_fora'), 'manager');
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('ex_membro');
  INSERT INTO public.clients (shop_id, name, phone, notes) VALUES (v_loja, 'Sem Conta', '11977773478', 'SEGREDO') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha', v_id);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Com Conta', '11977773479', pg_temp.id('cliente')) RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha_da_conta', v_id);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Mãe', '11977773480') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('mae', v_id);
  -- o filho, com o número da mãe: só existe assim enquanto o telefone está em conciliação
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'Filho', '+55 (11) 97777-3480', true) RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('filho', v_id);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_outra, 'De Fora', '11977773478') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('ficha_de_fora', v_id);
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. só o servidor executa as públicas; as de dentro, nem ele
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_abrir_correcao(uuid, uuid)', 'public.lgpd_atender_correcao(uuid, uuid, jsonb, text)',
    'public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text, text, text[])', 'public.lgpd_pedir_pelo_telefone(text, text, text, text[])',
    'private.lgpd_campos_do_pedido(text, text[])', 'private.brizu_trocar_telefone_da_ficha(uuid, uuid, text)', 'private.lgpd_encerra_os_outros_pedidos()']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE') = (f LIKE 'public.%'), 'ACL de ' || f);
  END LOOP;
  -- a porta da tela continua exigindo a gestão e o plano em dia
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'public.brizu_ficha_corrigir_telefone(uuid, text)', 'EXECUTE'), 'a tela perdeu a troca de telefone');
  PERFORM pg_temp.confere((SELECT p.prosrc LIKE '%is_shop_manager(v_loja, auth.uid()) IS NOT TRUE%' AND p.prosrc LIKE '%dz23_can_write(v_loja) IS NOT TRUE%'
                             FROM pg_proc p WHERE p.oid = 'public.brizu_ficha_corrigir_telefone(uuid, text)'::regprocedure), 'a tela troca o telefone sem conferir');
END $$;

-- 2. pedido mal feito é recusado nas duas portas, antes de olhar se o estabelecimento existe
DO $$
DECLARE r record; v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('correcao', NULL::text[]), ('correcao', '{}'), ('correcao', '{cpf}'), ('correcao', '{nome,cpf}'), ('correcao', '{nome,NULL}'),
                                 ('exclusao_na_loja', '{nome}'), ('copia', NULL), ('outro', NULL), (NULL, NULL)) x (tipo, campos) LOOP
    v := pg_temp.balcao('dona', 'ficha', 'documento', r.tipo, r.campos);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_invalido%', format('balcão aceitou %L %L: %s', r.tipo, r.campos, v));
    v := pg_temp.pagina('prova-3478', '11977773478', r.tipo, r.campos);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_invalido%' AND v = pg_temp.pagina('nao-existe-3478', '11900000000', r.tipo, r.campos), format('página, %L %L: %s', r.tipo, r.campos, v));
  END LOOP;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular p WHERE p.shop_id = pg_temp.id('loja')), 'recusa deixou pedido');
END $$;

-- 3. um aberto por tipo: apagar e corrigir convivem; trocar o telefone pede a pessoa ou o documento
DO $$
DECLARE x text; v text;
BEGIN
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    PERFORM pg_temp.confere(pg_temp.balcao(x, 'ficha', 'documento', 'correcao', '{nome}') LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' registrou correção');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', 'pelo_telefone', 'correcao', '{nome,telefone}') LIKE 'ERRO:22023:conferencia_invalida%', 'telefone sem conferir a pessoa');
  v := pg_temp.balcao('dona', 'ficha', 'documento', 'correcao', '{telefone,nome,nome,aniversario,email}');
  PERFORM pg_temp.confere(v::jsonb->>'situacao' = 'criado', 'não registrou: ' || v);
  PERFORM pg_temp.confere((SELECT p.campos = '{aniversario,email,nome,telefone}' FROM public.lgpd_pedidos_titular p WHERE p.id = pg_temp.aberto('ficha')), 'campos repetidos ou fora de ordem');
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', 'documento', 'correcao', '{nome}')::jsonb->>'situacao' = 'ja_aberto', 'duas correções abertas');
  PERFORM pg_temp.confere(pg_temp.balcao('dona', 'ficha', 'documento', 'exclusao_na_loja', NULL)::jsonb->>'situacao' = 'criado', 'a correção aberta impediu o pedido de apagar');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND count(DISTINCT a.metadata->>'tipo') = 2 FROM public.platform_audit_log a
                            WHERE a.action = 'lgpd.pedido.criado' AND a.target_shop_id = pg_temp.id('loja')), 'o registro não diz o tipo');
END $$;

-- 4. abrir: só a gestão, e só o que foi marcado
DO $$
DECLARE x text; v text;
BEGIN
  FOREACH x IN ARRAY ARRAY['recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'gerente_de_fora'] LOOP
    PERFORM pg_temp.confere(pg_temp.abrir(x, pg_temp.aberto('ficha')) LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' abriu a correção');
    PERFORM pg_temp.confere(pg_temp.corrigir(x, pg_temp.aberto('ficha'), '{"nome": "Invadida"}') LIKE 'ERRO:42501:sem_permissao_na_loja%', x || ' corrigiu');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.abrir('dona', gen_random_uuid()) LIKE 'ERRO:42501%' AND pg_temp.srv(format('SELECT public.lgpd_atender_correcao(NULL, %L, ''{}'')', pg_temp.aberto('ficha'))) LIKE 'ERRO:42501%', 'pedido que não existe, ou sem conta');
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia'] LOOP
    v := pg_temp.abrir(x, pg_temp.aberto('ficha'));
    PERFORM pg_temp.confere(v::jsonb->>'situacao' = 'aberto' AND v::jsonb->>'tem_conta' = 'false' AND v::jsonb->'valores'->>'nome' = 'Sem Conta' AND v !~ 'SEGREDO', x || ' não abriu: ' || v);
  END LOOP;
  UPDATE public.lgpd_pedidos_titular SET campos = '{nome}' WHERE id = pg_temp.aberto('ficha');
  v := pg_temp.abrir('dona', pg_temp.aberto('ficha'));
  PERFORM pg_temp.confere(v::jsonb->'valores' = '{"nome": "Sem Conta"}', 'mostrou o que não foi marcado: ' || v);
  UPDATE public.lgpd_pedidos_titular SET campos = '{aniversario,email,nome,telefone}' WHERE id = pg_temp.aberto('ficha');
  v := pg_temp.abrir('dona', pg_temp.aberto('ficha', 'exclusao_na_loja'));
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_nao_e_de_correcao%', 'abriu pedido de apagar como correção: ' || v);
  v := pg_temp.corrigir('dona', pg_temp.aberto('ficha', 'exclusao_na_loja'), '{}');
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_nao_e_de_correcao%', 'atendeu pedido de apagar como correção: ' || v);
  v := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('dona'), pg_temp.aberto('ficha')));
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:pedido_nao_e_de_exclusao%', 'pedido de correção apagou a ficha: ' || v);
END $$;

-- 5. valor errado não grava nada; tudo ou nada; com o plano vencido corrige, e respondido não corrige mais
DO $$
DECLARE r record; v text; v_ped uuid := pg_temp.aberto('ficha'); v_antes public.clients := pg_temp.ficha('ficha');
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '90 days', suspensa_em = now() WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere((SELECT st.access NOT IN ('FULL', 'TRIAL', 'GRACE') FROM public.dz23_plan_state(pg_temp.id('loja')) st), 'o plano da prova não está vencido');
  FOR r IN SELECT * FROM (VALUES ('{"notes": "x"}', 'campo_nao_pedido'), ('{"outro": "x"}', 'campo_nao_pedido'), ('{"nome": " "}', 'nome_invalido'), ('{"nome": null}', 'nome_invalido'),
                                 ('{"email": "sem-arroba"}', 'email_invalido'), ('{"aniversario": "2026-02-30"}', 'aniversario_invalido'), ('{"aniversario": "2999-01-01"}', 'aniversario_invalido'),
                                 ('{"aniversario": "infinity"}', 'aniversario_invalido'), ('{"nome": "Meia", "telefone": "123"}', 'telefone_invalido'),
                                 ('{"nome": "Meia", "telefone": "11977773479"}', 'telefone_ja_cadastrado'), ('[]', 'valores_invalidos')) x (valores, erro) LOOP
    v := pg_temp.corrigir('dona', v_ped, r.valores::jsonb);
    PERFORM pg_temp.confere(v LIKE 'ERRO:%:' || r.erro || '%', r.valores || ' deu ' || v);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', v_ped, '{"nome": "X"}', 'documento') LIKE 'ERRO:22023:conferencia_invalida%', 'conferiu de novo o pedido do balcão');
  PERFORM pg_temp.confere(pg_temp.ficha('ficha') IS NOT DISTINCT FROM v_antes AND pg_temp.aberto('ficha') = v_ped, 'recusa mexeu na ficha ou no pedido');
  v := pg_temp.corrigir('gerencia', v_ped, '{"nome": " Com Nome ", "email": " A@B.co ", "aniversario": "1990-05-10", "telefone": "11977773499"}');
  PERFORM pg_temp.confere(v = 'atendido', 'plano vencido não corrigiu: ' || v);
  PERFORM pg_temp.confere((SELECT c.name = 'Com Nome' AND c.email = 'a@b.co' AND c.birthday = '1990-05-10' AND private.brizu_cadastro_fone_nacional(c.phone) = '11977773499' AND c.notes IS NOT DISTINCT FROM v_antes.notes
                             FROM public.clients c WHERE c.id = pg_temp.id('ficha')), 'a ficha não ficou como pedido');
  PERFORM pg_temp.confere((SELECT p.status = 'atendido' AND p.respondido_por = pg_temp.id('gerencia') AND p.respondido_em = now() FROM public.lgpd_pedidos_titular p WHERE p.id = v_ped), 'pedido errado');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(a.actor_id = pg_temp.id('gerencia') AND a.metadata::text !~ 'Com Nome|Sem Conta|97777|b\.co|1990') FROM public.platform_audit_log a
                            WHERE a.action = 'lgpd.pedido.corrigido' AND a.metadata->>'pedido_id' = v_ped::text), 'registro errado, ou com dado da pessoa');
  PERFORM pg_temp.confere(pg_temp.corrigir('gerencia', v_ped, '{"nome": "Depois"}') = 'ja_respondido' AND (pg_temp.ficha('ficha')).name = 'Com Nome', 'corrigiu depois de respondido');
  PERFORM pg_temp.confere(pg_temp.aberto('ficha', 'exclusao_na_loja') IS NOT NULL, 'corrigir respondeu o pedido de apagar');
END $$;

-- 6. da página: sem conferência não corrige; falar pelo número não serve; vazio responde sem mudar a ficha
DO $$
DECLARE x text; v text; v_ped uuid;
BEGIN
  PERFORM pg_temp.pagina('prova-3478', '11977773479', 'correcao', '{telefone}');
  v_ped := pg_temp.aberto('ficha_da_conta');
  PERFORM pg_temp.confere(v_ped IS NOT NULL, 'a página não abriu a correção');
  FOREACH x IN ARRAY ARRAY[NULL, 'pelo_telefone', 'outra'] LOOP
    v := pg_temp.corrigir('dona', v_ped, '{}', x);
    PERFORM pg_temp.confere(v LIKE 'ERRO:22023:conferencia_invalida%', format('conferência %L: %s', x, v));
  END LOOP;
  -- ficha com conta: telefone e e-mail são da pessoa
  v := pg_temp.corrigir('dona', v_ped, '{"telefone": "11977773488"}', 'documento');
  PERFORM pg_temp.confere(v LIKE 'ERRO:22023:ficha_com_conta%' AND (pg_temp.ficha('ficha_da_conta')).phone = '11977773479', 'trocou o telefone de quem tem conta: ' || v);
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', v_ped, '{}', 'documento') = 'atendido', 'não aceitou "já estava certo"');
  PERFORM pg_temp.confere((SELECT p.conferencia = 'documento' FROM public.lgpd_pedidos_titular p WHERE p.id = v_ped), 'não guardou como conferiu');
END $$;

-- 7. as travas da tabela valem para qualquer caminho
DO $$
DECLARE r record; v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('exclusao_na_loja', NULL::text[], 'atendido', 'documento'), ('correcao', '{nome}', 'anonimizado', 'documento'), ('copia', NULL, 'anonimizado', 'documento'),
                                 ('correcao', '{telefone}', 'atendido', 'pelo_telefone'), ('copia', NULL, 'atendido', 'pelo_telefone'), ('correcao', NULL, 'aberto', 'documento'),
                                 ('correcao', '{cpf}', 'aberto', 'documento'), ('exclusao_na_loja', '{nome}', 'aberto', 'documento')) x (tipo, campos, status, como) LOOP
    BEGIN
      INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, conferencia, tipo, campos, status, respondido_em)
      VALUES (pg_temp.id('loja'), 'Prova', pg_temp.id('mae'), now(), 'balcao', r.como, r.tipo, r.campos, r.status, CASE WHEN r.status <> 'aberto' THEN now() END);
      v := 'passou';
    EXCEPTION WHEN check_violation THEN v := 'recusou'; END;
    PERFORM pg_temp.confere(v = 'recusou', format('a tabela aceitou %s', r));
  END LOOP;
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, conferencia, tipo, campos, status, respondido_em)
  VALUES (pg_temp.id('loja'), 'Prova', pg_temp.id('mae'), now(), 'balcao', 'pelo_telefone', 'correcao', '{nome}', 'atendido', now());
END $$;

-- 8. apagar a ficha encerra a correção aberta; e as listas dizem o tipo
DO $$
DECLARE v jsonb; v_ped uuid;
BEGIN
  PERFORM pg_temp.balcao('dona', 'mae', 'documento', 'correcao', '{outro}');
  PERFORM pg_temp.balcao('dona', 'mae', 'documento', 'exclusao_na_loja', NULL);
  PERFORM pg_temp.balcao('dona', 'filho', 'documento', 'correcao', '{nome}');
  v_ped := pg_temp.aberto('mae');
  v := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('dona'), pg_temp.id('loja')))::jsonb;
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(x->>'tipo' = 'correcao' AND x->'campos' = '["outro"]') FROM jsonb_array_elements(v->'pedidos') x WHERE x->>'id' = v_ped::text), 'a lista não diz o tipo');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('dona'), pg_temp.aberto('mae', 'exclusao_na_loja')))::jsonb->>'situacao' = 'anonimizado', 'não apagou');
  PERFORM pg_temp.confere((SELECT p.status = 'encerrado' AND p.respondido_por IS NULL FROM public.lgpd_pedidos_titular p WHERE p.id = v_ped), 'a correção ficou aberta numa ficha apagada');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_audit_log a WHERE a.action = 'lgpd.pedido.encerrado' AND a.metadata->>'pedido_id' = v_ped::text AND a.metadata->>'motivo' = 'dados_apagados'), 'encerrou sem registro');
  PERFORM pg_temp.confere(pg_temp.aberto('filho') IS NOT NULL, 'encerrou a correção de outra ficha');
END $$;

-- 9. pelo app e ao excluir a conta: a correção aberta não segura o pedido de apagar; e o limite da página é por tipo
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.balcao('dona', 'ficha_da_conta', 'documento', 'correcao', '{nome}');
  v := pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)::text', pg_temp.id('cliente'), pg_temp.id('ficha_da_conta')));
  PERFORM pg_temp.confere(v::jsonb->>'situacao' = 'criado', 'a correção aberta segurou o pedido do app: ' || v);
  DELETE FROM public.lgpd_pedidos_titular WHERE id = pg_temp.aberto('ficha_da_conta', 'exclusao_na_loja');
  DELETE FROM auth.users WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.confere((SELECT p.origem = 'conta_excluida' FROM public.lgpd_pedidos_titular p WHERE p.id = pg_temp.aberto('ficha_da_conta', 'exclusao_na_loja')), 'excluir a conta não abriu o pedido de apagar');
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, status, respondido_em, motivo_recusa)
  SELECT pg_temp.id('loja'), 'Prova', pg_temp.id('ficha'), now(), 'telefone', 'recusado', now(), 'motivo de teste' FROM generate_series(1, 3);
  PERFORM pg_temp.pagina('prova-3478', '11977773499', 'correcao', '{nome}');
  PERFORM pg_temp.confere(pg_temp.aberto('ficha') IS NOT NULL, 'pedidos de apagar gastaram o limite da correção');
END $$;

SELECT 'OK: pedido de correção';
ROLLBACK;
