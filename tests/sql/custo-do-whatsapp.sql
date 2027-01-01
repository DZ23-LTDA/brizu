-- Custo de WhatsApp por estabelecimento (20261124003741): só o servidor, tarifa só da plataforma, e só mensagem de saída que
-- não falhou. Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.definir(_quem text, _centavos numeric) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.brizu_plataforma_definir_tarifa_whatsapp((SELECT id FROM ids WHERE nome = _quem), _centavos);
    RESET ROLE;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
END $f$;
GRANT SELECT ON ids TO service_role;

DO $$
DECLARE v_id uuid; x text; v_conversa uuid; v_mes date := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date; r jsonb; f text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH x IN ARRAY ARRAY['plataforma', 'dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_id, 'prova-3741-' || x || '@teste.invalid', now());
    INSERT INTO ids VALUES (x, v_id);
  END LOOP;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova 3741', 'prova-3741') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('loja', v_id);
  v_conversa := gen_random_uuid();
  -- duas enviadas neste mês, uma que falhou, uma recebida e uma do mês passado
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, status, created_at) VALUES
    (v_conversa, v_id, 'outbound', 'sent', now()), (v_conversa, v_id, 'outbound', 'read', now()),
    (v_conversa, v_id, 'outbound', 'failed', now()), (v_conversa, v_id, 'inbound', 'delivered', now()),
    (v_conversa, v_id, 'outbound', 'sent', (v_mes::timestamp - interval '1 day') AT TIME ZONE 'America/Sao_Paulo');
  SET LOCAL session_replication_role = origin;

  FOREACH f IN ARRAY ARRAY['public.brizu_plataforma_definir_tarifa_whatsapp(uuid, numeric)', 'public.brizu_plataforma_whatsapp_do_mes(date)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE') AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.brizu_tarifa_whatsapp', 'SELECT'), 'tabela aberta');

  DELETE FROM private.brizu_tarifa_whatsapp;
  r := public.brizu_plataforma_whatsapp_do_mes(v_mes);
  PERFORM pg_temp.confere(r->'centavos_por_mensagem' = 'null', 'sem tarifa tem de vir nulo');
  PERFORM pg_temp.confere((r->'mensagens'->>pg_temp.id('loja')::text)::int = 2, 'só saída que não falhou, neste mês: ' || r::text);

  FOREACH x IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho'] LOOP
    PERFORM pg_temp.confere(pg_temp.definir(x, 5) LIKE 'ERRO:42501:so_super_admin', x || ' definiu tarifa');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.definir('plataforma', -1) LIKE 'ERRO:22023:tarifa_invalida', 'negativa');
  PERFORM pg_temp.confere(pg_temp.definir('plataforma', NULL) LIKE 'ERRO:22023:tarifa_invalida', 'nula');
  PERFORM pg_temp.confere(pg_temp.definir('plataforma', 35) = 'ok' AND pg_temp.definir('plataforma', 4.25) = 'ok', 'definir e trocar');
  r := public.brizu_plataforma_whatsapp_do_mes(v_mes);
  PERFORM pg_temp.confere((r->>'centavos_por_mensagem')::numeric = 4.25, 'vale a última do mês');
  r := public.brizu_plataforma_whatsapp_do_mes((v_mes - interval '1 month')::date);
  PERFORM pg_temp.confere(r->'centavos_por_mensagem' = 'null', 'mês anterior à primeira tarifa');
  PERFORM pg_temp.confere((r->'mensagens'->>pg_temp.id('loja')::text)::int = 1, 'mês passado');
  PERFORM pg_temp.confere((SELECT count(*) = 2 FROM public.platform_audit_log
    WHERE action = 'plataforma.tarifa_whatsapp' AND actor_id = pg_temp.id('plataforma')), 'auditoria');
END $$;

ROLLBACK;
