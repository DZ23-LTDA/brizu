-- Item 1.306 (20261124003578): o que a equipe e o cliente escrevem não chega à sessão de suporte, e ninguém mais perde nada.
--   1. ATAQUE: as 11 tabelas de texto livre somem para o suporte, com linha, contagem e filtro pelo texto;
--   2. as faltas continuam em números, sem as três colunas de texto;
--   3. para cada papel, o que se lia sem a regra do suporte é o que se lê com ela;
--   4. os bloqueios chegam ao suporte por função: período, profissional, repetição e o feriado oficial, sem texto;
--   5. comandas.notes e appointments.cancellation_reason seguem sem escrita pela API;
--   6. com o Realtime carregado (tests/sql/sessao-revogada-realtime-trava.sh), o bloqueio chega à equipe e não ao suporte.
-- Roda como supabase_admin numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
SELECT (to_regclass('realtime.subscription') IS NOT NULL) AS com_realtime \gset
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'),
  ('estranho'), ('dona_de_outro'), ('equipe'), ('equipe_s'), ('suporte_s'), ('loja'), ('segunda_loja'), ('outra_loja'), ('prof'), ('servico'),
  ('ficha'), ('horario'), ('serie'), ('livre'), ('feriado'), ('parecido'), ('do_prof');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.confere(_o text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o, _quer, _veio; END IF;
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', nome || '-' || id || '@teste.invalid', now(), now()
  FROM ids WHERE nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro', 'equipe');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, timezone, ramos)
SELECT pg_temp.id(l), pg_temp.id(d), 'Prova textos', 'prova-textos-' || pg_temp.id(l), now() + interval '10 days',
       'America/Sao_Paulo', ARRAY['barbearia']
  FROM (VALUES ('loja', 'dona'), ('segunda_loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('segunda_loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'profissional', 'professional'),
               ('outra_loja', 'dona_de_outro', 'owner')) AS x(l, p, r)
ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, user_id)
VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'Quem atende', pg_temp.id('profissional'));
INSERT INTO public.services (id, shop_id, name) VALUES (pg_temp.id('servico'), pg_temp.id('loja'), 'Serviço');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Cliente', '+5511900013060', pg_temp.id('cliente'));

-- uma linha de cada, com o texto que não pode sair
INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, description)
VALUES (pg_temp.id('loja'), 'expense', 100, current_date, 'SEGREDO');
INSERT INTO public.financial_ledger_entries (shop_id, entry_type, amount_cents, description) VALUES (pg_temp.id('loja'), 'expense', 100, 'SEGREDO');
INSERT INTO public.payment_refunds (shop_id, amount_cents, reason) VALUES (pg_temp.id('loja'), 100, 'SEGREDO');
INSERT INTO public.stock_movements (shop_id, product_id, kind, quantity, reason) VALUES (pg_temp.id('loja'), gen_random_uuid(), 'in', 1, 'SEGREDO');
INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason)
VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), 'adjust', 1, 'SEGREDO');
INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, points_spent, notes)
VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), gen_random_uuid(), 1, 'SEGREDO');
INSERT INTO public.suppliers (shop_id, name, notes) VALUES (pg_temp.id('loja'), 'Fornecedor', 'SEGREDO');
INSERT INTO public.equipment (shop_id, name, notes) VALUES (pg_temp.id('loja'), 'Equipamento', 'SEGREDO');
INSERT INTO public.client_groups (shop_id, name, description) VALUES (pg_temp.id('loja'), 'Grupo', 'SEGREDO');
INSERT INTO public.nps_responses (shop_id, client_id, score, comment) VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), 3, 'SEGREDO');
INSERT INTO public.review_notifications (review_id, shop_id, channel, status, reason, recipient)
VALUES (gen_random_uuid(), pg_temp.id('loja'), 'email', 'failed', 'SEGREDO', 'SEGREDO');
INSERT INTO public.barber_no_show_events (shop_id, appointment_id, client_id, professional_id, scheduled_at, charge_status,
                                          reason, notes, desfeita_em, motivo_desfeita)
VALUES (pg_temp.id('loja'), pg_temp.id('horario'), pg_temp.id('ficha'), pg_temp.id('prof'), now(), 'waived',
        'SEGREDO', 'SEGREDO', now(), 'SEGREDO');
INSERT INTO public.brizu_bloqueios_semanais (id, shop_id, professional_id, dia_da_semana, inicio, fim, titulo, detalhe, vale_de, vale_ate)
VALUES (pg_temp.id('serie'), pg_temp.id('loja'), pg_temp.id('prof'), 1, '12:00', '13:00', 'SEGREDO', 'SEGREDO', '2027-01-04', '2027-06-28');
-- 'feriado' é a marca do sistema num feriado oficial; 'parecido' imita a marca; 'do_prof' tem a marca, mas não fecha o dia de todos
INSERT INTO public.barber_schedule_blocks (id, shop_id, professional_id, serie_id, starts_at, ends_at, title, reason)
VALUES (pg_temp.id('livre'), pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serie'),
        '2027-01-04 12:00-03', '2027-01-04 13:00-03', 'SEGREDO', 'SEGREDO'),
       (pg_temp.id('feriado'), pg_temp.id('loja'), NULL, NULL,
        '2027-12-25 00:00-03', '2027-12-26 00:00-03', 'SEGREDO', 'feriado_nacional:2027-12-25'),
       (pg_temp.id('parecido'), pg_temp.id('loja'), NULL, NULL,
        '2027-12-24 00:00-03', '2027-12-25 00:00-03', 'SEGREDO', 'feriado_nacional:2027-12-24 SEGREDO'),
       (pg_temp.id('do_prof'), pg_temp.id('loja'), pg_temp.id('prof'), NULL,
        '2027-09-07 00:00-03', '2027-09-08 00:00-03', 'SEGREDO', 'feriado_nacional:2027-09-07');
SET LOCAL session_replication_role = origin;

-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) IS NOT NULL AS ligado FROM aberta;

CREATE FUNCTION pg_temp.quem(_pessoa text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN _pessoa = 'suporte'
    THEN jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id('suporte_s'))
    ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_pessoa)) END $f$;
-- cada chamada é um pedido novo: sem a marca que o gancho deixa no pedido
CREATE FUNCTION pg_temp.como(_pessoa text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', pg_temp.quem(_pessoa)::text, true), set_config('brizu.sem_suporte', '', true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v, 'NADA');
END $f$;

CREATE TEMP TABLE fechadas (tabela text PRIMARY KEY, texto text NOT NULL) ON COMMIT DROP;
INSERT INTO fechadas VALUES
  ('finance_entries', 'description'),
  ('stock_movements', 'reason'), ('loyalty_transactions', 'reason'), ('loyalty_redemptions', 'notes'), ('suppliers', 'notes'),
  ('equipment', 'notes'), ('client_groups', 'description'), ('nps_responses', 'comment'), ('review_notifications', 'reason'),
  ('barber_schedule_blocks', 'title'), ('brizu_bloqueios_semanais', 'titulo');

DO $$
DECLARE
  t record;
  p text;
  v_com text;
  v_leitura text;
  v_pessoas constant text[] := ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro'];
  v_lido jsonb := '{}';
BEGIN
  PERFORM pg_temp.confere('a sessão é mesmo de suporte', pg_temp.como('suporte', 'SELECT public.brizu_estado_da_sessao()'), 'suporte');
  PERFORM pg_temp.confere('e lê o que continua aberto', pg_temp.como('suporte', 'SELECT name FROM public.professionals'), 'Quem atende');

  -- 1) o ataque
  FOR t IN SELECT * FROM fechadas LOOP
    PERFORM pg_temp.confere('ATAQUE: o suporte conta ' || t.tabela, pg_temp.como('suporte', format('SELECT count(*) FROM public.%I', t.tabela)), '0');
    PERFORM pg_temp.confere('ATAQUE: o suporte lê ' || t.tabela, pg_temp.como('suporte', format('SELECT string_agg(to_jsonb(x)::text, '''') FROM public.%I x', t.tabela)), 'NADA');
    PERFORM pg_temp.confere('ATAQUE: o suporte adivinha pelo filtro em ' || t.tabela,
      pg_temp.como('suporte', format('SELECT count(*) FROM public.%I WHERE %I LIKE ''SEGREDO%%''', t.tabela, t.texto)), '0');
    PERFORM pg_temp.confere(t.tabela || ' saiu da lista', (t.tabela = ANY (private.brizu_suporte_portas('leitura_da_loja')))::text, 'false');
  END LOOP;

  -- a API já não lia estas duas, de nenhum papel: seguem fora, e da lista também
  FOREACH v_com IN ARRAY ARRAY['financial_ledger_entries', 'payment_refunds'] LOOP
    FOREACH p IN ARRAY v_pessoas || ARRAY['suporte'] LOOP
      PERFORM pg_temp.confere(p || ' lê ' || v_com, pg_temp.como(p, format('SELECT count(*) FROM public.%I', v_com)), 'SEM PERMISSÃO');
    END LOOP;
    PERFORM pg_temp.confere(v_com || ' saiu da lista', (v_com = ANY (private.brizu_suporte_portas('leitura_da_loja')))::text, 'false');
  END LOOP;

  -- 2) as faltas
  PERFORM pg_temp.confere('o suporte vê a falta em números', pg_temp.como('suporte', 'SELECT charge_status FROM public.barber_no_show_events'), 'waived');
  FOREACH p IN ARRAY v_pessoas || ARRAY['suporte'] LOOP
    FOREACH v_com IN ARRAY ARRAY['reason', 'notes', 'motivo_desfeita'] LOOP
      PERFORM pg_temp.confere(p || ' lê ' || v_com || ' da falta', pg_temp.como(p, format('SELECT %I FROM public.barber_no_show_events', v_com)), 'SEM PERMISSÃO');
      PERFORM pg_temp.confere(p || ' filtra a falta por ' || v_com,
        pg_temp.como(p, format('SELECT count(*) FROM public.barber_no_show_events WHERE %I LIKE ''S%%''', v_com)), 'SEM PERMISSÃO');
    END LOOP;
  END LOOP;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_com FROM pg_attribute a
   WHERE a.attrelid = 'public.barber_no_show_events'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT');
  PERFORM pg_temp.confere('o servidor segue com a tabela inteira', has_table_privilege('service_role', 'public.barber_no_show_events', 'SELECT')::text, 'true');
  PERFORM pg_temp.confere('só os três textos saíram (coluna nova pede GRANT SELECT próprio)', v_com, 'motivo_desfeita,notes,reason');

  -- 3) ninguém além do suporte perde nada: a mesma leitura, com a regra do suporte e sem ela
  FOR t IN SELECT * FROM fechadas LOOP
    v_leitura := format('SELECT count(*) || '':'' || count(*) FILTER (WHERE to_jsonb(x)::text LIKE ''%%SEGREDO%%'') FROM public.%I x', t.tabela);
    FOREACH p IN ARRAY v_pessoas LOOP
      v_lido := v_lido || jsonb_build_object(t.tabela || ' ' || p, pg_temp.como(p, v_leitura));
    END LOOP;
    PERFORM pg_temp.confere('a dona lê ' || t.tabela, (v_lido ->> (t.tabela || ' dona') LIKE '0:%')::text, 'false');
    PERFORM pg_temp.confere('quem é de fora não lê ' || t.tabela, (v_lido ->> (t.tabela || ' estranho')) || ' ' || (v_lido ->> (t.tabela || ' dona_de_outro')), '0:0 0:0');
    EXECUTE format('DROP POLICY brizu_no_suporte ON public.%I', t.tabela);
    FOREACH p IN ARRAY v_pessoas LOOP
      PERFORM pg_temp.confere(p || ' em ' || t.tabela || ': com a regra e sem ela', v_lido ->> (t.tabela || ' ' || p), pg_temp.como(p, v_leitura));
    END LOOP;
    PERFORM pg_temp.confere('sem a regra o suporte leria ' || t.tabela || ' (a prova enxerga)', (pg_temp.como('suporte', v_leitura) LIKE '0:%')::text, 'false');
  END LOOP;
  PERFORM private.brizu_suporte_fechar_tabelas();
  FOR t IN SELECT * FROM fechadas LOOP
    PERFORM pg_temp.confere('a regra volta fechada em ' || t.tabela, pg_temp.como('suporte', format('SELECT count(*) FROM public.%I', t.tabela)), '0');
  END LOOP;
END $$;

-- 4) os bloqueios por função
DO $$
DECLARE
  p text;
  v_chama constant text := format('SELECT string_agg(to_jsonb(b)::text, '''' ORDER BY b.starts_at) FROM public.brizu_bloqueios_para_o_suporte(%L) b', pg_temp.id('loja'));
  v_um constant text := 'SELECT coalesce(b.profissional, ''todos'') || ''|'' || coalesce(b.dia_da_semana::text, ''-'') || ''|'' || coalesce(b.inicio::text, ''-'')
    || ''|'' || coalesce(b.vale_ate::text, ''-'') || ''|'' || coalesce(b.feriado::text, ''-'') || ''|'' || extract(epoch FROM b.ends_at - b.starts_at)::int
    FROM public.brizu_bloqueios_para_o_suporte(%L) b WHERE b.id = %L';
BEGIN
  PERFORM pg_temp.confere('os quatro períodos', pg_temp.como('suporte', format('SELECT count(*) FROM public.brizu_bloqueios_para_o_suporte(%L)', pg_temp.id('loja'))), '4');
  PERFORM pg_temp.confere('ATAQUE: o texto do bloqueio pela função', (pg_temp.como('suporte', v_chama) LIKE '%SEGREDO%')::text, 'false');
  PERFORM pg_temp.confere('o que repete', pg_temp.como('suporte', format(v_um, pg_temp.id('loja'), pg_temp.id('livre'))), 'Quem atende|1|12:00:00|2027-06-28|-|3600');
  PERFORM pg_temp.confere('o feriado oficial', pg_temp.como('suporte', format(v_um, pg_temp.id('loja'), pg_temp.id('feriado'))), 'todos|-|-|-|2027-12-25|86400');
  PERFORM pg_temp.confere('ATAQUE: a marca imitada não vira feriado', pg_temp.como('suporte', format(v_um, pg_temp.id('loja'), pg_temp.id('parecido'))), 'todos|-|-|-|-|86400');
  PERFORM pg_temp.confere('a marca no bloqueio de uma pessoa só não fecha o dia', pg_temp.como('suporte', format(v_um, pg_temp.id('loja'), pg_temp.id('do_prof'))), 'Quem atende|-|-|-|-|86400');
  PERFORM pg_temp.confere('ATAQUE: outro estabelecimento', pg_temp.como('suporte', format('SELECT count(*) FROM public.brizu_bloqueios_para_o_suporte(%L)', pg_temp.id('outra_loja'))), 'SEM PERMISSÃO');
  PERFORM pg_temp.confere('ATAQUE: outro estabelecimento da mesma dona', pg_temp.como('suporte', format('SELECT count(*) FROM public.brizu_bloqueios_para_o_suporte(%L)', pg_temp.id('segunda_loja'))), 'SEM PERMISSÃO');
  FOREACH p IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro'] LOOP
    PERFORM pg_temp.confere(p || ' não usa a função do suporte', pg_temp.como(p, v_chama), 'SEM PERMISSÃO');
  END LOOP;
  PERFORM pg_temp.confere('visitante e servidor não chamam',
    (has_function_privilege('anon', 'public.brizu_bloqueios_para_o_suporte(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.brizu_bloqueios_para_o_suporte(uuid)', 'EXECUTE'))::text, 'false');
  PERFORM pg_temp.confere('a função está nas portas do suporte', ('brizu_bloqueios_para_o_suporte' = ANY (private.brizu_suporte_portas('funcao')))::text, 'true');
END $$;

-- 5) os dois textos que ninguém escreve pela API: se a escrita abrir, eles precisam de decisão para o suporte
SELECT pg_temp.confere(r.papel || ' escreve ' || c.tabela || '.' || c.coluna,
         (has_column_privilege(r.papel, c.tabela, c.coluna, 'INSERT') OR has_column_privilege(r.papel, c.tabela, c.coluna, 'UPDATE'))::text, 'false')
  FROM (VALUES ('public.comandas', 'notes'), ('public.appointments', 'cancellation_reason')) AS c(tabela, coluna),
       unnest(ARRAY['anon', 'authenticated']) AS r(papel);

\if :com_realtime
-- 6) o tempo real
INSERT INTO realtime.subscription (subscription_id, entity, filters, claims)
SELECT pg_temp.id(x.i), 'public.barber_schedule_blocks'::regclass, '{}'::realtime.user_defined_filter[], pg_temp.quem(x.p)
  FROM (VALUES ('suporte_s', 'suporte'), ('dona', 'dona'), ('recepcao', 'recepcao'), ('estranho', 'estranho')) AS x(i, p);
DO $$
DECLARE
  v_wal jsonb;
  v_quem uuid[];
  a text;
BEGIN
  PERFORM set_config('brizu.sem_suporte', '', true);
  FOREACH a IN ARRAY ARRAY['I', 'U'] LOOP
    SELECT jsonb_build_object('action', a, 'schema', 'public', 'table', 'barber_schedule_blocks',
             'columns', jsonb_agg(jsonb_build_object('name', c.attname, 'type', t.typname, 'typeoid', c.atttypid::int,
                                                     'value', linha.j -> c.attname) ORDER BY c.attnum),
             'identity', jsonb_build_array(jsonb_build_object('name', 'id', 'type', 'uuid', 'typeoid', 'uuid'::regtype::oid::int, 'value', pg_temp.id('livre'))),
             'pk', jsonb_build_array(jsonb_build_object('name', 'id', 'type', 'uuid', 'typeoid', 'uuid'::regtype::oid::int)))
      INTO v_wal
      FROM pg_attribute c JOIN pg_type t ON t.oid = c.atttypid,
           (SELECT to_jsonb(b) AS j FROM public.barber_schedule_blocks b WHERE b.id = pg_temp.id('livre')) linha
     WHERE c.attrelid = 'public.barber_schedule_blocks'::regclass AND c.attnum > 0 AND NOT c.attisdropped;
    PERFORM pg_temp.confere('a mudança montada leva o texto', (v_wal::text LIKE '%SEGREDO%')::text, 'true');
    SELECT coalesce(array_agg(q.id), '{}') INTO v_quem FROM realtime.apply_rls(v_wal) e, unnest(e.subscription_ids) AS q(id);
    IF pg_temp.id('suporte_s') = ANY (v_quem) THEN RAISE EXCEPTION 'FALHOU: o tempo real entregou o bloqueio ao suporte (%)', a; END IF;
    IF NOT v_quem @> ARRAY[pg_temp.id('dona'), pg_temp.id('recepcao')] OR pg_temp.id('estranho') = ANY (v_quem) THEN
      RAISE EXCEPTION 'FALHOU: o bloqueio deveria chegar à dona e à recepção, e só a elas (%): %', a, v_quem; END IF;
  END LOOP;
  RAISE NOTICE 'OK: tempo real dos bloqueios fora do suporte';
END $$;
\endif

SELECT 'ok: os textos livres não chegam ao suporte' AS resultado;
ROLLBACK;
