-- R64 (20261124003409): com o plano vencido, nada novo começa pelas portas que a 20261124003395 deixou de fora, e honrar o combinado
-- passa: responder a quem tem horário marcado, entregar o prêmio conquistado e concluir o atendimento com a baixa do consumo.
-- Suspenso ou bloqueado fecha isso também. Sete estabelecimentos: em dia, em teste, na carência, teste vencido, plano vencido,
-- suspenso e bloqueado. Nada fica gravado.
BEGIN;
CREATE TEMP TABLE lojas(l text PRIMARY KEY, grava boolean, encerra boolean) ON COMMIT DROP; GRANT SELECT ON lojas TO PUBLIC;
INSERT INTO lojas VALUES ('ativa', true, true), ('emteste', true, true), ('carencia', true, true),
  ('teste', false, true), ('plano', false, true), ('suspensa', false, false), ('bloqueada', false, false);
CREATE TEMP TABLE p(k text PRIMARY KEY, v uuid) ON COMMIT DROP; GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT v FROM p WHERE k = _k $f$;
CREATE TEMP TABLE res(ord serial, loja text, grupo text, acao text, veio text) ON COMMIT DROP;
GRANT ALL ON res TO PUBLIC; GRANT ALL ON SEQUENCE res_ord_seq TO PUBLIC;
INSERT INTO p SELECT l || '_' || k, gen_random_uuid() FROM lojas,
  unnest(array['loja', 'dona', 'cliente', 'ficha', 'prof', 'prof2', 'serv', 'serv2', 'serv3', 'premio3', 'prod', 'forn', 'premio', 'conv', 'msg',
               'ag', 'ag2', 'ag3', 'ficha2', 'conv2', 'inb', 'convite', 'pedido', 'devolucao', 'pacote', 'pacote_c']) k;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', k || '-3409@teste.invalid', now(), now(), now()
    FROM p WHERE k ~ '_(dona|cliente)$';
INSERT INTO public.shops(ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone, business_type, created_at,
                         bookings_enabled, active_whatsapp_provider, suspensa_em)
  SELECT ARRAY['barbearia'], pg_temp.v(l || '_loja'), pg_temp.v(l || '_dona'), 'Prova ' || l, 'prova-3409-' || l,
         CASE WHEN l IN ('teste', 'emteste') THEN 'free' ELSE 'pro' END,
         CASE WHEN l IN ('plano', 'carencia') THEN 'past_due' ELSE 'active' END,
         CASE WHEN l = 'emteste' THEN now() + interval '5 days' ELSE now() - interval '10 days' END,
         CASE l WHEN 'teste' THEN NULL WHEN 'emteste' THEN NULL WHEN 'plano' THEN now() - interval '10 days'
                WHEN 'carencia' THEN now() - interval '1 day' ELSE now() + interval '20 days' END,
         'America/Sao_Paulo', 'barbearia', now() - interval '60 days', false, 'meta', CASE WHEN l = 'suspensa' THEN now() END
    FROM lojas;
INSERT INTO public.subscription_overrides(shop_id, new_plan, action, source, reason, granted_by, active)
  VALUES (pg_temp.v('bloqueada_loja'), 'free', 'block', 'manual', 'prova', pg_temp.v('bloqueada_dona'), true);
INSERT INTO public.shop_members(shop_id, user_id, role)
  SELECT pg_temp.v(l || '_loja'), pg_temp.v(l || '_dona'), 'owner'::public.member_role FROM lojas;
INSERT INTO public.professionals(id, shop_id, name, active)
  SELECT pg_temp.v(l || '_' || k), pg_temp.v(l || '_loja'), k, true FROM lojas, unnest(array['prof', 'prof2']) k;
INSERT INTO public.services(id, shop_id, name, price, duration_minutes, active)
  SELECT pg_temp.v(l || '_' || k), pg_temp.v(l || '_loja'), k, 50, 30, true FROM lojas, unnest(array['serv', 'serv2', 'serv3']) k;
INSERT INTO public.professional_services(professional_id, service_id, shop_id)
  SELECT pg_temp.v(l || '_' || k), pg_temp.v(l || '_serv'), pg_temp.v(l || '_loja') FROM lojas, unnest(array['prof', 'prof2']) k;
INSERT INTO public.suppliers(id, shop_id, name) SELECT pg_temp.v(l || '_forn'), pg_temp.v(l || '_loja'), 'Fornecedor' FROM lojas;
INSERT INTO public.products(id, shop_id, name, stock_qty) SELECT pg_temp.v(l || '_prod'), pg_temp.v(l || '_loja'), 'Creme', 10 FROM lojas;
INSERT INTO public.service_consumption_templates(shop_id, service_id, product_id, expected_quantity, unit)
  SELECT pg_temp.v(l || '_loja'), pg_temp.v(l || '_serv'), pg_temp.v(l || '_prod'), 2, 'UN' FROM lojas;
INSERT INTO public.loyalty_rewards(id, shop_id, name, cost_points, kind, service_id)
  SELECT pg_temp.v(l || '_premio'), pg_temp.v(l || '_loja'), 'Corte grátis', 100, 'service', pg_temp.v(l || '_serv2') FROM lojas
  UNION ALL SELECT pg_temp.v(l || '_premio3'), pg_temp.v(l || '_loja'), 'Outro', 100, 'service', pg_temp.v(l || '_serv3') FROM lojas;
INSERT INTO public.clients(id, shop_id, name, phone, user_id)
  SELECT pg_temp.v(l || '_ficha'), pg_temp.v(l || '_loja'), 'Cliente', '5561990000001', pg_temp.v(l || '_cliente') FROM lojas;
INSERT INTO public.whatsapp_conversations(id, shop_id, phone, pipeline_status, assigned_to)
  SELECT pg_temp.v(l || '_conv'), pg_temp.v(l || '_loja'), '5561990000001', 'human_active', pg_temp.v(l || '_dona') FROM lojas;
INSERT INTO public.whatsapp_messages(id, conversation_id, shop_id, direction, body, sent_by)
  SELECT pg_temp.v(l || '_msg'), pg_temp.v(l || '_conv'), pg_temp.v(l || '_loja'), 'outbound', 'já enviada', pg_temp.v(l || '_dona') FROM lojas;
INSERT INTO public.appointments(id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.v(l || '_ag'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_prof'), pg_temp.v(l || '_serv'), pg_temp.v(l || '_ficha'),
         date_trunc('hour', now()) - interval '2 hours', date_trunc('hour', now()) - interval '90 minutes', 'confirmed', 50 FROM lojas;
-- a ficha tem horário amanhã; a outra pessoa só tem um cancelado
INSERT INTO public.clients(id, shop_id, name, phone) SELECT pg_temp.v(l || '_ficha2'), pg_temp.v(l || '_loja'), 'Outra', '5561990000002' FROM lojas;
INSERT INTO public.whatsapp_conversations(id, shop_id, client_id, phone, pipeline_status, assigned_to)
  SELECT pg_temp.v(l || '_conv2'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_ficha2'), '5561990000002', 'human_active', pg_temp.v(l || '_dona') FROM lojas;
INSERT INTO public.whatsapp_messages(id, conversation_id, shop_id, direction, body)
  SELECT pg_temp.v(l || '_inb'), pg_temp.v(l || '_conv'), pg_temp.v(l || '_loja'), 'inbound', 'oi' FROM lojas;
INSERT INTO public.appointments(id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.v(l || '_ag2'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_prof'), pg_temp.v(l || '_serv2'), pg_temp.v(l || '_ficha'),
         now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed'::public.appointment_status, 50 FROM lojas
  UNION ALL
  SELECT pg_temp.v(l || '_ag3'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_prof'), pg_temp.v(l || '_serv2'), pg_temp.v(l || '_ficha2'),
         now() + interval '2 days', now() + interval '2 days 30 minutes', 'canceled'::public.appointment_status, 50 FROM lojas;
INSERT INTO public.loyalty_accounts(shop_id, client_id, points) SELECT pg_temp.v(l || '_loja'), pg_temp.v(l || '_ficha'), 500 FROM lojas;
INSERT INTO public.convites_de_equipe(id, shop_id, email, papel, token_hash, criado_por, expira_em)
  SELECT pg_temp.v(l || '_convite'), pg_temp.v(l || '_loja'), 'antigo-' || l || '@teste.invalid', 'admin', 'hash-3409-' || l,
         pg_temp.v(l || '_dona'), now() + interval '7 days' FROM lojas;
INSERT INTO public.lgpd_pedidos_titular(id, user_id, shop_id, loja_nome, client_id, prazo_em)
  SELECT pg_temp.v(l || '_pedido'), pg_temp.v(l || '_cliente'), pg_temp.v(l || '_loja'), 'Prova', pg_temp.v(l || '_ficha'), now() + interval '15 days' FROM lojas;
INSERT INTO public.service_packages(id, shop_id, name) SELECT pg_temp.v(l || '_pacote'), pg_temp.v(l || '_loja'), 'Pacote' FROM lojas;
INSERT INTO public.client_packages(id, shop_id, client_id, package_id, total_sessions)
  SELECT pg_temp.v(l || '_pacote_c'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_ficha'), pg_temp.v(l || '_pacote'), 5 FROM lojas;
INSERT INTO storage.objects(bucket_id, name) SELECT 'shop-assets', 'gallery/' || pg_temp.v(l || '_loja') || '/antiga.webp' FROM lojas;
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.papel(_loja text, _quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object(
    'sub', CASE WHEN _quem <> 'servidor' THEN pg_temp.v(_loja || '_' || _quem) END,
    'role', CASE WHEN _quem = 'servidor' THEN 'service_role' ELSE 'authenticated' END))::text, true);
  EXECUTE 'SET LOCAL ROLE ' || CASE WHEN _quem = 'servidor' THEN 'service_role' ELSE 'authenticated' END;
END $f$;
-- cada tentativa é desfeita; {nome} vira o id daquele estabelecimento
CREATE FUNCTION pg_temp.tenta(_loja text, _grupo text, _quem text, _acao text, _sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text; n bigint;
BEGIN
  _sql := regexp_replace(_sql, '\{(\w+)\}', '(SELECT v FROM p WHERE k=''' || _loja || '_\1'')', 'g');
  PERFORM pg_temp.papel(_loja, _quem);
  BEGIN
    IF _sql ~* '^\s*select' THEN EXECUTE _sql INTO v; v := 'devolveu ' || coalesce(left(v, 110), 'nulo');
    ELSE EXECUTE _sql; GET DIAGNOSTICS n = ROW_COUNT; v := n || ' linha(s)'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ999', MESSAGE = v;
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN v := 'PASSOU ' || SQLERRM;
    WHEN OTHERS THEN v := 'recusou ' || SQLSTATE || ' ' || left(SQLERRM, 90); END;
  RESET ROLE;
  INSERT INTO res(loja, grupo, acao, veio) VALUES (_loja, _grupo, _acao, v);
END $f$;

SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE l text; BEGIN FOR l IN SELECT x.l FROM lojas x LOOP
  -- começa coisa nova
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'consumo do serviço', 'SELECT (public.replace_service_consumption_templates({loja},{serv2},jsonb_build_array(jsonb_build_object(''product_id'',{prod},''expected_quantity'',1)))=1)::text');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'criar prêmio', 'INSERT INTO public.loyalty_rewards(shop_id,name,cost_points) VALUES({loja},''Novo'',50)');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'editar prêmio', 'UPDATE public.loyalty_rewards SET cost_points=10 WHERE id={premio}');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'trocar o serviço do prêmio', 'UPDATE public.loyalty_rewards SET service_id={serv} WHERE id={premio}');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'tirar o serviço do prêmio à mão', 'UPDATE public.loyalty_rewards SET service_id=NULL WHERE id={premio}');
  PERFORM pg_temp.tenta(l, 'novo', 'dona', 'mandar arquivo no WhatsApp', 'SELECT novo::text FROM public.abrir_pedido_de_midia_whatsapp({conv},''foto.png'',''image/png'',''image'',repeat(''a'',64))');
  PERFORM pg_temp.tenta(l, 'novo', 'dona', 'enviar foto', 'INSERT INTO storage.objects(bucket_id,name) VALUES(''shop-assets'',''gallery/''||{loja}||''/nova.webp'')');
  PERFORM pg_temp.tenta(l, 'novo', 'dona', 'trocar foto', 'UPDATE storage.objects SET metadata=''{"a":1}'' WHERE bucket_id=''shop-assets'' AND name=''gallery/''||{loja}||''/antiga.webp''');
  PERFORM pg_temp.tenta(l, 'novo', 'dona', 'escrever a quem não tem horário', 'SELECT (message_id IS NOT NULL)::text FROM public.enqueue_whatsapp_reply({conv2},gen_random_uuid(),''oi'')');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'gravar mensagem direto a quem não tem horário', 'INSERT INTO public.whatsapp_messages(conversation_id,shop_id,direction,body,sent_by) VALUES({conv2},{loja},''outbound'',''oi'',{dona})');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'arquivo a quem tem horário', 'INSERT INTO public.whatsapp_messages(conversation_id,shop_id,direction,media_type,sent_by) VALUES({conv},{loja},''outbound'',''image'',{dona})');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'resposta automática a quem tem horário', 'SELECT (message_id IS NOT NULL)::text FROM public.enqueue_system_whatsapp_reply({loja},{conv},{inb},''oi'')');
  PERFORM pg_temp.tenta(l, 'novo', 'servidor', 'desativar e editar o prêmio junto', 'UPDATE public.loyalty_rewards SET active=false, cost_points=1 WHERE id={premio}');
  -- encerra ou honra o combinado: vencido pode, suspenso e bloqueado não
  PERFORM pg_temp.tenta(l, 'encerra', 'dona', 'responder a quem tem horário', 'SELECT (message_id IS NOT NULL)::text FROM public.enqueue_whatsapp_reply({conv},gen_random_uuid(),''oi'')');
  PERFORM pg_temp.tenta(l, 'encerra', 'servidor', 'entregar o prêmio conquistado', 'SELECT (o_redemption_id IS NOT NULL)::text FROM public.redeem_reward_safe({loja},{ficha},{premio},{ag2},NULL,{dona},''chave-prova-3409'')');
  PERFORM pg_temp.tenta(l, 'encerra', 'servidor', 'desativar prêmio', 'UPDATE public.loyalty_rewards SET active=false WHERE id={premio}');
  -- livre em qualquer situação
  -- concluir: o banco baixa o consumo, e quem recusa no suspenso é o servidor, por brizu_pode_encerrar, antes de chamar:
  -- plano-vencido-encerra-o-que-existe.sql prova a resposta, e tests/unit/matriz-de-papeis-servidor.test.ts, que ele obedece
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'concluir com a baixa do consumo', 'SELECT (count(*)>0)::text FROM public.complete_appointment_with_consumption({ag},{dona})');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'importar foto pela plataforma', 'INSERT INTO public.shop_photos(shop_id,url) VALUES({loja},''https://exemplo.invalid/foto.webp'')');
  PERFORM pg_temp.tenta(l, 'livre', 'dona', 'tirar serviço do profissional', 'DELETE FROM public.professional_services WHERE professional_id={prof2} AND service_id={serv}');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'esvaziar o consumo do serviço', 'SELECT (public.replace_service_consumption_templates({loja},{serv},''[]''::jsonb)=0)::text');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'cancelar convite', 'DELETE FROM public.convites_de_equipe WHERE id={convite}');
  PERFORM pg_temp.tenta(l, 'livre', 'dona', 'repetir mensagem que já entrou', 'SELECT (message_id={msg})::text FROM public.enqueue_whatsapp_reply({conv},{msg},''já enviada'')');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'mensagem automática', 'INSERT INTO public.whatsapp_messages(conversation_id,shop_id,direction,body) VALUES({conv},{loja},''outbound'',''automática'')');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'mensagem do cliente chega', 'INSERT INTO public.whatsapp_messages(conversation_id,shop_id,direction,body) VALUES({conv},{loja},''inbound'',''oi'')');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'mudar telefone e nome', 'UPDATE public.shops SET name=''Outro'', phone=''5561990000009'' WHERE id={loja}');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'apagar serviço usado em prêmio', 'DELETE FROM public.services WHERE id={serv3}');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'apagar profissional', 'DELETE FROM public.professionals WHERE id={prof2}');
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'anonimizar a ficha (LGPD)', 'SELECT (public.lgpd_anonimizar_ficha({dona},{pedido})->>''situacao''=''anonimizado'')::text');
  -- o pedido foi criado nesta transação, e aí o banco confere a loja dele de novo: solto antes, como no pedido antigo
  PERFORM pg_temp.tenta(l, 'livre', 'servidor', 'apagar o estabelecimento', 'UPDATE public.lgpd_pedidos_titular SET shop_id=NULL WHERE id={pedido}; DELETE FROM public.shops WHERE id={loja}');
END LOOP; END $$;

-- do atendimento marcado ao dinheiro de volta, na mesma transação
DO $$ DECLARE l text; c uuid; r jsonb; v text; BEGIN FOR l IN SELECT x.l FROM lojas x WHERE x.encerra LOOP BEGIN
  v := '';
  PERFORM pg_temp.papel(l, 'servidor');
  PERFORM public.complete_appointment_with_consumption(pg_temp.v(l || '_ag'), pg_temp.v(l || '_dona'));
  v := v || 'estoque ' || (SELECT stock_qty::int FROM public.products WHERE id = pg_temp.v(l || '_prod')) || '; ';
  RESET ROLE; PERFORM pg_temp.papel(l, 'dona');
  SELECT to_jsonb(x) INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.v(l || '_loja'), pg_temp.v(l || '_ag')) x;
  c := (r ->> 'comanda_id')::uuid;
  SELECT to_jsonb(x) INTO r FROM public.dz23_close_comanda(pg_temp.v(l || '_loja'), c, 'pix') x;
  v := v || 'fechou ' || (r ->> 'ok') || '; ';
  SELECT to_jsonb(x) INTO r FROM public.brizu_usar_sessao_do_pacote(pg_temp.v(l || '_pacote_c'), gen_random_uuid()) x;
  v := v || 'pacote ' || (r ->> 'ok') || '; ';
  r := public.brizu_devolver_no_balcao(c, 1000, 'pix', 'não gostou', pg_temp.v(l || '_devolucao'));
  v := v || 'devolveu ' || (r ->> 'ok') || '; ';
  r := public.brizu_desfazer_devolucao(pg_temp.v(l || '_devolucao'));
  v := v || 'desfez ' || (r ->> 'ok');
  RAISE EXCEPTION USING ERRCODE = 'ZZ998', MESSAGE = v;
 EXCEPTION WHEN SQLSTATE 'ZZ998' THEN v := SQLERRM; WHEN OTHERS THEN v := v || 'ERRO ' || SQLSTATE || ' ' || SQLERRM; END;
 RESET ROLE; INSERT INTO res(loja, grupo, acao, veio) VALUES (l, 'dinheiro', 'do atendimento à devolução', v); END LOOP; END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s em %s: %s', r.acao, r.loja, r.veio), E'\n' ORDER BY r.ord) INTO v
    FROM res r JOIN lojas x ON x.l = r.loja
   WHERE r.grupo <> 'dinheiro'
     AND (r.veio ~ '^PASSOU (devolveu true$|[1-9][0-9]* linha)')
         <> CASE r.grupo WHEN 'novo' THEN x.grava WHEN 'encerra' THEN x.encerra ELSE true END;
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU:\n%', v; END IF;
  IF (SELECT count(*) FROM res WHERE grupo <> 'dinheiro') <> 7 * 29 THEN
    RAISE EXCEPTION 'FALHOU: faltou caso, vieram %', (SELECT count(*) FROM res WHERE grupo <> 'dinheiro'); END IF;
  -- a recusa é a do plano, e não um erro qualquer que também barraria
  SELECT string_agg(format('%s em %s: %s', r.acao, r.loja, r.veio), E'\n' ORDER BY r.ord) INTO v
    FROM res r WHERE r.grupo IN ('novo', 'encerra') AND r.veio NOT LIKE 'PASSOU%'
     AND r.veio !~ 'shop_is_read_only|row-level security';
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU (recusa por outro motivo):\n%', v; END IF;
  SELECT string_agg(loja || ': ' || veio, E'\n') INTO v FROM res
   WHERE grupo = 'dinheiro' AND veio <> 'estoque 8; fechou true; pacote true; devolveu true; desfez true';
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU (dinheiro):\n%', v; END IF;
  IF (SELECT count(*) FROM res WHERE grupo = 'dinheiro') <> 5 THEN RAISE EXCEPTION 'FALHOU: faltou estabelecimento no dinheiro'; END IF;
END $$;
SELECT 'plano na gravação: OK' AS resultado;
ROLLBACK;
