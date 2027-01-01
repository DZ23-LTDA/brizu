-- A plataforma corrige pelo pedido, sem gestão com acesso (20261124003740): só o que a pessoa pediu, campo a campo, e o resto
-- fica aberto. Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- como o servidor; ERRO:SQLSTATE:mensagem quando recusa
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
CREATE FUNCTION pg_temp.abrir(_quem text, _p uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_plataforma_abrir_correcao(%L, %L)::text', pg_temp.id(_quem), _p))
$f$;
CREATE FUNCTION pg_temp.corrigir(_quem text, _p uuid, _campo text, _conf text DEFAULT 'documento', _just text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_plataforma_corrigir(%L, %L, %L, %L, %L)::text', pg_temp.id(_quem), _p, _campo, _conf, _just))
$f$;
CREATE FUNCTION pg_temp.situacao(_p uuid, _campo text) RETURNS text LANGUAGE sql AS $f$
  SELECT c->>'situacao' FROM jsonb_array_elements((pg_temp.abrir('plataforma', _p)::jsonb)->'campos') AS c WHERE c->>'campo' = _campo
$f$;
-- ficha e pedido de correção novos, pela página
CREATE FUNCTION pg_temp.pedido(_campos text[], _fone text, _conta uuid DEFAULT NULL, _aniversario date DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_ficha uuid; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, email, birthday, notes, auth_user_id)
  VALUES (pg_temp.id('loja'), 'Nome Velho', _fone, 'velho@teste.invalid', _aniversario, 'SEGREDO-DA-FICHA', _conta) RETURNING id INTO v_ficha;
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, criado_em, origem, tipo, campos)
  VALUES (pg_temp.id('loja'), 'Prova 3740', v_ficha, now() + interval '15 days', now() - interval '1 day', 'telefone', 'correcao', _campos)
  RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.anotar(_fone text, _valores jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.srv(format('SELECT public.lgpd_anotar_valores_do_pedido(%L, %L, %L)::text', 'prova-3740', _fone, _valores))
$f$;
-- bloqueia a gestão por um ano desde anteontem, com o registro que o app grava: é bloqueio de antes do pedido
CREATE FUNCTION pg_temp.bloqueia(_menos text DEFAULT '') RETURNS void LANGUAGE sql AS $f$
  UPDATE auth.users SET banned_until = now() - interval '2 days' + interval '8760 hours'
   WHERE id IN (SELECT id FROM ids WHERE nome IN ('dona', 'socia', 'administracao', 'gerencia') AND nome <> _menos);
  UPDATE auth.users SET banned_until = NULL WHERE id = pg_temp.id(_menos);
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, created_at, metadata)
  SELECT 'user.banned', pg_temp.id('plataforma'), id, now() - interval '2 days' + interval '5 seconds', '{"duration": "8760h"}'
    FROM ids WHERE nome IN ('dona', 'socia', 'administracao', 'gerencia');
$f$;

DO $$
DECLARE v_id uuid; x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH x IN ARRAY ARRAY['plataforma', 'dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_id, 'prova-3740-' || x || '@teste.invalid', now());
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3740', 'prova-3740') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('loja', v_id);
  INSERT INTO private.lgpd_gestao_mudou VALUES (v_id, now() - interval '20 days');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_id, pg_temp.id('dona'), 'owner'), (v_id, pg_temp.id('socia'), 'owner'), (v_id, pg_temp.id('administracao'), 'admin'),
    (v_id, pg_temp.id('gerencia'), 'manager'), (v_id, pg_temp.id('recepcao'), 'reception'), (v_id, pg_temp.id('profissional'), 'professional');
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. só o servidor executa; as de dentro, ninguém
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_anotar_valores_do_pedido(text, text, jsonb)', 'public.lgpd_plataforma_abrir_correcao(uuid, uuid)',
                           'public.lgpd_plataforma_corrigir(uuid, uuid, text, text, text)', 'public.lgpd_reservar_aviso_de_correcao()',
                           'public.lgpd_aviso_de_correcao_entregue(uuid)', 'public.lgpd_avisos_de_correcao_sem_entrega(uuid)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['private.lgpd_apagar_valores_pedidos()', 'private.lgpd_situacao_do_campo(public.lgpd_pedidos_titular, public.clients, text)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('service_role', f, 'EXECUTE'), 'interna aberta: ' || f);
  END LOOP;
END $$;

-- 2. o que a pessoa pede: só o marcado, só no pedido aberto pela página, e nada é contado a quem chama
DO $$
DECLARE v uuid; w uuid;
BEGIN
  v := pg_temp.pedido(ARRAY['nome', 'telefone'], '11911110001');
  PERFORM pg_temp.confere(pg_temp.anotar('5511911110001', '{"nome": " Nome Novo ", "telefone": "5511922220001", "aniversario": "1990-01-01"}') = '', 'anotar respondeu algo');
  PERFORM pg_temp.confere((SELECT valores = '{"nome": "Nome Novo", "telefone": "5511922220001"}' FROM public.lgpd_pedidos_titular WHERE id = v),
    'valores anotados: só os marcados e sem espaços');
  PERFORM pg_temp.confere(pg_temp.anotar('5511911119999', '{"nome": "Ninguem"}') = '', 'telefone sem ficha responde igual');
  PERFORM pg_temp.confere(pg_temp.anotar('5511911110001', ('{"nome": "' || repeat('a', 121) || '"}')::jsonb) LIKE 'ERRO:22023:nome_invalido', 'nome longo');
  PERFORM pg_temp.confere(pg_temp.anotar('5511911110001', '{"aniversario": "2999-01-01"}') LIKE 'ERRO:22023:aniversario_invalido', 'data futura');
  PERFORM pg_temp.confere(pg_temp.anotar('5511911110001', '{"telefone": "123"}') LIKE 'ERRO:22023:telefone_invalido', 'telefone torto');
  -- pedido do balcão não recebe valor de quem só provou o celular
  SET LOCAL session_replication_role = replica;
  UPDATE public.lgpd_pedidos_titular SET origem = 'balcao', conferencia = 'documento', valores = NULL WHERE id = v;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.anotar('5511911110001', '{"nome": "Outro"}');
  PERFORM pg_temp.confere((SELECT valores IS NULL FROM public.lgpd_pedidos_titular WHERE id = v), 'balcão recebeu valor da página');
END $$;

-- 3. com alguém da gestão com acesso, ou sem ser a plataforma, nada acontece
DO $$
DECLARE v uuid; x text; antes jsonb;
BEGIN
  v := pg_temp.pedido(ARRAY['nome'], '11911110002');
  PERFORM pg_temp.anotar('5511911110002', '{"nome": "Nome Novo"}');
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia'] LOOP
    PERFORM pg_temp.bloqueia(x);
    PERFORM pg_temp.confere(pg_temp.abrir('plataforma', v) = '{"situacao": "gestao_com_acesso"}', 'abriu com ' || x);
    PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome') = '{"situacao": "gestao_com_acesso"}', 'corrigiu com ' || x);
    PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, NULL, NULL) = '{"situacao": "gestao_com_acesso"}', 'deixou aberto com ' || x);
  END LOOP;
  PERFORM pg_temp.bloqueia();
  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho'] LOOP
    PERFORM pg_temp.confere(pg_temp.abrir(x, v) LIKE 'ERRO:42501:so_super_admin', x || ' abriu');
    PERFORM pg_temp.confere(pg_temp.corrigir(x, v, 'nome') LIKE 'ERRO:42501:so_super_admin', x || ' corrigiu');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_avisos_de_correcao_sem_entrega(%L)::text', pg_temp.id('dona')))
    LIKE 'ERRO:42501:so_super_admin', 'dona viu os avisos');
  PERFORM pg_temp.confere((SELECT name = 'Nome Velho' FROM public.clients c JOIN public.lgpd_pedidos_titular p ON p.client_id = c.id WHERE p.id = v),
    'nome mudou sem poder');
END $$;

-- 4. a plataforma vê só o marcado, e corrige um campo por vez; o pedido fecha quando todos foram corrigidos
DO $$
DECLARE v uuid; r text; v_ficha uuid;
BEGIN
  PERFORM pg_temp.bloqueia();
  v := pg_temp.pedido(ARRAY['nome', 'telefone', 'email'], '11911110003');
  SELECT client_id INTO v_ficha FROM public.lgpd_pedidos_titular WHERE id = v;
  PERFORM pg_temp.anotar('5511911110003', '{"nome": "Nome Novo", "telefone": "5511922220003"}');
  r := pg_temp.abrir('plataforma', v);
  PERFORM pg_temp.confere(r NOT LIKE '%SEGREDO-DA-FICHA%', 'abriu a ficha');
  PERFORM pg_temp.confere(r LIKE '%"hoje": "Nome Velho"%' AND r LIKE '%"pedido": "Nome Novo"%' AND r NOT LIKE '%"campo": "aniversario"%',
    'o que aparece: ' || r);
  -- sem conferir o documento, ou conferindo de outro jeito, não corrige
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome', NULL) LIKE 'ERRO:22023:conferencia_invalida', 'sem conferência');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome', 'pessoalmente') LIKE 'ERRO:22023:conferencia_invalida', 'pessoalmente');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'aniversario') LIKE 'ERRO:22023:campo_nao_pode', 'campo não marcado');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome') = '{"situacao": "corrigido"}', 'nome');
  PERFORM pg_temp.confere((SELECT status = 'aberto' AND corrigidos = ARRAY['nome'] AND aviso IS NULL AND NOT pela_plataforma
    AND valores = '{"telefone": "5511922220003"}' AND conferencia = 'documento' FROM public.lgpd_pedidos_titular WHERE id = v), 'parcial');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome', NULL) LIKE 'ERRO:22023:campo_nao_pode', 'corrigir de novo');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'telefone', NULL) = '{"situacao": "corrigido"}', 'telefone');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'email', NULL) = '{"situacao": "atendido"}', 'e-mail');
  PERFORM pg_temp.confere((SELECT name = 'Nome Novo' AND phone = '11922220003' AND email IS NULL AND notes = 'SEGREDO-DA-FICHA'
    FROM public.clients WHERE id = v_ficha), 'a ficha');
  PERFORM pg_temp.confere((SELECT status = 'atendido' AND valores IS NULL AND pela_plataforma AND respondido_por = pg_temp.id('plataforma')
    AND aviso = 'corrigido' AND aviso_situacao = 'pendente' FROM public.lgpd_pedidos_titular WHERE id = v), 'o pedido fechado');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE metadata::text ~ '(Nome Novo|Nome Velho|922220003|velho@teste)'),
    'valor na auditoria');
  PERFORM pg_temp.confere((SELECT count(*) = 3 FROM public.platform_audit_log
    WHERE action = 'lgpd.pedido.corrigido_pela_plataforma' AND metadata->>'pedido_id' = v::text), 'três registros');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome') = '{"situacao": "ja_respondido"}', 'já respondido');
END $$;

-- 5. o que só o estabelecimento decide fica aberto, sem valor na tela
DO $$
DECLARE v uuid; r text;
BEGIN
  PERFORM pg_temp.bloqueia();
  -- número de outra ficha, conta própria, maioridade cruzada, sem valor e "outro"
  PERFORM pg_temp.pedido(ARRAY['nome'], '11911110010');
  v := pg_temp.pedido(ARRAY['telefone', 'outro', 'nome'], '11911110011');
  PERFORM pg_temp.anotar('5511911110011', '{"telefone": "5511911110010"}');
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'telefone') = 'da_gestao', 'número de outra ficha');
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'outro') = 'da_gestao', 'outro');
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'nome') = 'sem_valor', 'sem valor');
  PERFORM pg_temp.confere(pg_temp.abrir('plataforma', v) NOT LIKE '%911110010%', 'mostrou o número de outra ficha');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'telefone') LIKE 'ERRO:22023:campo_nao_pode', 'trocou para número repetido');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'outro') LIKE 'ERRO:22023:campo_nao_pode', 'corrigiu outro');

  v := pg_temp.pedido(ARRAY['telefone', 'email'], '11911110012', pg_temp.id('cliente'));
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'telefone') = 'com_conta' AND pg_temp.situacao(v, 'email') = 'com_conta', 'ficha com conta');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'email') LIKE 'ERRO:22023:campo_nao_pode', 'e-mail de conta');

  v := pg_temp.pedido(ARRAY['aniversario'], '11911110013', NULL, (now() - interval '30 years')::date);
  PERFORM pg_temp.anotar('5511911110013', jsonb_build_object('aniversario', (now() - interval '10 years')::date));
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'aniversario') = 'da_gestao', 'passou a ser menor');
  PERFORM pg_temp.anotar('5511911110013', jsonb_build_object('aniversario', (now() - interval '25 years')::date));
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'aniversario') = '{"situacao": "atendido"}', 'aniversário de adulto');

  v := pg_temp.pedido(ARRAY['aniversario'], '11911110014', NULL, (now() - interval '12 years')::date);
  PERFORM pg_temp.anotar('5511911110014', jsonb_build_object('aniversario', (now() - interval '20 years')::date));
  PERFORM pg_temp.confere(pg_temp.situacao(v, 'aniversario') = 'da_gestao', 'deixou de ser menor');
END $$;

-- 6. gestão que mudou depois do pedido exige justificativa; deixar aberto avisa uma vez e devolve o contato
DO $$
DECLARE v uuid; r jsonb;
BEGIN
  PERFORM pg_temp.bloqueia();
  v := pg_temp.pedido(ARRAY['nome'], '11911110020');
  PERFORM pg_temp.anotar('5511911110020', '{"nome": "Nome Novo"}');
  UPDATE private.lgpd_gestao_mudou SET mudou_em = now() WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome') LIKE 'ERRO:22023:justificativa_obrigatoria', 'sem justificativa');
  r := pg_temp.corrigir('plataforma', v, NULL, NULL)::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'aberto' AND r->'contato'->>'nome' = 'Prova 3740', 'contato');
  PERFORM pg_temp.corrigir('plataforma', v, NULL, NULL);
  PERFORM pg_temp.confere((SELECT count(*) = 1 FROM public.platform_audit_log
    WHERE action = 'lgpd.pedido.deixado_aberto' AND metadata->>'pedido_id' = v::text), 'avisou duas vezes');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(actor_id = pg_temp.id('plataforma') AND metadata = jsonb_build_object('pedido_id', v))
    FROM public.platform_audit_log
    WHERE action = 'lgpd.pedido.contato_do_estabelecimento_visto' AND metadata->>'pedido_id' = v::text), 'cada consulta do telefone registrada, sem o número');
  PERFORM pg_temp.confere((SELECT aviso = 'aberto' AND status = 'aberto' FROM public.lgpd_pedidos_titular WHERE id = v), 'aviso de aberto');
  PERFORM pg_temp.confere(pg_temp.corrigir('plataforma', v, 'nome', 'documento', 'Conferi o documento com a pessoa') = '{"situacao": "atendido"}',
    'com justificativa');
  PERFORM pg_temp.confere((SELECT plataforma_justificativa = 'Conferi o documento com a pessoa' AND aviso = 'corrigido' AND aviso_situacao = 'pendente'
    FROM public.lgpd_pedidos_titular WHERE id = v), 'justificativa e aviso');
  UPDATE private.lgpd_gestao_mudou SET mudou_em = now() - interval '20 days' WHERE shop_id = pg_temp.id('loja');
END $$;

-- 7. o valor pedido sai em qualquer fechamento
DO $$
DECLARE v uuid;
BEGIN
  v := pg_temp.pedido(ARRAY['nome'], '11911110030');
  PERFORM pg_temp.anotar('5511911110030', '{"nome": "Nome Novo"}');
  UPDATE public.lgpd_pedidos_titular SET status = 'cancelado', respondido_em = now() WHERE id = v;
  PERFORM pg_temp.confere((SELECT valores IS NULL FROM public.lgpd_pedidos_titular WHERE id = v), 'ficou o valor no cancelado');
  -- o aviso de "segue aberto" que não saiu morre com o fechamento
  v := pg_temp.pedido(ARRAY['outro'], '11911110031');
  PERFORM pg_temp.bloqueia();
  PERFORM pg_temp.corrigir('plataforma', v, NULL, NULL);
  UPDATE public.lgpd_pedidos_titular SET status = 'cancelado', respondido_em = now() WHERE id = v;
  PERFORM pg_temp.confere((SELECT aviso IS NULL AND aviso_situacao IS NULL FROM public.lgpd_pedidos_titular WHERE id = v),
    'ficou o aviso de segue aberto');
  -- o que já falhou também sai da lista de quem não foi avisado
  v := pg_temp.pedido(ARRAY['outro'], '11911110032');
  PERFORM pg_temp.corrigir('plataforma', v, NULL, NULL);
  UPDATE public.lgpd_pedidos_titular SET aviso_situacao = 'falhou' WHERE id = v;
  UPDATE public.lgpd_pedidos_titular SET status = 'cancelado', respondido_em = now() WHERE id = v;
  PERFORM pg_temp.confere((SELECT aviso IS NULL AND aviso_situacao IS NULL FROM public.lgpd_pedidos_titular WHERE id = v),
    'ficou o aviso falho de segue aberto');
END $$;

-- 8. o aviso sai no horário do estabelecimento, um de cada vez, e só a entrega o marca como enviado. O relógio em si é da
-- 20261124003507: aqui a regra de horário é trocada dentro da transação, que desfaz tudo
CREATE OR REPLACE FUNCTION private.lgpd_hora_de_avisar(_fuso text, _agora timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $f$ SELECT false $f$;
DO $$
BEGIN
  UPDATE public.lgpd_pedidos_titular SET aviso_situacao = 'enviado' WHERE aviso_situacao = 'pendente' AND shop_id <> pg_temp.id('loja');
  SET LOCAL ROLE service_role;
  PERFORM 1 FROM public.lgpd_reservar_aviso_de_correcao();
  PERFORM pg_temp.confere(NOT FOUND, 'avisou fora do horário');
  RESET ROLE;
END $$;
CREATE OR REPLACE FUNCTION private.lgpd_hora_de_avisar(_fuso text, _agora timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $f$ SELECT _fuso IS NOT NULL $f$;
DO $$
DECLARE r record; n integer := 0;
BEGIN
  SET LOCAL ROLE service_role;
  LOOP
    SELECT * INTO r FROM public.lgpd_reservar_aviso_de_correcao();
    EXIT WHEN NOT FOUND;
    n := n + 1;
    PERFORM pg_temp.confere(r.aviso IN ('corrigido', 'aberto') AND r.loja = 'Prova 3740' AND r.slug = 'prova-3740', 'aviso torto');
    IF n = 1 THEN
      PERFORM public.lgpd_aviso_de_correcao_entregue(r.id);
    END IF;
    EXIT WHEN n > 20;
  END LOOP;
  RESET ROLE;
  PERFORM pg_temp.confere(n >= 2 AND n <= 20, 'avisos reservados: ' || n);
  PERFORM pg_temp.confere((SELECT count(*) FILTER (WHERE aviso_situacao = 'enviado') = 1
    AND count(*) FILTER (WHERE aviso_situacao = 'falhou') = n - 1
    FROM public.lgpd_pedidos_titular WHERE shop_id = pg_temp.id('loja') AND aviso IS NOT NULL), 'um enviado, o resto como falho');
  PERFORM pg_temp.confere(jsonb_array_length(pg_temp.srv(format('SELECT public.lgpd_avisos_de_correcao_sem_entrega(%L)::text',
    pg_temp.id('plataforma')))::jsonb) >= n - 1, 'a plataforma vê os que falharam');
END $$;

-- 9. número em duas fichas (mãe e filha): não há como saber de quem é o valor, e nada é anotado
DO $$
DECLARE a uuid; b uuid;
BEGIN
  a := pg_temp.pedido(ARRAY['nome'], '11911110040');
  -- o índice único só deixa repetir o número em ficha que está em conciliação
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET telefone_em_conciliacao = true WHERE phone = '11911110040';
  SET LOCAL session_replication_role = origin;
  b := pg_temp.pedido(ARRAY['nome'], '11911110040');
  PERFORM pg_temp.anotar('5511911110040', '{"nome": "Nome Novo"}');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(valores IS NULL) FROM public.lgpd_pedidos_titular WHERE id IN (a, b)),
    'valor anotado com o número em duas fichas');
END $$;

-- 10. o aviso de "segue aberto" manda pedir para apagar: isso funciona sem ninguém do estabelecimento
DO $$
DECLARE v_ficha uuid; v uuid; r text;
BEGIN
  PERFORM pg_temp.bloqueia();
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Quer Apagar', '11911110050') RETURNING id INTO v_ficha;
  SET LOCAL session_replication_role = origin;
  r := pg_temp.srv(format('SELECT public.lgpd_pedir_pelo_telefone(%L, %L, %L)::text', 'prova-3740', '5511911110050', 'exclusao_na_loja'));
  PERFORM pg_temp.confere(r NOT LIKE 'ERRO:%', 'pedido de apagar recusado: ' || r);
  SELECT id INTO v FROM public.lgpd_pedidos_titular WHERE client_id = v_ficha AND tipo = 'exclusao_na_loja' AND status = 'aberto';
  PERFORM pg_temp.confere(v IS NOT NULL, 'pedido de apagar não foi criado');
  r := pg_temp.srv(format('SELECT public.lgpd_plataforma_atender(%L, %L, %L, %L)', pg_temp.id('plataforma'), v, 'apagar', 'documento'));
  PERFORM pg_temp.confere(r = 'anonimizado', 'a plataforma não apagou: ' || r);
  PERFORM pg_temp.confere((SELECT status = 'anonimizado' AND pela_plataforma FROM public.lgpd_pedidos_titular WHERE id = v)
    AND (SELECT anonimizada_em IS NOT NULL FROM public.clients WHERE id = v_ficha), 'não ficou apagado');
END $$;

ROLLBACK;
