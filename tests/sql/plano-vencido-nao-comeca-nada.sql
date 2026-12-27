-- R64 (20261124003395): com o plano vencido nada novo começa, e o que só reduz ou protege o cliente continua. Cinco
-- estabelecimentos: teste vencido, plano vencido, em dia, suspenso e bloqueado pela plataforma. Nada fica gravado.
BEGIN;
CREATE TEMP TABLE p(k text primary key, v uuid) ON COMMIT DROP; GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT v FROM p WHERE k=_k $f$;
CREATE TEMP TABLE res(ord serial, loja text, grupo text, acao text, veio text) ON COMMIT DROP; GRANT ALL ON res TO PUBLIC; GRANT ALL ON SEQUENCE res_ord_seq TO PUBLIC;
INSERT INTO p SELECT l||'_'||k, gen_random_uuid() FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, unnest(array['loja','dona','equipe','nova','cliente','ficha','prof','prof2','serv','conv','inb']) k;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
 SELECT v,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',k||'-3395@teste.invalid',now(),now(),now() FROM p WHERE k ~ '_(dona|equipe|nova|cliente)$';
INSERT INTO public.shops(ramos, id,owner_id,name,slug,plan,plan_status,trial_ends_at,plan_expires_at,timezone,business_type,bookings_enabled)
 VALUES (ARRAY['barbearia'], pg_temp.v('teste_loja'),pg_temp.v('teste_dona'),'Teste vencido','prova-3395-teste','free','active',now()-interval '10 days',NULL,'America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('plano_loja'),pg_temp.v('plano_dona'),'Plano vencido','prova-3395-plano','pro','past_due',now()-interval '60 days',now()-interval '10 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('ativa_loja'),pg_temp.v('ativa_dona'),'Em dia','prova-3395-ativa','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('suspensa_loja'),pg_temp.v('suspensa_dona'),'Suspenso','prova-3395-suspensa','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('bloqueada_loja'),pg_temp.v('bloqueada_dona'),'Bloqueado','prova-3395-bloqueada','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true);
UPDATE public.shops SET suspensa_em=now() WHERE id=pg_temp.v('suspensa_loja');
INSERT INTO public.subscription_overrides(shop_id,new_plan,action,source,reason,granted_by,active) VALUES(pg_temp.v('bloqueada_loja'),'free','block','manual','prova',pg_temp.v('bloqueada_dona'),true);
INSERT INTO public.shop_members(shop_id,user_id,role) SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||'_dona'),'owner'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l
 UNION ALL SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||'_equipe'),'admin'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professionals(id,shop_id,name,active) SELECT pg_temp.v(l||'_prof'),pg_temp.v(l||'_loja'),'Zeca',true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.services(id,shop_id,name,price,duration_minutes,active) SELECT pg_temp.v(l||'_serv'),pg_temp.v(l||'_loja'),'Corte',50,30,true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professional_services(professional_id,service_id,shop_id) SELECT pg_temp.v(l||'_prof'),pg_temp.v(l||'_serv'),pg_temp.v(l||'_loja') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.clients(id,shop_id,name,phone,user_id) SELECT pg_temp.v(l||'_ficha'),pg_temp.v(l||'_loja'),'Cliente','5561990000001',pg_temp.v(l||'_cliente') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.whatsapp_conversations(id,shop_id,phone,pipeline_status,assigned_to) SELECT pg_temp.v(l||'_conv'),pg_temp.v(l||'_loja'),'5561990000001','human_active',pg_temp.v(l||'_dona') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.whatsapp_messages(id,conversation_id,shop_id,direction,body) SELECT pg_temp.v(l||'_inb'),pg_temp.v(l||'_conv'),pg_temp.v(l||'_loja'),'inbound','oi' FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.business_hours(shop_id,weekday,opens_at,closes_at,closed) SELECT pg_temp.v(l||'_loja'),d,'00:00','23:59',false FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, generate_series(0,6) d ON CONFLICT DO NOTHING;
INSERT INTO public.professionals(id,shop_id,name,active) SELECT pg_temp.v(l||'_prof2'),pg_temp.v(l||'_loja'),'Lia',true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
UPDATE public.shops SET bookings_enabled=false, ai_auto_reply_enabled=false, created_at=now()-interval '60 days' WHERE id IN (SELECT v FROM p WHERE k ~ '_loja$');
INSERT INTO public.convites_de_equipe(shop_id,email,papel,token_hash,criado_por,expira_em) SELECT pg_temp.v(l||'_loja'),l||'_nova-3395@teste.invalid','reception',encode(sha256(convert_to(l,'UTF8')),'hex'),pg_temp.v(l||'_dona'),now()+interval '5 days' FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.tenta(_loja text,_grupo text,_quem text,_acao text,_sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text; n bigint; BEGIN
  _sql := regexp_replace(_sql,'\{(\w+)\}','(SELECT v FROM p WHERE k='''||_loja||'_\1'')','g');
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub',CASE WHEN _quem<>'servidor' THEN pg_temp.v(_loja||'_'||_quem) END,'role',CASE WHEN _quem='servidor' THEN 'service_role' ELSE 'authenticated' END))::text,true);
  EXECUTE 'SET LOCAL ROLE '||CASE WHEN _quem='servidor' THEN 'service_role' ELSE 'authenticated' END;
  BEGIN
    IF _sql ~* '^\s*select' THEN EXECUTE _sql INTO v; v:='devolveu '||coalesce(left(v,110),'nulo');
    ELSE EXECUTE _sql; GET DIAGNOSTICS n=ROW_COUNT; v:=n||' linha(s)'; END IF;
    RAISE EXCEPTION USING ERRCODE='ZZ999', MESSAGE=v;
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN v:='PASSOU '||SQLERRM; WHEN OTHERS THEN v:='recusou '||SQLSTATE||' '||left(SQLERRM,90); END;
  RESET ROLE; INSERT INTO res(loja,grupo,acao,veio) VALUES(_loja,_grupo,_acao,v);
END $f$;
SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE l text; BEGIN FOREACH l IN ARRAY array['teste','plano','ativa','suspensa','bloqueada'] LOOP
  PERFORM pg_temp.tenta(l,'para','dona','responder no WhatsApp','SELECT (message_id IS NOT NULL)::text FROM public.enqueue_whatsapp_reply({conv},gen_random_uuid(),''oi'')');
  PERFORM pg_temp.tenta(l,'para','dona','pedir mídia','SELECT novo::text FROM public.abrir_pedido_de_midia_whatsapp({conv},''a.png'',''image/png'',''image'',repeat(''a'',64))');
  PERFORM pg_temp.tenta(l,'para','servidor','resposta automática','SELECT (message_id IS NOT NULL)::text FROM public.enqueue_system_whatsapp_reply({loja},{conv},{inb},''oi'')');
  PERFORM pg_temp.tenta(l,'para','dona','cadastrar profissional','INSERT INTO public.professionals(shop_id,name) VALUES({loja},''Novo'')');
  PERFORM pg_temp.tenta(l,'para','dona','vincular serviço','INSERT INTO public.professional_services(professional_id,service_id,shop_id) VALUES({prof2},{serv},{loja})');
  PERFORM pg_temp.tenta(l,'para','dona','mudar o expediente','UPDATE public.business_hours SET opens_at=''10:00'' WHERE shop_id={loja}');
  PERFORM pg_temp.tenta(l,'para','dona','cadastrar fornecedor','INSERT INTO public.suppliers(shop_id,name) VALUES({loja},''Novo'')');
  PERFORM pg_temp.tenta(l,'para','dona','ligar o agendamento online','UPDATE public.shops SET bookings_enabled=true WHERE id={loja}');
  PERFORM pg_temp.tenta(l,'para','dona','ligar a Sofia','UPDATE public.shops SET ai_auto_reply_enabled=true WHERE id={loja}');
  PERFORM pg_temp.tenta(l,'para','dona','começar pelo profissional','SELECT public.brizu_definir_inicio_pelo_profissional({loja},true)::text');
  PERFORM pg_temp.tenta(l,'para','servidor','trocar o provedor pelo servidor','UPDATE public.shops SET active_whatsapp_provider=''meta'' WHERE id={loja}');
  PERFORM pg_temp.tenta(l,'para','servidor','a IA responder ao cliente','SELECT public.brizu_recurso_liberado({loja},''whatsapp'')::text');
  PERFORM pg_temp.tenta(l,'para','servidor','convidar para a equipe','SELECT (public.brizu_emitir_convite_de_equipe({loja},''alguem-3395@teste.invalid'',''reception'',NULL,repeat(''b'',64),now()+interval ''1 day'',{dona})->>''situacao''=''emitido'')::text');
  PERFORM pg_temp.tenta(l,'sempre','servidor','convite de outra pessoa não conta do plano','SELECT (public.brizu_aceitar_convite_de_equipe(encode(sha256(convert_to(split_part((SELECT k FROM p WHERE v={loja}),''_'',1),''UTF8'')),''hex''),{cliente})->>''erro''=''outra_conta'')::text');
  PERFORM pg_temp.tenta(l,'para','servidor','aceitar convite','SELECT public.brizu_aceitar_convite_de_equipe(encode(sha256(convert_to(split_part((SELECT k FROM p WHERE v={loja}),''_'',1),''UTF8'')),''hex''),{nova})->>''ok''');
  PERFORM pg_temp.tenta(l,'sempre','servidor','a mensagem do cliente chega','SELECT message_inserted::text FROM public.persist_whatsapp_message_with_sofia_outbox({loja},{conv},''inbound'',''oi'',NULL,NULL,''ext-1'',''delivered'',''chave-1'',''{"a":1}''::jsonb)');
  PERFORM pg_temp.tenta(l,'sempre','servidor','aviso do sistema entra na fila','INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,payload) SELECT {loja},d,''APPOINTMENT_CANCELLED'',{loja},''push'',''PENDING'',''{}''::jsonb FROM (SELECT public.emit_domain_event({loja},''appointment'',{loja},''APPOINTMENT_CANCELLED'') d) x');
  PERFORM pg_temp.tenta(l,'sempre','dona','tirar serviço do profissional','DELETE FROM public.professional_services WHERE professional_id={prof}');
  PERFORM pg_temp.tenta(l,'sempre','dona','corrigir o endereço','UPDATE public.shops SET address=''Rua 1'' WHERE id={loja}');
  PERFORM pg_temp.tenta(l,'sempre','dona','desligar o online','UPDATE public.shops SET bookings_enabled=false, ai_auto_reply_enabled=false WHERE id={loja}');
  PERFORM pg_temp.tenta(l,'sempre','servidor','servidor grava o expediente','UPDATE public.business_hours SET opens_at=''10:00'' WHERE shop_id={loja}');
END LOOP; END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s em %s: %s', acao, loja, veio), E'\n' ORDER BY ord) INTO v FROM res
   WHERE (veio ~ '^PASSOU (devolveu true$|[1-9][0-9]* linha)') <> (grupo = 'sempre' OR loja = 'ativa');
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU:\n%', v; END IF;
  IF (SELECT count(*) FROM res) <> 105 THEN RAISE EXCEPTION 'FALHOU: faltou caso, vieram %', (SELECT count(*) FROM res); END IF;
END $$;

-- acima do limite de profissionais: conta da primeira vez que a dona vê, não desativa ninguém e fica depois do prazo
CREATE FUNCTION pg_temp.aviso(_loja text, _quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.v(_loja||'_'||_quem), 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator; SET LOCAL ROLE authenticated;
  SELECT format('%s de %s, %s, vencido=%s', ativos, limite, extract(day FROM prazo - now()), vencido) INTO v
    FROM public.brizu_aviso_de_excesso(pg_temp.v(_loja||'_loja'));
  RESET ROLE; RESET SESSION AUTHORIZATION;
  RETURN coalesce(v, 'nada');
END $f$;
CREATE FUNCTION pg_temp.confere(_o_que text, _veio text, _devia text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN IF _veio IS DISTINCT FROM _devia THEN RAISE EXCEPTION 'FALHOU (%): veio "%", devia "%"', _o_que, _veio, _devia; END IF; END $f$;
DO $$
DECLARE v_loja uuid := pg_temp.v('ativa_loja');
BEGIN
  PERFORM pg_temp.confere('dentro do limite', pg_temp.aviso('ativa','dona'), 'nada');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET plan='starter' WHERE id=v_loja;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere('quem não é da casa', pg_temp.aviso('ativa','cliente'), 'nada');
  PERFORM pg_temp.confere('sem a dona ver, não conta', (SELECT excesso_avisado_em::text FROM public.shops WHERE id=v_loja), NULL);
  PERFORM pg_temp.confere('primeira vez', pg_temp.aviso('ativa','dona'), '2 de 1, 30, vencido=f');
  UPDATE public.shops SET excesso_avisado_em = now()-interval '10 days' WHERE id=v_loja;
  PERFORM pg_temp.confere('rever não recomeça', pg_temp.aviso('ativa','dona'), '2 de 1, 20, vencido=f');
  PERFORM pg_temp.confere('a plataforma vê o prazo', (SELECT extract(day FROM excesso_ate-now())::text FROM public.brizu_uso_das_licencas(now()) WHERE id=v_loja), '20');
  UPDATE public.shops SET excesso_avisado_em = now()-interval '31 days' WHERE id=v_loja;
  PERFORM pg_temp.confere('depois do prazo', pg_temp.aviso('ativa','dona'), '2 de 1, -1, vencido=t');
  PERFORM pg_temp.confere('ninguém é desativado', (SELECT count(*)::text FROM public.professionals WHERE shop_id=v_loja AND active), '2');
  UPDATE public.professionals SET active=false WHERE id=pg_temp.v('ativa_prof2');
  PERFORM pg_temp.confere('voltou ao limite', pg_temp.aviso('ativa','dona'), 'nada');
  PERFORM pg_temp.confere('e a contagem zera', (SELECT excesso_avisado_em::text FROM public.shops WHERE id=v_loja), NULL);
  PERFORM pg_temp.confere('plano vencido tem outro aviso', pg_temp.aviso('plano','dona'), 'nada');
  IF has_column_privilege('authenticated','public.shops','excesso_avisado_em','UPDATE')
     OR has_column_privilege('authenticated','public.shops','created_at','UPDATE')
     OR has_column_privilege('anon','public.shops','excesso_avisado_em','SELECT, UPDATE') THEN
    RAISE EXCEPTION 'FALHOU: a API alcança a data do aviso';
  END IF;
END $$;
-- quem já usou o teste grátis cria outro estabelecimento sem teste: ele nasce inteiro, com os sete dias, e só lê
UPDATE auth.users SET email_confirmed_at=now() WHERE id=pg_temp.v('ativa_cliente');
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.v('ativa_cliente'), 'role', 'authenticated')::text, true) \g /dev/null
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT public.brizu_criar_empresa('Primeiro 3395', 'primeiro-3395', ARRAY['salao']) AS um \gset
SELECT public.brizu_criar_empresa('Segundo 3395', 'segundo-3395', ARRAY['salao']) AS dois \gset
RESET ROLE;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('o segundo nasce sem teste, com a semana', (SELECT private.brizu_loja_aceita_escrita(:'um')||'/'||
  private.brizu_loja_aceita_escrita(:'dois')||'/'||count(*) FROM public.business_hours WHERE shop_id=:'dois'), 'true/false/7') \g /dev/null
SELECT 'plano vencido não começa nada: OK' AS resultado;
ROLLBACK;
