-- R64 (20261124003389): com o plano vencido, o que já existe é encerrado e nada novo começa. Cinco estabelecimentos:
-- teste vencido, plano vencido, em dia, suspenso pela plataforma e bloqueado pela plataforma. Nada fica gravado.
BEGIN;
CREATE TEMP TABLE p(k text primary key, v uuid) ON COMMIT DROP; GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT v FROM p WHERE k=_k $f$;
CREATE TEMP TABLE res(ord serial, loja text, grupo text, acao text, veio text) ON COMMIT DROP; GRANT ALL ON res TO PUBLIC; GRANT ALL ON SEQUENCE res_ord_seq TO PUBLIC;
INSERT INTO p SELECT l||'_'||k, gen_random_uuid() FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, unnest(array['loja','dona','equipe','barbeiro','colega','socia','gerente','recepcao','ex','fora','prof4','nova','cliente','ficha','prof','prof2','prof3','serv','conv','inb','ag_fut','ag_ja','ag_canc','ag_longe','caixa','comanda','itemx','bloq','membro','pacote','pacote_c','pago','ag_valor']) k;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
 SELECT v,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',k||'-3389@teste.invalid',now(),now(),now() FROM p WHERE k ~ '_(dona|equipe|barbeiro|colega|socia|gerente|recepcao|ex|fora|nova|cliente)$';
INSERT INTO public.shops(ramos, id,owner_id,name,slug,plan,plan_status,trial_ends_at,plan_expires_at,timezone,business_type,bookings_enabled)
 VALUES (ARRAY['barbearia'], pg_temp.v('teste_loja'),pg_temp.v('teste_dona'),'Teste vencido','prova-3389-teste','free','active',now()-interval '10 days',NULL,'America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('plano_loja'),pg_temp.v('plano_dona'),'Plano vencido','prova-3389-plano','pro','past_due',now()-interval '60 days',now()-interval '10 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('ativa_loja'),pg_temp.v('ativa_dona'),'Em dia','prova-3389-ativa','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('suspensa_loja'),pg_temp.v('suspensa_dona'),'Suspenso','prova-3389-suspensa','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true),
        (ARRAY['barbearia'], pg_temp.v('bloqueada_loja'),pg_temp.v('bloqueada_dona'),'Bloqueado','prova-3389-bloqueada','pro','active',now()-interval '60 days',now()+interval '20 days','America/Sao_Paulo','barbearia',true);
UPDATE public.shops SET suspensa_em=now() WHERE id=pg_temp.v('suspensa_loja');
INSERT INTO public.subscription_overrides(shop_id,new_plan,action,source,reason,granted_by,active) VALUES(pg_temp.v('bloqueada_loja'),'free','block','manual','prova',pg_temp.v('bloqueada_dona'),true);
INSERT INTO public.shop_members(shop_id,user_id,role) SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||'_dona'),'owner'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l
 UNION ALL SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||'_equipe'),'admin'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l
 UNION ALL SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||q),'professional'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, unnest(array['_barbeiro','_colega']) q
 UNION ALL SELECT pg_temp.v(l||'_loja'),pg_temp.v(l||q.k),q.r::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, (VALUES('_socia','owner'),('_gerente','manager'),('_recepcao','reception')) q(k,r)
 -- "fora" é profissional só de outro estabelecimento
 UNION ALL SELECT pg_temp.v(CASE l WHEN 'ativa' THEN 'plano' ELSE 'ativa' END||'_loja'),pg_temp.v(l||'_fora'),'professional'::public.member_role FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professionals(id,shop_id,name,active) SELECT pg_temp.v(l||'_prof'),pg_temp.v(l||'_loja'),'Zeca',true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.services(id,shop_id,name,price,duration_minutes,active) SELECT pg_temp.v(l||'_serv'),pg_temp.v(l||'_loja'),'Corte',50,30,true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professional_services(professional_id,service_id,shop_id) SELECT pg_temp.v(l||'_prof'),pg_temp.v(l||'_serv'),pg_temp.v(l||'_loja') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.clients(id,shop_id,name,phone,user_id) SELECT pg_temp.v(l||'_ficha'),pg_temp.v(l||'_loja'),'Cliente','5561990000001',pg_temp.v(l||'_cliente') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.appointments(id,shop_id,professional_id,service_id,client_id,starts_at,ends_at,status,price)
 SELECT pg_temp.v(l||'_'||a.k),pg_temp.v(l||'_loja'),pg_temp.v(l||'_prof'),pg_temp.v(l||'_serv'),pg_temp.v(l||'_ficha'),a.i,a.i+interval '30 min','confirmed',50
 FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l,(VALUES('ag_fut',date_trunc('day',now())+interval '3 days 15 hours'),('ag_canc',date_trunc('day',now())+interval '4 days 15 hours'),('ag_ja',date_trunc('hour',now())-interval '2 hours'),('ag_longe',date_trunc('day',now())+interval '45 days 15 hours')) a(k,i);
INSERT INTO public.cash_register_sessions(id,shop_id,opened_by) SELECT pg_temp.v(l||'_caixa'),pg_temp.v(l||'_loja'),pg_temp.v(l||'_dona') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.comandas(id,shop_id,client_id) SELECT pg_temp.v(l||'_comanda'),pg_temp.v(l||'_loja'),pg_temp.v(l||'_ficha') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.comanda_items(comanda_id,shop_id,kind,name,unit_price_cents,quantity,total_cents) SELECT pg_temp.v(l||'_comanda'),pg_temp.v(l||'_loja'),'service','Corte',5000,1,5000 FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.whatsapp_conversations(id,shop_id,phone,pipeline_status,assigned_to) SELECT pg_temp.v(l||'_conv'),pg_temp.v(l||'_loja'),'5561990000001','human_active',pg_temp.v(l||'_dona') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.whatsapp_messages(id,conversation_id,shop_id,direction,body) SELECT pg_temp.v(l||'_inb'),pg_temp.v(l||'_conv'),pg_temp.v(l||'_loja'),'inbound','oi' FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.business_hours(shop_id,weekday,opens_at,closes_at,closed) SELECT pg_temp.v(l||'_loja'),d,'00:00','23:59',false FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l, generate_series(0,6) d ON CONFLICT DO NOTHING;
INSERT INTO public.professionals(id,shop_id,name,active) SELECT pg_temp.v(l||'_prof2'),pg_temp.v(l||'_loja'),'Lia',true FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professionals(id,shop_id,name,active) SELECT pg_temp.v(l||'_prof3'),pg_temp.v(l||'_loja'),'Rui',false FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.professional_services(professional_id,service_id,shop_id) SELECT pg_temp.v(l||'_prof2'),pg_temp.v(l||'_serv'),pg_temp.v(l||'_loja') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.service_packages(id,shop_id,name) SELECT pg_temp.v(l||'_pacote'),pg_temp.v(l||'_loja'),'Pacote' FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.client_packages(id,shop_id,client_id,package_id,total_sessions) SELECT pg_temp.v(l||'_pacote_c'),pg_temp.v(l||'_loja'),pg_temp.v(l||'_ficha'),pg_temp.v(l||'_pacote'),5 FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
DELETE FROM public.cash_register_sessions WHERE id IN (SELECT pg_temp.v(l||'_caixa') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l);
UPDATE public.appointments SET status='canceled' WHERE id IN (SELECT v FROM p WHERE k ~ '_ag_canc$');
UPDATE public.professionals SET user_id=pg_temp.v(l||'_barbeiro') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l WHERE id=pg_temp.v(l||'_prof');
UPDATE public.professionals SET user_id=pg_temp.v(l||'_colega') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l WHERE id=pg_temp.v(l||'_prof2');
-- "ex" saiu da equipe, mas o cadastro de profissional ficou
INSERT INTO public.professionals(id,shop_id,name,active,user_id) SELECT pg_temp.v(l||'_prof4'),pg_temp.v(l||'_loja'),'Ex',true,pg_temp.v(l||'_ex') FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l;
INSERT INTO public.appointments(id,shop_id,professional_id,service_id,client_id,starts_at,ends_at,status,price,preco_a_confirmar)
 SELECT pg_temp.v(l||'_ag_valor'),pg_temp.v(l||'_loja'),pg_temp.v(l||'_prof'),pg_temp.v(l||'_serv'),pg_temp.v(l||'_ficha'),i,i+interval '30 min','confirmed',0,true
 FROM unnest(array['teste','plano','ativa','suspensa','bloqueada']) l,(VALUES(date_trunc('day',now())+interval '7 days 15 hours')) t(i);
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
  PERFORM pg_temp.tenta(l,'continua','dona','confirmar','SELECT public.brizu_mudar_status_atendimento({ag_fut},''confirmed'')->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','voltar a pendente','SELECT public.brizu_mudar_status_atendimento({ag_fut},''pending'')->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','marcar falta','SELECT public.brizu_mudar_status_atendimento({ag_ja},''no_show'')->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','chegada','SELECT public.brizu_checkin_atendimento({ag_ja})->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','mover para outro dia','SELECT public.brizu_mover_atendimento({ag_fut},{prof},date_trunc(''day'',now())+interval ''5 days 15 hours'',true,true)->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','trocar de profissional','SELECT public.brizu_mover_atendimento({ag_fut},{prof2},date_trunc(''day'',now())+interval ''5 days 15 hours'',true,true)->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','45 dias, dentro do que era','SELECT public.brizu_mover_atendimento({ag_longe},{prof},date_trunc(''day'',now())+interval ''44 days 15 hours'',true,true)->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','cliente','cliente remarca','SELECT ok::text FROM public.reschedule_appointment_authorized({ag_fut},date_trunc(''day'',now())+interval ''5 days 15 hours'')');
  PERFORM pg_temp.tenta(l,'continua','servidor','servidor remarca','SELECT ok::text||coalesce('' ''||error,'''') FROM public.reschedule_appointment_safe({ag_fut},{prof},date_trunc(''day'',now())+interval ''5 days 15 hours'',date_trunc(''day'',now())+interval ''5 days 15 hours 30 min'')');
  PERFORM pg_temp.tenta(l,'continua','cliente','cliente confirma presença','SELECT (public.brizu_confirmar_presenca_do_cliente({ag_fut})=''confirmada'')::text');
  PERFORM pg_temp.tenta(l,'continua','dona','cobrar atendimento marcado','SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento({loja},{ag_ja})');
  PERFORM pg_temp.tenta(l,'continua','dona','fixar o valor "a combinar"','SELECT public.brizu_confirmar_preco_do_atendimento({ag_valor},80)->>''ok''');
  PERFORM pg_temp.tenta(l,'continua','dona','pôr item em comanda aberta','INSERT INTO public.comanda_items(comanda_id,shop_id,kind,service_id,name,unit_price_cents,quantity,total_cents) VALUES({comanda},{loja},''service'',{serv},''Corte'',3000,1,3000)');
  PERFORM pg_temp.tenta(l,'continua','dona','tirar item','SELECT ok::text FROM public.dz23_remove_comanda_item({loja},(SELECT i.id FROM public.comanda_items i WHERE i.comanda_id={comanda}))');
  PERFORM pg_temp.tenta(l,'continua','dona','cancelar comanda','SELECT ok::text FROM public.dz23_cancel_comanda({loja},{comanda})');
  PERFORM pg_temp.tenta(l,'continua','dona','desativar profissional','UPDATE public.professionals SET active=false WHERE id={prof}');
  PERFORM pg_temp.tenta(l,'continua','dona','desativar pela tela','SELECT ''true'' FROM public.brizu_ativar_profissional({loja},{prof},false)');
  PERFORM pg_temp.tenta(l,'para','dona','reativar pela tela','SELECT ''true'' FROM public.brizu_ativar_profissional({loja},{prof3},true)');
  PERFORM pg_temp.tenta(l,'continua','dona','app pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','socia','sócia pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','equipe','administração pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','gerente','gerência pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','recepcao','recepção pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','barbeiro','profissional pode concluir','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'continua','barbeiro','profissional registra a chegada','SELECT public.brizu_checkin_atendimento({ag_ja})->>''ok''');
  PERFORM pg_temp.tenta(l,'para','dona','mover além de 30 dias','SELECT public.brizu_mover_atendimento({ag_fut},{prof},date_trunc(''day'',now())+interval ''32 days 15 hours'',true,true)->>''code''');
  PERFORM pg_temp.tenta(l,'para','cliente','cliente além de 30 dias','SELECT error FROM public.reschedule_appointment_authorized({ag_fut},date_trunc(''day'',now())+interval ''32 days 15 hours'')');
  PERFORM pg_temp.tenta(l,'para','dona','além do que já era','SELECT public.brizu_mover_atendimento({ag_longe},{prof},date_trunc(''day'',now())+interval ''46 days 15 hours'',true,true)->>''code''');
  PERFORM pg_temp.tenta(l,'para','dona','desativar e editar junto','UPDATE public.professionals SET active=false, commission_pct=90 WHERE id={prof}');
  PERFORM pg_temp.tenta(l,'para','dona','editar profissional','UPDATE public.professionals SET name=''Outro'' WHERE id={prof}');
  PERFORM pg_temp.tenta(l,'para','dona','cadastrar inativo direto','INSERT INTO public.professionals(shop_id,name,active) VALUES({loja},''Novo'',false)');
  PERFORM pg_temp.tenta(l,'para','dona','abrir comanda avulsa','SELECT (id IS NOT NULL)::text FROM public.dz23_open_comanda({loja},{ficha})');
  PERFORM pg_temp.tenta(l,'para','servidor','agendar novo','INSERT INTO public.appointments(shop_id,professional_id,service_id,client_id,starts_at,ends_at,status,price) VALUES({loja},{prof},{serv},{ficha},date_trunc(''day'',now())+interval ''6 days 15 hours'',date_trunc(''day'',now())+interval ''6 days 15 hours 30 min'',''confirmed'',50)');
  PERFORM pg_temp.tenta(l,'para','servidor','esticar o atendimento','UPDATE public.appointments SET ends_at=ends_at+interval ''1 hour'' WHERE id={ag_fut}');
  PERFORM pg_temp.tenta(l,'para','servidor','trocar o serviço junto','UPDATE public.appointments SET starts_at=starts_at+interval ''1 hour'', ends_at=ends_at+interval ''1 hour'', client_id=NULL WHERE id={ag_fut}');
  PERFORM pg_temp.tenta(l,'para','servidor','mexer no que já foi cancelado','UPDATE public.appointments SET starts_at=starts_at+interval ''1 hour'', ends_at=ends_at+interval ''1 hour'' WHERE id={ag_canc}');
  PERFORM pg_temp.tenta(l,'nunca','colega','chegada no atendimento do colega','SELECT public.brizu_checkin_atendimento({ag_ja})->>''ok''');
  PERFORM pg_temp.tenta(l,'nunca','servidor','o colega é o profissional do atendimento','SELECT public.brizu_profissional_do_atendimento({ag_ja},{colega})::text');
  PERFORM pg_temp.tenta(l,'nunca','cliente','cliente pergunta','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'nunca','ex','ex-membro pergunta','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'nunca','ex','ex-membro registra a chegada','SELECT public.brizu_checkin_atendimento({ag_ja})->>''ok''');
  PERFORM pg_temp.tenta(l,'nunca','fora','profissional de outro estabelecimento pergunta','SELECT public.brizu_pode_encerrar({loja})::text');
  PERFORM pg_temp.tenta(l,'nunca','fora','profissional de outro estabelecimento registra a chegada','SELECT public.brizu_checkin_atendimento({ag_ja})->>''ok''');
END LOOP; END $$;
RESET SESSION AUTHORIZATION;
CREATE FUNCTION pg_temp.papel(_loja text,_quem text) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub',CASE WHEN _quem<>'servidor' THEN pg_temp.v(_loja||'_'||_quem) END,'role',CASE WHEN _quem='servidor' THEN 'service_role' ELSE 'authenticated' END))::text, true);
  EXECUTE 'SET LOCAL ROLE '||CASE WHEN _quem='servidor' THEN 'service_role' ELSE 'authenticated' END; END $f$;
SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE l text; c uuid; r record; v text; BEGIN FOREACH l IN ARRAY array['teste','plano','ativa','suspensa','bloqueada'] LOOP BEGIN
  v:='';
  PERFORM pg_temp.papel(l,'servidor');
  INSERT INTO public.customer_payments(id,shop_id,appointment_id,client_id,customer_name,service_name,amount_cents,deposit_amount_cents,method,status,provider,provider_payment_id)
    VALUES (pg_temp.v(l||'_pago'),pg_temp.v(l||'_loja'),pg_temp.v(l||'_ag_fut'),pg_temp.v(l||'_ficha'),'Cliente','Corte',2000,2000,'PIX','PENDING','STRIPE','pi_prova_'||l);
  UPDATE public.customer_payments SET status='PAID', paid_at=now() WHERE id=pg_temp.v(l||'_pago');
  INSERT INTO public.customer_payment_refunds(shop_id,payment_id,amount_cents,idempotency_key,status) VALUES (pg_temp.v(l||'_loja'),pg_temp.v(l||'_pago'),500,'dev-'||l,'RESERVED');
  v:=v||'sinal pago, devolucao; ';
  -- quem conclui é o profissional do atendimento, como na tela dele
  RESET ROLE; PERFORM pg_temp.papel(l,'barbeiro');
  IF public.brizu_pode_encerrar(pg_temp.v(l||'_loja')) IS NOT TRUE THEN v:=v||'NAO CONCLUI'; RAISE EXCEPTION USING ERRCODE='ZZ998', MESSAGE=v; END IF;
  RESET ROLE; PERFORM pg_temp.papel(l,'servidor');
  IF public.brizu_profissional_do_atendimento(pg_temp.v(l||'_ag_ja'), pg_temp.v(l||'_barbeiro')) IS NOT TRUE THEN RAISE EXCEPTION 'não é do profissional'; END IF;
  PERFORM public.complete_appointment_with_consumption(pg_temp.v(l||'_ag_ja'), pg_temp.v(l||'_barbeiro'));
  v:=v||'concluido; ';
  RESET ROLE; PERFORM pg_temp.papel(l,'dona');
  SELECT to_jsonb(x) AS j INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.v(l||'_loja'),pg_temp.v(l||'_ag_ja')) x;
  c:=(r.j->>'comanda_id')::uuid; v:=v||'comanda '||r.j::text||'; ';
  SELECT to_jsonb(x) AS j INTO r FROM public.dz23_close_comanda(pg_temp.v(l||'_loja'),c,'cash') x;
  v:=v||'fechou '||r.j::text||'; ';
  SELECT to_jsonb(x) AS j INTO r FROM public.brizu_usar_sessao_do_pacote(pg_temp.v(l||'_pacote_c'), gen_random_uuid()) x;
  v:=v||'pacote '||r.j::text;
  RAISE EXCEPTION USING ERRCODE='ZZ998', MESSAGE=v;
 EXCEPTION WHEN SQLSTATE 'ZZ998' THEN v:=SQLERRM; WHEN OTHERS THEN v:=v||'ERRO '||SQLSTATE||' '||SQLERRM; END;
 RESET ROLE; INSERT INTO res(loja,grupo,acao,veio) VALUES(l,'dinheiro',l,v); END LOOP; END $$;
RESET SESSION AUTHORIZATION;

CREATE TEMP VIEW conferido AS
-- sem resposta só vale em "para", que pergunta pelo código do erro (nulo = passou); no resto, só "true"
SELECT r.*, r.veio ~ CASE r.grupo WHEN 'para' THEN '^PASSOU (devolveu (true|nulo)$|[1-9][0-9]* linha)'
                                  ELSE '^PASSOU (devolveu true$|[1-9][0-9]* linha)' END AS aceitou,
       CASE r.grupo WHEN 'continua' THEN r.loja IN ('teste', 'plano', 'ativa') WHEN 'para' THEN r.loja = 'ativa' ELSE false END AS devia
  FROM res r WHERE r.grupo <> 'dinheiro';
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s em %s: %s', acao, loja, veio), E'\n' ORDER BY ord) INTO v FROM conferido WHERE aceitou <> devia;
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU:\n%', v; END IF;
  IF (SELECT count(*) FROM conferido) <> 215 THEN RAISE EXCEPTION 'FALHOU: faltou caso, vieram %', (SELECT count(*) FROM conferido); END IF;
  -- do sinal ao dinheiro na mão, sem caixa aberto; suspenso e bloqueado só recebem e devolvem o on-line
  SELECT string_agg(loja || ': ' || veio, E'\n') INTO v FROM res
   WHERE grupo = 'dinheiro' AND veio !~ CASE WHEN loja IN ('teste', 'plano', 'ativa')
     THEN '^sinal pago, devolucao; concluido; comanda .*"ok": true.*fechou .*"ok": true.*"total_cents": 5000.*pacote .*"ok": true'
     ELSE '^sinal pago, devolucao; NAO CONCLUI$' END;
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU (dinheiro):\n%', v; END IF;
  IF (SELECT count(*) FROM res WHERE grupo = 'dinheiro') <> 5 THEN RAISE EXCEPTION 'FALHOU: faltou estabelecimento no dinheiro'; END IF;
END $$;
SELECT 'plano vencido encerra o que existe: OK' AS resultado;
ROLLBACK;
