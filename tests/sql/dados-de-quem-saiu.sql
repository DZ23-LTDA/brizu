-- Apagar os dados do profissional que excluiu a conta (migração 20261124003521), no banco EM VIGOR:
--   1) tabelas fechadas à API; quem chama cada função;
--   2) antes do prazo, horário futuro segura, e a gestão vê quais são; nada muda;
--   3) vencido, só com a confirmação: cancela, avisa o cliente e deixa a devolução pedida;
--   4) o que não volta sozinho fica pendente com o estabelecimento, nunca como devolvido; repasse em movimento segura;
--   5) concluído: a ficha sem nome, foto e especialidade; o dinheiro igual; a dona ainda lê o nome no acerto;
--   6) a ficha não volta: renomear, reativar, religar e marcar são recusados;
--   7) quem saiu da equipe antes e excluiu a conta depois; ficha que passou a outra conta fica como está;
--   8) a rotina que apaga o nome nasce desligada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql AS $f$ SELECT i.id FROM ids i WHERE i.nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _era text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _era THEN RAISE EXCEPTION '%: veio %, era para ser %', _o_que, _veio, _era; END IF;
END $f$;
-- roda como a pessoa (ou o servidor) e devolve o texto, ou o erro
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN _quem = 'servidor' THEN '{"role":"service_role"}'
    ELSE json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text END, true);
  EXECUTE 'SET LOCAL ROLE ' || CASE WHEN _quem = 'servidor' THEN 'service_role' ELSE 'authenticated' END;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.conclui(_pessoa text, _cancelar boolean, _so_conferir boolean DEFAULT false) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como('servidor', format('SELECT public.concluir_pedido_de_exclusao(%L, %L, NULL, %L, %L)',
    (SELECT r.id FROM public.account_deletion_requests r WHERE r.user_id = pg_temp.id(_pessoa) ORDER BY r.requested_at DESC LIMIT 1),
    pg_temp.id('plataforma'), _so_conferir, _cancelar)) $f$;
CREATE FUNCTION pg_temp.ficha(_n text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws('|', p.name, coalesce(p.specialty, '-'), coalesce(p.photo_url, '-'), p.active, p.user_id IS NOT NULL)
    FROM public.professionals p WHERE p.id = pg_temp.id(_n) $f$;
CREATE FUNCTION pg_temp.horario(_nome text, _ficha text, _quando interval) RETURNS void LANGUAGE sql AS $f$
  WITH a AS (INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
    VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id(_ficha), pg_temp.id('servico'), now() + _quando, now() + _quando + interval '30 minutes', 50, 'confirmed')
    RETURNING id)
  INSERT INTO ids SELECT _nome, a.id FROM a $f$;
CREATE FUNCTION pg_temp.pagou(_nome text, _horario text, _provedor text) RETURNS void LANGUAGE sql AS $f$
  WITH p AS (INSERT INTO public.customer_payments
      (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
    VALUES (pg_temp.id('loja'), pg_temp.id(_horario), pg_temp.id('cliente'), 2000, 0, 0, CASE _provedor WHEN 'STRIPE' THEN 'CARD' ELSE 'PIX' END,
            'PAID', _provedor, 'pi_prova' || replace(gen_random_uuid()::text, '-', '')) RETURNING id)
  INSERT INTO ids SELECT _nome, p.id FROM p $f$;

DO $$
DECLARE q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'gerente', 'recepcao', 'ana', 'bia', 'caio', 'davi', 'plataforma', 'estranho'] LOOP
    v := gen_random_uuid();
    INSERT INTO ids VALUES (q, v);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-saida-' || v || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES ('{barbearia}', pg_temp.id('dona'), 'Prova da saída', 'prova-saida-' || pg_temp.id('dona'), now() + interval '30 days', 'America/Sao_Paulo') RETURNING id INTO v;
  INSERT INTO ids VALUES ('loja', v);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v, pg_temp.id('dona'), 'owner'), (v, pg_temp.id('gerente'), 'manager'), (v, pg_temp.id('recepcao'), 'reception'),
    (v, pg_temp.id('ana'), 'professional'), (v, pg_temp.id('bia'), 'professional'), (v, pg_temp.id('caio'), 'professional'),
    (v, pg_temp.id('davi'), 'professional');
  FOREACH q IN ARRAY ARRAY['ana', 'bia', 'caio', 'davi'] LOOP
    INSERT INTO public.professionals (shop_id, user_id, name, specialty, photo_url)
    VALUES (pg_temp.id('loja'), pg_temp.id(q), 'Nome de ' || q, 'Corte', 'https://exemplo.invalid/' || q || '.webp') RETURNING id INTO v;
    INSERT INTO ids VALUES ('f:' || q, v);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente da prova', '61900003521') RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja'), 'Corte', 50, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('servico', v);
  PERFORM pg_temp.horario('a1', 'f:ana', interval '2 days');
  PERFORM pg_temp.horario('a2', 'f:ana', interval '3 days');
  PERFORM pg_temp.horario('passado', 'f:ana', interval '-2 days');
  PERFORM pg_temp.pagou('pago', 'a1', 'STRIPE');
  PERFORM pg_temp.pagou('preso', 'a2', 'WOOVI');
  INSERT INTO public.commissions (shop_id, professional_id, amount, status) VALUES (pg_temp.id('loja'), pg_temp.id('f:ana'), 12.34, 'pending');
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (pg_temp.id('loja'), 'closed', 5000, now()) RETURNING id INTO v;
  INSERT INTO private.brizu_gorjetas (shop_id, comanda_id, profissional_id, profissional_nome, valor_cents, forma, registrada_em)
  VALUES (pg_temp.id('loja'), v, pg_temp.id('f:ana'), 'Nome de ana', 700, 'pix', now());
  INSERT INTO public.account_deletion_requests (user_id, tipo, email) VALUES (pg_temp.id('ana'), 'pendente', 'ana@teste.invalid');
  SET LOCAL session_replication_role = origin;
END $$;

-- 1) quem alcança o quê
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['private.brizu_avisos_de_saida', 'private.brizu_cancelados_na_saida', 'private.brizu_nomes_de_quem_saiu', 'private.brizu_guarda_do_nome', 'private.brizu_saidas_da_ficha'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE') THEN RAISE EXCEPTION '1) % alcança %', r, t; END IF;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.igual('1) concluir é só do servidor',
    concat_ws(',', has_function_privilege('anon', 'public.concluir_pedido_de_exclusao(uuid,uuid,text,boolean,boolean)', 'EXECUTE'),
      has_function_privilege('authenticated', 'public.concluir_pedido_de_exclusao(uuid,uuid,text,boolean,boolean)', 'EXECUTE'),
      has_function_privilege('service_role', 'public.concluir_pedido_de_exclusao(uuid,uuid,text,boolean,boolean)', 'EXECUTE')), 'f,f,t');
END $$;

-- 1b) o e-mail à dona: uma vez na entrada, outra perto do fim, sem dado de cliente nem motivo
DO $$
DECLARE v jsonb; p uuid := (SELECT r.id FROM public.account_deletion_requests r WHERE r.user_id = pg_temp.id('ana'));
BEGIN
  PERFORM pg_temp.igual('1b) só o servidor pega', pg_temp.como('dona', 'SELECT public.brizu_pegar_avisos_de_saida()'), 'ERRO permission denied for function brizu_pegar_avisos_de_saida');
  v := pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb;
  PERFORM pg_temp.igual('1b) um aviso só: nem gerente, nem recepção, nem quem saiu', (SELECT count(*)::text FROM jsonb_array_elements(v) AS x WHERE x ->> 'pedido_id' = p::text), '1');
  SELECT x INTO v FROM jsonb_array_elements(v) AS x WHERE x ->> 'pedido_id' = p::text;
  PERFORM pg_temp.igual('1b) entrada, só para a dona', concat_ws('|', v ->> 'momento', v ->> 'quem', v ->> 'para'),
    'entrada|Nome de ana|prova-saida-' || pg_temp.id('dona') || '@teste.invalid');
  PERFORM pg_temp.igual('1b) nada além disso sai do banco', (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(v) AS k), 'ate,loja,momento,para,pedido_id,quem,shop_id,user_id');
  PERFORM pg_temp.igual('1b) quem pegou tem a vez', (SELECT count(*)::text FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'pedido_id' = p::text), '0');
  UPDATE private.brizu_avisos_de_saida SET pego_em = now() - interval '16 minutes' WHERE pedido_id = p;
  PERFORM pg_temp.igual('1b) não mandou em 15 min: volta', (SELECT count(*)::text FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'pedido_id' = p::text), '1');
  PERFORM pg_temp.como('servidor', format('SELECT public.brizu_aviso_de_saida_enviado(%L, %L, ''entrada'', %L)', p, pg_temp.id('loja'), pg_temp.id('dona')));
  UPDATE private.brizu_avisos_de_saida SET pego_em = now() - interval '1 day' WHERE pedido_id = p;
  PERFORM pg_temp.igual('1b) enviado não repete', (SELECT count(*)::text FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'pedido_id' = p::text), '0');
  UPDATE public.account_deletion_requests SET requested_at = now() - interval '13 days' WHERE id = p;
  PERFORM pg_temp.igual('1b) perto do fim avisa de novo', (SELECT string_agg(x ->> 'momento', ',') FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'pedido_id' = p::text), 'perto_do_fim');
  -- desistiu: nem e-mail nem aviso na tela
  UPDATE public.account_deletion_requests SET status = 'cancelada', desistencia = 'mudei de ideia' WHERE id = p;
  DELETE FROM private.brizu_avisos_de_saida WHERE pedido_id = p;
  PERFORM pg_temp.igual('1b) desistiu, sem e-mail', (SELECT count(*)::text FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'pedido_id' = p::text), '0');
  PERFORM pg_temp.igual('1b) desistiu, sem aviso na tela', pg_temp.como('dona', format('SELECT public.brizu_saidas_da_equipe(%L)', pg_temp.id('loja'))), '[]');
  UPDATE public.account_deletion_requests SET status = 'pendente', desistencia = NULL, requested_at = now() WHERE id = p;
END $$;

-- 2) antes do prazo
DO $$
DECLARE q text; v text; ler text := format('SELECT public.brizu_saidas_da_equipe(%L)', pg_temp.id('loja'));
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'gerente'] LOOP
    v := pg_temp.como(q, ler);
    PERFORM pg_temp.igual('2) os horários que a gestão vê: ' || q, (v::jsonb -> 0 ->> 'nome') || ':' || jsonb_array_length(v::jsonb -> 0 -> 'horarios'), 'Nome de ana:2');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['recepcao', 'bia', 'ana', 'estranho'] LOOP
    PERFORM pg_temp.igual('2) quem não é gestão: ' || q, pg_temp.como(q, ler), 'ERRO forbidden');
  END LOOP;
  PERFORM pg_temp.igual('2) segura', pg_temp.conclui('ana', false), 'horarios');
  PERFORM pg_temp.igual('2) confirmar não adianta o prazo', pg_temp.conclui('ana', true), 'horarios');
  PERFORM pg_temp.igual('2) nada mudou', pg_temp.ficha('f:ana'), 'Nome de ana|Corte|https://exemplo.invalid/ana.webp|t|t');
END $$;

-- 3 e 4) vencido
DO $$
DECLARE v jsonb;
BEGIN
  UPDATE public.account_deletion_requests SET requested_at = now() - interval '16 days' WHERE user_id = pg_temp.id('ana');
  PERFORM pg_temp.igual('3) vencido pede confirmação', pg_temp.conclui('ana', false), 'horarios_vencido');
  -- repasse em movimento: espera
  INSERT INTO private.brizu_repasses (shop_id, payment_id, tipo, stripe_dispute_id, bruto_cents, situacao, enviado_em)
  VALUES (pg_temp.id('loja'), pg_temp.id('pago'), 'tirar', 'dp_provasaida', 100, 'enviado', now());
  PERFORM pg_temp.igual('4) repasse em movimento segura', pg_temp.conclui('ana', true), 'pagamento');
  DELETE FROM private.brizu_repasses WHERE payment_id = pg_temp.id('pago');
  v := pg_temp.como('servidor', format('SELECT public.brizu_o_que_segura_a_saida(ARRAY[%L]::uuid[]) -> %L',
    (SELECT id FROM public.account_deletion_requests WHERE user_id = pg_temp.id('ana')),
    (SELECT id FROM public.account_deletion_requests WHERE user_id = pg_temp.id('ana'))))::jsonb;
  PERFORM pg_temp.igual('4) a plataforma vê qual', concat_ws('|', v ->> 'horarios', v ->> 'a_devolver_cents', v #>> '{presos,0,pagamento_id}', v #>> '{presos,0,motivo}', jsonb_array_length(v -> 'presos')),
    '2|4000|' || pg_temp.id('preso') || '|provedor|1');
  PERFORM pg_temp.igual('4) ninguém foi cancelado', (SELECT string_agg(status::text, ',') FROM public.appointments WHERE id IN (pg_temp.id('a1'), pg_temp.id('a2'))), 'confirmed,confirmed');

  PERFORM pg_temp.igual('3) conferir não muda nada', pg_temp.conclui('ana', true, true) || ':' || pg_temp.ficha('f:ana'), 'livre:Nome de ana|Corte|https://exemplo.invalid/ana.webp|t|t');
  PERFORM pg_temp.igual('3) conclui', pg_temp.conclui('ana', true), 'concluida');
  PERFORM pg_temp.igual('3) cancelou os futuros, e só eles', (SELECT string_agg(i.nome || ':' || a.status, ',' ORDER BY i.nome)
    FROM ids i JOIN public.appointments a ON a.id = i.id), 'a1:canceled,a2:canceled,passado:confirmed');
  PERFORM pg_temp.igual('3) a devolução pedida, na chave que o servidor conclui', (SELECT string_agg(r.amount_cents || ':' || r.status || ':' || (r.idempotency_key = pg_temp.id('pago') || ':cancelamento:' || pg_temp.id('a1') || ':' || pg_temp.id('pago')), ',')
    FROM public.customer_payment_refunds r WHERE r.payment_id = pg_temp.id('pago')), '2000:RESERVED:true');
  PERFORM pg_temp.igual('4) a pendência não é devolução', (SELECT r.status || ':' || r.amount_cents || ':' || p.status || ':' || p.refunded_cents FROM public.customer_payment_refunds r
    JOIN public.customer_payments p ON p.id = r.payment_id WHERE p.id = pg_temp.id('preso')), 'CANCELED:2000:PAID:0');
  PERFORM pg_temp.igual('4) a dona a vê em Hoje', pg_temp.como('dona', format('SELECT string_agg(f.pagamento_id || '':'' || f.valor_cents, '','') FROM public.brizu_devolucoes_que_falharam(%L) f', pg_temp.id('loja'))), pg_temp.id('preso') || ':2000');
  PERFORM pg_temp.igual('4) e não pode ficar com o valor', pg_temp.como('dona', format('SELECT public.brizu_ficar_com_o_valor(%L)', (SELECT id FROM public.customer_payment_refunds WHERE payment_id = pg_temp.id('preso')))), 'ERRO O cliente não cancelou este horário: o valor precisa ser devolvido.');
  PERFORM pg_temp.igual('4) o pendente não vira receita', (SELECT count(*)::text FROM public.finance_entries f WHERE f.appointment_id = pg_temp.id('a2')), '0');
  PERFORM pg_temp.igual('4) a lista diz que precisa voltar', pg_temp.como('dona', format('SELECT bool_and(f.precisa_voltar)::text FROM public.brizu_devolucoes_que_falharam(%L) f', pg_temp.id('loja'))), 'true');
  -- o e-mail do valor a devolver, sem horário futuro nenhum
  PERFORM pg_temp.igual('4) a dona recebe o e-mail do valor', (SELECT string_agg(concat_ws(':', x ->> 'momento', x ->> 'clientes', x ->> 'valor_cents', x ->> 'para' = 'prova-saida-' || pg_temp.id('dona') || '@teste.invalid'), ',') FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'shop_id' = pg_temp.id('loja')::text AND x ->> 'momento' = 'devolucao'), 'devolucao:1:2000:t');
  PERFORM pg_temp.como('servidor', format('SELECT public.brizu_aviso_de_saida_enviado(%L, %L, ''devolucao'', %L)', (SELECT r.id FROM public.account_deletion_requests r JOIN private.brizu_cancelados_na_saida s ON s.pedido_id = r.id LIMIT 1), pg_temp.id('loja'), pg_temp.id('dona')));
  PERFORM pg_temp.igual('4) e só uma vez', coalesce((SELECT string_agg(concat_ws(':', x ->> 'momento', x ->> 'clientes', x ->> 'valor_cents', x ->> 'para' = 'prova-saida-' || pg_temp.id('dona') || '@teste.invalid'), ',') FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'shop_id' = pg_temp.id('loja')::text AND x ->> 'momento' = 'devolucao'), 'nenhum'), 'nenhum');
  -- a dona devolve de novo pela tela, e a tentativa nova falha
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key, failure_reason, created_at, updated_at)
  VALUES (pg_temp.id('preso'), pg_temp.id('loja'), 2000, 'FAILED', 'prova-nova-tentativa', 'expired_or_canceled_card', now() + interval '1 minute', now() + interval '2 minutes');
  PERFORM pg_temp.igual('4) outra falha depois avisa de novo', (SELECT string_agg(concat_ws(':', x ->> 'momento', x ->> 'clientes', x ->> 'valor_cents', x ->> 'para' = 'prova-saida-' || pg_temp.id('dona') || '@teste.invalid'), ',') FROM jsonb_array_elements(pg_temp.como('servidor', 'SELECT public.brizu_pegar_avisos_de_saida()')::jsonb) AS x WHERE x ->> 'shop_id' = pg_temp.id('loja')::text AND x ->> 'momento' = 'devolucao'), 'devolucao:1:2000:t');
  DELETE FROM public.customer_payment_refunds WHERE idempotency_key = 'prova-nova-tentativa';
  -- a dona tenta devolver e falha de novo: a regra continua valendo
  UPDATE public.customer_payment_refunds SET failure_reason = 'expired_or_canceled_card' WHERE payment_id = pg_temp.id('preso');
  PERFORM pg_temp.igual('4) nem depois de outra falha', pg_temp.como('dona', format('SELECT public.brizu_ficar_com_o_valor(%L)', (SELECT id FROM public.customer_payment_refunds WHERE payment_id = pg_temp.id('preso')))), 'ERRO O cliente não cancelou este horário: o valor precisa ser devolvido.');
  -- um cancelamento que não veio da saída: a escolha continua como era
  DELETE FROM private.brizu_cancelados_na_saida WHERE appointment_id = pg_temp.id('a2');
  PERFORM pg_temp.igual('4) numa falha comum a lista não obriga', pg_temp.como('dona', format('SELECT bool_or(f.precisa_voltar)::text FROM public.brizu_devolucoes_que_falharam(%L) f', pg_temp.id('loja'))), 'false');
  PERFORM pg_temp.igual('4) e a dona ainda escolhe ficar', pg_temp.como('dona', format('SELECT public.brizu_ficar_com_o_valor(%L)::text', (SELECT id FROM public.customer_payment_refunds WHERE payment_id = pg_temp.id('preso')))), 'true');
  PERFORM pg_temp.igual('4) só o aviso desse horário fala do valor', (SELECT string_agg(i.nome, ',') FROM public.outbox_events e JOIN ids i ON i.id = e.aggregate_id
    WHERE e.channel = 'whatsapp' AND e.payload ->> 'devolucao_com_a_loja' = 'true'), 'a2');
  PERFORM pg_temp.igual('4) o registro da plataforma diz quantos e quanto', (SELECT concat_ws(':', l.metadata ->> 'horarios_cancelados', l.metadata ->> 'devolucoes_pendentes', l.metadata ->> 'devolucoes_pendentes_cents')
    FROM public.platform_audit_log l WHERE l.target_user_id = pg_temp.id('ana') AND l.action = 'account_deletion.completed'), '2:1:2000');
  PERFORM pg_temp.igual('3) um aviso ao cliente por horário cancelado', (SELECT string_agg(i.nome, ',' ORDER BY i.nome) FROM public.outbox_events e
    JOIN ids i ON i.id = e.aggregate_id WHERE e.channel = 'whatsapp' AND e.payload ->> 'status' = 'canceled'), 'a1,a2');
  PERFORM pg_temp.igual('3) repetir', pg_temp.conclui('ana', true), 'concluida');
END $$;

-- 5) o que ficou
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.igual('5) a ficha', pg_temp.ficha('f:ana'), 'Profissional que saiu|-|-|f|f');
  PERFORM pg_temp.igual('5) a conta', (SELECT count(*)::text FROM auth.users WHERE id = pg_temp.id('ana')), '0');
  v := pg_temp.como('dona', format('SELECT public.brizu_comissoes_resumo(%L)', pg_temp.id('loja')));
  PERFORM pg_temp.igual('5) a dona sabe a quem deve, e quanto', (v::jsonb #>> '{profissionais,0,nome}') || ':' || (v::jsonb ->> 'pendente_centavos'), 'Nome de ana:1234');
  v := pg_temp.como('dona', format('SELECT public.brizu_gorjetas_da_loja(%L)', pg_temp.id('loja')));
  PERFORM pg_temp.igual('5) a gorjeta a entregar', (v::jsonb #>> '{a_entregar,0,nome}') || ':' || (v::jsonb #>> '{a_entregar,0,total_cents}'), 'Nome de ana:700');
  PERFORM pg_temp.igual('5) o histórico do horário', (SELECT p.name FROM public.appointments a JOIN public.professionals p ON p.id = a.professional_id WHERE a.id = pg_temp.id('passado')), 'Profissional que saiu');
  -- a dona paga o que falta
  v := pg_temp.como('dona', format('SELECT public.brizu_pagar_comissoes(%L, %L, 1, 1234, 0, gen_random_uuid(), 0, ''pix'', now())', pg_temp.id('loja'), pg_temp.id('f:ana')));
  PERFORM pg_temp.igual('5) a comissão paga', (SELECT string_agg(c.status, ',') FROM public.commissions c WHERE c.professional_id = pg_temp.id('f:ana')), 'paid');
  v := pg_temp.como('dona', format('SELECT public.brizu_entregar_gorjetas(%L, ARRAY(SELECT g.id FROM jsonb_to_recordset(public.brizu_gorjetas_da_loja(%L) #> ''{a_entregar,0,gorjetas}'') AS g(id uuid)), ''pix'')',
    pg_temp.id('loja'), pg_temp.id('loja')));
  PERFORM pg_temp.igual('5) a gorjeta entregue', v::jsonb ->> 'ok', 'true');
  PERFORM pg_temp.igual('5) o pedido fechado sem e-mail', (SELECT status || ':' || (email IS NULL) FROM public.account_deletion_requests WHERE user_id = pg_temp.id('ana')), 'concluida:true');
END $$;

-- 6) a ficha não volta
DO $$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['name = ''Nome de ana''', 'active = true', 'user_id = ' || quote_literal(pg_temp.id('estranho')), 'specialty = ''Corte'''] LOOP
    BEGIN
      EXECUTE format('UPDATE public.professionals SET %s WHERE id = %L', c, pg_temp.id('f:ana'));
      RAISE EXCEPTION '6) passou: %', c;
    EXCEPTION WHEN raise_exception THEN
      PERFORM pg_temp.igual('6) ' || c, SQLERRM, 'profissional_saiu');
    END;
  END LOOP;
  BEGIN
    PERFORM pg_temp.horario('novo', 'f:ana', interval '5 days');
    RAISE EXCEPTION '6) marcou com quem saiu';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.igual('6) marcar', SQLERRM, 'profissional_saiu');
  END;
END $$;

-- 7) saiu antes, excluiu depois: por cada caminho de saída
DO $$
DECLARE v_pedido uuid;
BEGIN
  PERFORM pg_temp.igual('7) a Bia sai sozinha', coalesce(pg_temp.como('bia', format('SELECT public.brizu_sair_da_equipe(%L)::text', pg_temp.id('loja'))), ''), '');
  PERFORM pg_temp.como('dona', format('WITH x AS (DELETE FROM public.shop_members WHERE shop_id = %L AND user_id IN (%L, %L) RETURNING 1) SELECT count(*) FROM x',
    pg_temp.id('loja'), pg_temp.id('caio'), pg_temp.id('davi')));
  PERFORM pg_temp.igual('7) a ligação das três saídas', (SELECT string_agg(i.nome, ',' ORDER BY i.nome) FROM private.brizu_saidas_da_ficha s
    JOIN ids i ON i.id = s.user_id WHERE s.professional_id = pg_temp.id('f:' || i.nome)), 'bia,caio,davi');
  PERFORM pg_temp.igual('7) quem saiu ainda leva a ficha', (pg_temp.como('servidor', format('SELECT public.exportar_dados_do_titular(%L, %L, %L)',
    pg_temp.id('bia'), '203.0.113.9', 'teste/1.0')) LIKE '%Nome de bia%')::text, 'true');

  -- a ficha do Davi passa a outra conta: a dele não alcança mais
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('estranho'), 'professional');
  UPDATE public.professionals SET user_id = pg_temp.id('estranho') WHERE id = pg_temp.id('f:davi');
  PERFORM pg_temp.igual('7) a ligação some', (SELECT count(*)::text FROM private.brizu_saidas_da_ficha WHERE professional_id = pg_temp.id('f:davi')), '0');

  DELETE FROM public.user_roles WHERE user_id IN (pg_temp.id('bia'), pg_temp.id('caio'), pg_temp.id('davi'));
  PERFORM pg_temp.horario('c1', 'f:caio', interval '4 days');
  INSERT INTO public.account_deletion_requests (user_id, tipo) SELECT pg_temp.id(q), 'imediata' FROM unnest(ARRAY['bia', 'caio', 'davi']) q;
  SELECT id INTO v_pedido FROM public.account_deletion_requests WHERE user_id = pg_temp.id('caio');
  PERFORM pg_temp.igual('7) com horário na ficha, espera a gestão', pg_temp.como('servidor', format('SELECT public.excluir_conta_de_cliente(%L, %L)', pg_temp.id('caio'), v_pedido)), 'horarios');
  SELECT id INTO v_pedido FROM public.account_deletion_requests WHERE user_id = pg_temp.id('bia');
  PERFORM pg_temp.igual('7) sem horário, sai na hora', pg_temp.como('servidor', format('SELECT public.excluir_conta_de_cliente(%L, %L)', pg_temp.id('bia'), v_pedido)), 'excluida');
  SELECT id INTO v_pedido FROM public.account_deletion_requests WHERE user_id = pg_temp.id('davi');
  PERFORM pg_temp.igual('7) o Davi também', pg_temp.como('servidor', format('SELECT public.excluir_conta_de_cliente(%L, %L)', pg_temp.id('davi'), v_pedido)), 'excluida');
  PERFORM pg_temp.igual('7) a ficha da Bia', pg_temp.ficha('f:bia'), 'Profissional que saiu|-|-|f|f');
  PERFORM pg_temp.igual('7) a que já era de outra pessoa fica', pg_temp.ficha('f:davi'), 'Nome de davi|Corte|https://exemplo.invalid/davi.webp|t|t');
END $$;

-- 7b) a troca de dona solta a ficha de quem era dona; duas casas: uma resposta só para o pedido inteiro
DO $$
DECLARE v_pedido uuid; v uuid; v_loja2 uuid; v_f1 uuid; v_f2 uuid;
BEGIN
  INSERT INTO ids VALUES ('eva', gen_random_uuid()), ('nova', gen_random_uuid());
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT i.id, 'prova-saida-' || i.id || '@teste.invalid', now() FROM ids i WHERE i.nome IN ('eva', 'nova');
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES ('{barbearia}', pg_temp.id('eva'), 'Segunda casa', 'prova-saida-2-' || pg_temp.id('eva')) RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja2, pg_temp.id('eva'), 'owner'), (v_loja2, pg_temp.id('nova'), 'admin'), (pg_temp.id('loja'), pg_temp.id('eva'), 'professional');
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (v_loja2, pg_temp.id('eva'), 'Nome de eva') RETURNING id INTO v_f2;
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (pg_temp.id('loja'), pg_temp.id('eva'), 'Nome de eva') RETURNING id INTO v_f1;
  INSERT INTO ids VALUES ('f:eva1', v_f1), ('f:eva2', v_f2);
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.shop_members WHERE shop_id = v_loja2 AND user_id = pg_temp.id('eva');
  UPDATE public.shops SET owner_id = pg_temp.id('nova') WHERE id = v_loja2;
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('eva');
  PERFORM pg_temp.igual('7b) as duas fichas lembradas', (SELECT count(*)::text FROM private.brizu_saidas_da_ficha WHERE user_id = pg_temp.id('eva')), '2');

  DELETE FROM public.user_roles WHERE user_id = pg_temp.id('eva');
  PERFORM pg_temp.horario('e1', 'f:eva1', interval '6 days');
  INSERT INTO public.account_deletion_requests (user_id, tipo) VALUES (pg_temp.id('eva'), 'imediata') RETURNING id INTO v_pedido;
  PERFORM pg_temp.igual('7b) horário numa casa: o pedido inteiro espera', pg_temp.como('servidor', format('SELECT public.excluir_conta_de_cliente(%L, %L)', pg_temp.id('eva'), v_pedido)), 'horarios');
  PERFORM pg_temp.igual('7b) nenhuma das duas mudou', (SELECT string_agg(p.name, ',') FROM public.professionals p WHERE p.id IN (v_f1, v_f2)), 'Nome de eva,Nome de eva');
  UPDATE public.account_deletion_requests SET requested_at = now() - interval '16 days' WHERE id = v_pedido;
  PERFORM pg_temp.igual('7b) vencido, a plataforma conclui as duas', pg_temp.conclui('eva', true), 'concluida');
  PERFORM pg_temp.igual('7b) as duas limpas', (SELECT string_agg(p.name, ',') FROM public.professionals p WHERE p.id IN (v_f1, v_f2)), 'Profissional que saiu,Profissional que saiu');
  PERFORM pg_temp.igual('7b) a conta excluída não deixa ligação', (SELECT count(*)::text FROM private.brizu_saidas_da_ficha WHERE professional_id IN (v_f1, v_f2, pg_temp.id('f:ana'))), '0');
END $$;

-- 8) o prazo do nome
DO $$
BEGIN
  UPDATE private.brizu_nomes_de_quem_saiu SET saiu_em = now() - interval '6 years' WHERE professional_id = pg_temp.id('f:ana');
  PERFORM pg_temp.igual('8) desligada', private.brizu_apagar_nomes_vencidos()::text, '0');
  UPDATE private.brizu_guarda_do_nome SET ligada = true;
  PERFORM pg_temp.igual('8) ligada, só o vencido', private.brizu_apagar_nomes_vencidos()::text, '1');
  PERFORM pg_temp.igual('8) sem nome guardado', private.brizu_nome_para_o_acerto(pg_temp.id('f:ana')), 'Profissional que saiu');
  RAISE NOTICE 'ok: dados de quem saiu';
END $$;
ROLLBACK;
