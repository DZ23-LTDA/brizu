-- Item 1.390 (20261124003596): cada mudança que o suporte faz deixa uma linha em platform_audit_log, e sem a linha não há mudança.
--   * as cinco tabelas e a função liberadas ao suporte, uma a uma: tabela, linha, ação, quem, em quem, estabelecimento e instante;
--   * ATAQUE: com o registro falhando, nenhuma delas grava; com o gatilho fora, a conferência acusa e a entrada do suporte não abre;
--   * a dona fazendo o mesmo não gera registro, e segue gravando mesmo com o registro falhando;
--   * cada leitura das mensalidades deixa rastro.
-- Os outros papéis, cada um em conexão nova: tests/sql/rastro-do-suporte-conexao-nova.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE TEMP TABLE r3596 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO r3596 (chave) VALUES ('equipe'), ('equipe_s'), ('equipe2'), ('dona'), ('dona_s'), ('suporte'), ('suporte_s'), ('loja_a'), ('loja_b'),
  ('prof'), ('serv'), ('serv_novo'), ('hora'), ('modelo'), ('modelo_novo'), ('resposta'), ('resposta_nova'), ('chave_nova');
GRANT SELECT ON r3596 TO authenticated, service_role;
CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS 'SELECT id FROM r3596 WHERE chave = _c';
CREATE FUNCTION pg_temp.confere(_o text, _certo boolean) RETURNS void LANGUAGE plpgsql AS
  $f$ BEGIN IF _certo IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o; END IF; END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT id, chave || '.r3596@prova.invalid', now() FROM r3596 WHERE chave IN ('equipe', 'equipe2', 'dona');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES
  (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2'),
  (pg_temp.id('dona_s'), pg_temp.id('dona'), now(), now(), 'aal1'), (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin'), (pg_temp.id('equipe2'), 'super_admin');
INSERT INTO public.shops (ramos, id, name, slug, owner_id, plan_status, trial_ends_at) VALUES
  ('{barbearia}', pg_temp.id('loja_a'), 'Rastro A', 'prova-r3596-a', pg_temp.id('dona'), 'active', now() + interval '7 days'),
  ('{barbearia}', pg_temp.id('loja_b'), 'Rastro B', 'prova-r3596-b', pg_temp.id('dona'), 'active', now() + interval '7 days');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id('loja_a'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja_b'), pg_temp.id('dona'), 'owner');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id('prof'), pg_temp.id('loja_a'), 'Atende', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (pg_temp.id('serv'), pg_temp.id('loja_a'), 'Corte', 50, 30);
INSERT INTO public.business_hours (id, shop_id, weekday, opens_at, closes_at, closed)
VALUES (pg_temp.id('hora'), pg_temp.id('loja_a'), 1, '09:00', '18:00', false);
INSERT INTO public.whatsapp_templates (id, shop_id, name, category, body)
VALUES (pg_temp.id('modelo'), pg_temp.id('loja_a'), 'Modelo', 'general', 'TEXTO-LIVRE');
INSERT INTO public.whatsapp_auto_replies (id, shop_id, name, trigger_keywords, match_type, response_body, template_id)
VALUES (pg_temp.id('resposta'), pg_temp.id('loja_a'), 'Resposta', '{oi}', 'contains', 'TEXTO-LIVRE', pg_temp.id('modelo'));
INSERT INTO private.brizu_sessoes_de_suporte (id, user_id, shop_id, ator, ator_sessao, motivo, session_id, vale_ate)
VALUES (pg_temp.id('suporte'), pg_temp.id('dona'), pg_temp.id('loja_a'), pg_temp.id('equipe'), pg_temp.id('equipe_s'), 'ajuda pedida',
        pg_temp.id('suporte_s'), now() + interval '30 minutes');
SET LOCAL session_replication_role = origin;

-- roda como a API: gancho, papel e token da sessão pedida. Devolve quantas linhas mudou, ou o erro
CREATE FUNCTION pg_temp.como(_sessao text, _caminho text, _metodo text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM set_config('brizu.sem_suporte', '', true), set_config('request.path', _caminho, true), set_config('request.method', _metodo, true),
    set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'),
                                                        'session_id', pg_temp.id(_sessao))::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.brizu_barrar_sessao_revogada();
    EXECUTE _sql;
    GET DIAGNOSTICS r = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    r := 'erro ' || SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;

-- tudo o que o suporte pode gravar. rastro: o que cada um tem de deixar, uma linha de auditoria por item
CREATE TEMP TABLE escritas (n serial, caminho text, metodo text, comando text, rastro text[]);
INSERT INTO escritas (caminho, metodo, comando, rastro)
SELECT e.caminho, e.metodo, format(e.comando, VARIADIC ARRAY[pg_temp.id('loja_a')::text, pg_temp.id(e.linha)::text, pg_temp.id('prof')::text]),
       ARRAY(SELECT format(x, pg_temp.id(e.linha), pg_temp.id('prof')) FROM unnest(e.rastro) AS x)
  FROM (VALUES
    ('/services', 'POST', 'serv_novo', 'INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (%2$L, %1$L, ''Novo'', 10, 15)',
     ARRAY['services INSERT {"id": "%1$s"} -']),
    ('/services', 'PATCH', 'serv', 'UPDATE public.services SET price = 60, active = false WHERE id = %2$L', ARRAY['services UPDATE {"id": "%1$s"} ["active", "price"]']),
    ('/professional_services', 'POST', 'serv', 'INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (%3$L, %2$L, %1$L)',
     ARRAY['professional_services INSERT {"service_id": "%1$s", "professional_id": "%2$s"} -']),
    ('/professional_services', 'PATCH', 'serv', 'UPDATE public.professional_services SET duration_minutes = 45 WHERE service_id = %2$L',
     ARRAY['professional_services UPDATE {"service_id": "%1$s", "professional_id": "%2$s"} ["duration_minutes"]']),
    ('/professional_services', 'DELETE', 'serv', 'DELETE FROM public.professional_services WHERE service_id = %2$L',
     ARRAY['professional_services DELETE {"service_id": "%1$s", "professional_id": "%2$s"} -']),
    ('/business_hours', 'PATCH', 'hora', 'UPDATE public.business_hours SET closes_at = ''19:00'' WHERE id = %2$L',
     ARRAY['business_hours UPDATE {"id": "%1$s"} ["closes_at"]']),
    -- dois dias num pedido só: um que já existia e um novo
    ('/rpc/salvar_expediente_cas', 'POST', 'hora', 'SELECT public.salvar_expediente_cas(%1$L, ''[{"weekday":1,"closed":false,"opens_at":"08:00",'
       '"closes_at":"19:00","antes":{"closed":false,"open":"09:00","close":"19:00"}},{"weekday":2,"closed":true,"antes":null}]'')',
     ARRAY['business_hours UPDATE {"id": "%1$s"} ["opens_at"]', 'business_hours INSERT (outra) -']),
    ('/business_hours', 'DELETE', 'hora', 'DELETE FROM public.business_hours WHERE id = %2$L', ARRAY['business_hours DELETE {"id": "%1$s"} -']),
    ('/business_hours', 'POST', 'hora', 'INSERT INTO public.business_hours (id, shop_id, weekday, closed) VALUES (%2$L, %1$L, 3, true)',
     ARRAY['business_hours INSERT {"id": "%1$s"} -']),
    ('/whatsapp_templates', 'POST', 'modelo_novo', 'INSERT INTO public.whatsapp_templates (id, shop_id, name, category, body) VALUES (%2$L, %1$L, ''N'', ''general'', ''TEXTO-LIVRE'')',
     ARRAY['whatsapp_templates INSERT {"id": "%1$s"} -']),
    ('/whatsapp_templates', 'PATCH', 'modelo_novo', 'UPDATE public.whatsapp_templates SET body = ''TEXTO-LIVRE 2'' WHERE id = %2$L',
     ARRAY['whatsapp_templates UPDATE {"id": "%1$s"} ["body"]']),
    ('/whatsapp_templates', 'DELETE', 'modelo_novo', 'DELETE FROM public.whatsapp_templates WHERE id = %2$L', ARRAY['whatsapp_templates DELETE {"id": "%1$s"} -']),
    ('/whatsapp_auto_replies', 'POST', 'resposta_nova', 'INSERT INTO public.whatsapp_auto_replies (id, shop_id, name, trigger_keywords, match_type, response_body)
       VALUES (%2$L, %1$L, ''N'', ''{oi}'', ''contains'', ''TEXTO-LIVRE'')', ARRAY['whatsapp_auto_replies INSERT {"id": "%1$s"} -']),
    ('/whatsapp_auto_replies', 'PATCH', 'resposta_nova', 'UPDATE public.whatsapp_auto_replies SET active = false WHERE id = %2$L',
     ARRAY['whatsapp_auto_replies UPDATE {"id": "%1$s"} ["active"]']),
    ('/whatsapp_auto_replies', 'DELETE', 'resposta_nova', 'DELETE FROM public.whatsapp_auto_replies WHERE id = %2$L',
     ARRAY['whatsapp_auto_replies DELETE {"id": "%1$s"} -'])
  ) AS e (caminho, metodo, linha, comando, rastro);

-- o retrato das cinco tabelas, e o que ficou na auditoria
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql AS $f$
  SELECT md5(concat(
    (SELECT string_agg(t::text, '|' ORDER BY t::text) FROM public.services t WHERE shop_id = pg_temp.id('loja_a')),
    (SELECT string_agg(t::text, '|' ORDER BY t::text) FROM public.business_hours t WHERE shop_id = pg_temp.id('loja_a')),
    (SELECT string_agg(t::text, '|' ORDER BY t::text) FROM public.professional_services t WHERE shop_id = pg_temp.id('loja_a')),
    (SELECT string_agg(t::text, '|' ORDER BY t::text) FROM public.whatsapp_templates t WHERE shop_id = pg_temp.id('loja_a')),
    (SELECT string_agg(t::text, '|' ORDER BY t::text) FROM public.whatsapp_auto_replies t WHERE shop_id = pg_temp.id('loja_a')))) $f$;
CREATE TEMP TABLE ja_vistas (id uuid PRIMARY KEY);
CREATE FUNCTION pg_temp.rastro_novo() RETURNS text[] LANGUAGE sql AS $f$
  WITH novas AS (
    INSERT INTO ja_vistas SELECT l.id FROM public.platform_audit_log l
     WHERE l.action = 'support.change' AND l.actor_id = pg_temp.id('equipe') AND l.target_user_id = pg_temp.id('dona')
       AND l.target_shop_id = pg_temp.id('loja_a') AND l.created_at = now() AND l.reason = 'ajuda pedida'
       AND l.metadata ->> 'suporte_id' = pg_temp.id('suporte')::text
    ON CONFLICT DO NOTHING RETURNING id)
  SELECT coalesce(array_agg(format('%s %s %s %s', l.metadata ->> 'tabela', l.metadata ->> 'acao',
                                   CASE WHEN EXISTS (SELECT 1 FROM r3596 r WHERE l.metadata ->> 'linha' LIKE '%' || r.id || '%')
                                        THEN l.metadata ->> 'linha' ELSE '(outra)' END,
                                   coalesce(l.metadata ->> 'campos', '-')) ORDER BY l.metadata ->> 'acao' DESC), '{}')
    FROM novas JOIN public.platform_audit_log l USING (id) $f$;

-- 1) A lista daqui cobre tudo o que está liberado: porta nova de gravação reprova até entrar nela
SELECT pg_temp.confere('toda tabela liberada, com POST, PATCH e DELETE (menos apagar serviço)',
  (SELECT array_agg(DISTINCT caminho || ' ' || metodo ORDER BY caminho || ' ' || metodo) FROM escritas WHERE caminho NOT LIKE '/rpc/%')
  = (SELECT array_agg('/' || t || ' ' || m ORDER BY '/' || t || ' ' || m) FROM unnest(private.brizu_suporte_portas('gravacao')) t,
       unnest(ARRAY['POST', 'PATCH', 'DELETE']) m WHERE NOT (t = 'services' AND m = 'DELETE')));
SELECT pg_temp.confere('toda função liberada que pode gravar',
  (SELECT array_agg(p.proname::text) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.provolatile = 'v'
      AND p.proname = ANY (private.brizu_suporte_portas('funcao'))) = ARRAY['salvar_expediente_cas']);
SELECT pg_temp.confere('nada sem rastro, e a entrada abre', private.brizu_suporte_sem_rastro() = '{}' AND private.brizu_suporte_protegido());

-- 2) A dona fazendo o mesmo não gera registro; depois, desfeito, o suporte faz e cada escrita deixa a linha certa
CREATE FUNCTION pg_temp.fazer_tudo(_sessao text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE e record; r text; v_rastro text[];
BEGIN
  FOR e IN SELECT * FROM escritas ORDER BY n LOOP
    r := pg_temp.como(_sessao, e.caminho, e.metodo, e.comando);
    PERFORM pg_temp.confere(_sessao || ' ' || e.metodo || ' ' || e.caminho || ': ' || r, r = '1');
    v_rastro := pg_temp.rastro_novo();
    PERFORM pg_temp.confere(format('SEM RASTRO CERTO: %s %s por %s deixou %s', e.metodo, e.caminho, _sessao, v_rastro),
      v_rastro = CASE WHEN _sessao = 'suporte_s' THEN e.rastro ELSE '{}' END);
  END LOOP;
END $f$;
DO $$
DECLARE v_total bigint := (SELECT count(*) FROM public.platform_audit_log);
BEGIN
  PERFORM pg_temp.fazer_tudo('dona_s');
  PERFORM pg_temp.confere('a dona não gera registro nenhum', (SELECT count(*) FROM public.platform_audit_log) = v_total);
  RAISE EXCEPTION 'desfaz';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'desfaz' THEN RAISE; END IF;
END $$;
DO $$
DECLARE v_total bigint := (SELECT count(*) FROM public.platform_audit_log);
BEGIN
  PERFORM pg_temp.fazer_tudo('suporte_s');
  PERFORM pg_temp.confere('uma linha por mudança, nenhuma a mais',
    (SELECT count(*) FROM public.platform_audit_log) - v_total = (SELECT sum(cardinality(rastro)) FROM escritas));
  PERFORM pg_temp.confere('o conteúdo não vai para o registro',
    NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'support.change' AND metadata::text LIKE '%TEXTO-LIVRE%'));
  RAISE EXCEPTION 'desfaz';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'desfaz' THEN RAISE; END IF;
END $$;

-- o servidor e as rotinas agendadas gravam sem token de ninguém: segue gravando, e sem registro
DO $$
DECLARE
  v_total bigint := (SELECT count(*) FROM public.platform_audit_log);
  v_token text;
  v_mudou integer;
BEGIN
  FOREACH v_token IN ARRAY ARRAY['', '{}', '{"role":"service_role"}'] LOOP
    PERFORM set_config('request.jwt.claims', v_token, true);
    SET LOCAL ROLE service_role;
    UPDATE public.services SET price = price + 1 WHERE id = (SELECT id FROM r3596 WHERE chave = 'serv');
    GET DIAGNOSTICS v_mudou = ROW_COUNT;
    RESET ROLE;
    PERFORM pg_temp.confere('o servidor grava com o token ' || quote_literal(v_token), v_mudou = 1);
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere('o servidor não gera registro', (SELECT count(*) FROM public.platform_audit_log) = v_total);
END $$;

-- 3) ATAQUE: o registro falha. Nenhuma escrita do suporte passa, e nada muda; a da dona passa, porque não depende dele
CREATE FUNCTION pg_temp.quebra() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'registro fora'; END $f$;
CREATE TRIGGER quebra_3596 BEFORE INSERT ON public.platform_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
DO $$
DECLARE e record; r text; v_antes text;
BEGIN
  FOR e IN SELECT * FROM escritas ORDER BY n LOOP
    v_antes := pg_temp.retrato();
    r := pg_temp.como('suporte_s', e.caminho, e.metodo, e.comando);
    PERFORM pg_temp.confere(format('GRAVOU SEM RASTRO: %s %s: %s', e.metodo, e.caminho, r), r = 'erro P0001 registro fora' AND pg_temp.retrato() = v_antes);
    -- a dona avança o estado, para a próxima ter linha onde mexer
    r := pg_temp.como('dona_s', e.caminho, e.metodo, e.comando);
    PERFORM pg_temp.confere(format('a dona com o registro fora: %s %s: %s', e.metodo, e.caminho, r), r = '1' AND pg_temp.retrato() <> v_antes);
  END LOOP;
  RAISE EXCEPTION 'desfaz';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'desfaz' THEN RAISE; END IF;
END $$;
DROP TRIGGER quebra_3596 ON public.platform_audit_log;

-- 4) CONTRAPROVA: sem o gatilho, a conferência do passo 2 acusa. É o teste em que a falta de rastro falha
DO $$
DECLARE t text; v_erro text;
BEGIN
  FOREACH t IN ARRAY private.brizu_suporte_portas('gravacao') LOOP
    v_erro := NULL;
    BEGIN
      EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER zz_brizu_rastro_do_suporte', t);
      PERFORM pg_temp.fazer_tudo('suporte_s');
    EXCEPTION WHEN raise_exception THEN v_erro := SQLERRM;
    END;
    PERFORM pg_temp.confere('sem o gatilho em ' || t || ' a prova tinha de acusar: ' || coalesce(v_erro, 'passou'), v_erro LIKE 'FALHOU: SEM RASTRO CERTO:%');
  END LOOP;
END $$;

-- 5) ATAQUE: gatilho ausente, desligado, com condição, só para uma coluna ou sem DELETE: a entrada do suporte não abre
DO $$
DECLARE
  v_cria constant text := 'CREATE TRIGGER zz_brizu_rastro_do_suporte AFTER %s ON public.services FOR EACH ROW %s EXECUTE FUNCTION private.brizu_rastro_do_suporte()';
  v_tira constant text := 'DROP TRIGGER zz_brizu_rastro_do_suporte ON public.services;';
  v_ataque text;
  v_erro text;
BEGIN
  FOREACH v_ataque IN ARRAY ARRAY[v_tira, 'ALTER TABLE public.services DISABLE TRIGGER zz_brizu_rastro_do_suporte',
      'ALTER TABLE public.services ENABLE REPLICA TRIGGER zz_brizu_rastro_do_suporte',
      v_tira || format(v_cria, 'INSERT OR UPDATE OR DELETE', 'WHEN (pg_trigger_depth() > 9)'),
      v_tira || format(v_cria, 'INSERT OR UPDATE OF name OR DELETE', ''), v_tira || format(v_cria, 'INSERT OR UPDATE', '')] LOOP
    BEGIN
      EXECUTE v_ataque;
      PERFORM pg_temp.confere('sem rastro e não acusou: ' || v_ataque, private.brizu_suporte_sem_rastro() = '{tabela services}');
      UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE id = pg_temp.id('suporte');
      PERFORM public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja_a'), 'prova');
      v_erro := 'abriu';
    EXCEPTION WHEN raise_exception THEN v_erro := SQLERRM;
    END;
    PERFORM pg_temp.confere('o suporte abriu sem rastro (' || v_ataque || '): ' || v_erro, v_erro = 'suporte_sem_trava');
  END LOOP;
  -- tabela e função novas na lista, sem ninguém cuidar do rastro
  BEGIN
    EXECUTE replace(replace(pg_get_functiondef('private.brizu_suporte_portas(text)'::regprocedure),
      '''services'', ''business_hours'', ''professional_services''', '''services'', ''products'', ''business_hours'', ''professional_services'''),
      '''salvar_expediente_cas''', '''salvar_expediente_cas'', ''dz23_close_comanda''');
    v_erro := private.brizu_suporte_sem_rastro()::text || private.brizu_suporte_protegido();
    RAISE EXCEPTION 'desfaz';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'desfaz' THEN RAISE; END IF;
  END;
  PERFORM pg_temp.confere('porta nova sem rastro: ' || v_erro, v_erro = '{"função dz23_close_comanda","tabela products"}false');
  -- a função já conferida passa a gravar também em outra tabela
  BEGIN
    EXECUTE regexp_replace(pg_get_functiondef('public.salvar_expediente_cas(uuid,jsonb)'::regprocedure), '\mBEGIN\M',
      'BEGIN UPDATE public.products SET active = false WHERE shop_id = _shop_id;', 'i');
    v_erro := private.brizu_suporte_sem_rastro()::text || private.brizu_suporte_protegido();
    RAISE EXCEPTION 'desfaz';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'desfaz' THEN RAISE; END IF;
  END;
  PERFORM pg_temp.confere('função conferida que mudou: ' || v_erro, v_erro = '{"função salvar_expediente_cas"}false');
END $$;
SELECT pg_temp.confere('com tudo de volta a entrada abre', private.brizu_suporte_protegido());

-- 6) ATAQUE: trocar a chave da linha, levar a linha a outro estabelecimento, mexer no registro; e a mudança em cascata
DO $$
DECLARE r text; v jsonb;
BEGIN
  PERFORM pg_temp.rastro_novo();
  r := pg_temp.como('suporte_s', '/whatsapp_templates', 'PATCH',
    'UPDATE public.whatsapp_auto_replies SET id = pg_temp.id(''chave_nova'') WHERE id = pg_temp.id(''resposta'')');
  SELECT l.metadata INTO v FROM public.platform_audit_log l WHERE l.action = 'support.change' AND l.metadata ? 'linha_nova';
  PERFORM pg_temp.confere('a chave antiga e a nova: ' || r || coalesce(v::text, ''),
    v #>> '{linha,id}' = pg_temp.id('resposta')::text AND v #>> '{linha_nova,id}' = pg_temp.id('chave_nova')::text);
  r := pg_temp.como('suporte_s', '/services', 'PATCH', 'UPDATE public.services SET shop_id = pg_temp.id(''loja_b'') WHERE id = pg_temp.id(''serv'')');
  PERFORM pg_temp.confere('a linha não sai do estabelecimento: ' || r, r LIKE 'erro 42501 %');
  -- apagar o modelo solta a resposta que o usava: são duas linhas mudadas
  PERFORM pg_temp.rastro_novo();
  r := pg_temp.como('suporte_s', '/whatsapp_templates', 'DELETE', 'DELETE FROM public.whatsapp_templates WHERE id = pg_temp.id(''modelo'')');
  PERFORM pg_temp.confere('a cascata deixa rastro: ' || r, pg_temp.rastro_novo() = ARRAY[
    format('whatsapp_auto_replies UPDATE {"id": "%s"} ["template_id"]', pg_temp.id('chave_nova')),
    format('whatsapp_templates DELETE {"id": "%s"} -', pg_temp.id('modelo'))]);
  FOREACH r IN ARRAY ARRAY['DELETE FROM public.platform_audit_log', 'UPDATE public.platform_audit_log SET actor_id = NULL',
      'INSERT INTO public.platform_audit_log (action) VALUES (''x'')', 'TRUNCATE public.platform_audit_log',
      'TRUNCATE public.business_hours', 'ALTER TABLE public.services DISABLE TRIGGER USER', 'SELECT private.brizu_suporte_sem_rastro()',
      'UPDATE private.brizu_sessoes_de_suporte SET session_id = NULL'] LOOP
    PERFORM pg_temp.confere('ATAQUE do suporte: ' || r, pg_temp.como('suporte_s', '/services', 'PATCH', r) LIKE 'erro 42501 %');
  END LOOP;
  PERFORM pg_temp.confere('o suporte não lê o registro', pg_temp.como('suporte_s', '/platform_audit_log', 'GET', 'SELECT 1 FROM public.platform_audit_log') = '0');
  -- encerrada no meio, o que ainda gravasse ficaria registrado
  UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE id = pg_temp.id('suporte');
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'session_id', pg_temp.id('suporte_s'))::text, true);
  UPDATE public.services SET price = 61 WHERE id = pg_temp.id('serv');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere('sessão encerrada também deixa rastro', cardinality(pg_temp.rastro_novo()) = 1);
END $$;

-- 7) As mensalidades: cada leitura deixa a sua linha
CREATE FUNCTION pg_temp.consultas() RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.platform_audit_log WHERE action = 'shop.billing_viewed' AND target_shop_id IN (pg_temp.id('loja_a'), pg_temp.id('loja_b')) $f$;
CREATE FUNCTION pg_temp.consultar(_quem text, _loja text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.brizu_suporte_consultou_cobranca((SELECT id FROM r3596 WHERE chave = _loja), (SELECT id FROM r3596 WHERE chave = _quem), '203.0.113.9', 'n');
  EXCEPTION WHEN OTHERS THEN RESET ROLE; RETURN SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  RETURN 'ok ' || pg_temp.consultas();
END $f$;
SELECT pg_temp.confere('a consulta fica registrada', pg_temp.consultar('equipe', 'loja_a') = 'ok 1');
SELECT pg_temp.confere('reler é outro registro', pg_temp.consultar('equipe', 'loja_a') = 'ok 2');
SELECT pg_temp.confere('outra pessoa da equipe é outro registro', pg_temp.consultar('equipe2', 'loja_a') = 'ok 3');
SELECT pg_temp.confere('outro estabelecimento é outro registro', pg_temp.consultar('equipe', 'loja_b') = 'ok 4');
SELECT pg_temp.confere('quem, onde e de que endereço', EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'shop.billing_viewed'
  AND actor_id = pg_temp.id('equipe') AND target_shop_id = pg_temp.id('loja_a') AND ip_address = '203.0.113.9' AND created_at = now()));
SELECT pg_temp.confere('quem não é da plataforma', pg_temp.consultar('dona', 'loja_a') = '42501 forbidden');
SELECT pg_temp.confere('estabelecimento que não existe', pg_temp.consultar('equipe', 'prof') LIKE 'P0002 %');
CREATE TRIGGER quebra_3596 BEFORE INSERT ON public.platform_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
SELECT pg_temp.confere('ATAQUE: sem registro, o servidor recebe erro e não lê', pg_temp.consultar('equipe2', 'loja_b') = 'P0001 registro fora');
DROP TRIGGER quebra_3596 ON public.platform_audit_log;
SELECT pg_temp.confere('ninguém chama pela API', NOT has_function_privilege(p, f, 'EXECUTE'))
  FROM unnest(ARRAY['anon', 'authenticated']) p, unnest(ARRAY['public.brizu_suporte_consultou_cobranca(uuid,uuid,text,text)',
    'private.brizu_rastro_do_suporte()', 'private.brizu_suporte_sem_rastro()']) f;

SELECT 'ok: cada mudança do suporte deixa rastro, e sem rastro não há mudança' AS resultado;
ROLLBACK;
