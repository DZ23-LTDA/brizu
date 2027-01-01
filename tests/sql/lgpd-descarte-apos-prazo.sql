-- Descarte depois do prazo (LGPD fase 2, F4, migração 20261124002780). Roda como
-- supabase_admin (scripts/test-db-local.mjs).
--   Contrato: a lista do descarte é exatamente a das tabelas "reter" mais
--   protocol_executions; financial_ledger_entries, audit_logs e
--   payment_refunds (a mesma guarda) ficam fora; a guarda é SECURITY INVOKER;
--   a única FK de fora da lista para uma tabela dela é a de before_after_photos
--   (SET NULL, sem guarda): nenhuma tabela "manter" é apagada em cascata.
--   Prazos: nascem "proposto"; com tudo proposto a rotina não apaga nada; só
--   super_admin define e aprova (cada definição vai ao platform_audit_log).
--   Porta estreita da guarda: outro papel com o GUC forjado, authenticated,
--   service_role, postgres sem o GUC, postgres com o GUC mas sem a marca da
--   ficha em curso (outra função de dono postgres), a marca de OUTRA ficha,
--   ficha não anonimizada, ficha com prazo correndo, categoria proposta e
--   UPDATE são recusados.
--   Descarte: a ficha vencida sai inteira (12 tabelas), a de prazo correndo e a
--   de outra pessoa ficam; uma ficha que falha não trava as outras, fica
--   inteira, é registrada com o SQLSTATE e as tentativas, e a que nunca falhou
--   vem antes dela no lote seguinte; o descarte trava os prazos até o fim (uma
--   mudança de prazo pela tela espera); salvar sem aprovar e sem mudar o número
--   não revoga a aprovação; o pedido encerrado vencido sai, o recente e o aberto ficam; a
--   contagem por tabela vai ao platform_audit_log; a segunda rodada não repete.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- executa como o servidor (service_role); devolve o resultado em texto ou o SQLSTATE:mensagem
CREATE FUNCTION pg_temp.srv(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  BEGIN
    EXECUTE _sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

-- uma linha de prova em _tabela com _coluna = _ficha: preenche shop_id com a
-- loja e cada coluna NOT NULL sem default com um valor do tipo (o primeiro da
-- lista quando há CHECK com lista; numa FK, uma linha que existe na tabela
-- referenciada, criada se faltar). Roda com os gatilhos desligados
-- (session_replication_role = replica); devolve false se a linha não entrou.
CREATE FUNCTION pg_temp.semear(_tabela regclass, _coluna text, _ficha uuid, _loja uuid, _nivel int DEFAULT 0)
RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE
  r record; cols text[] := ARRAY[]::text[]; vals text[] := ARRAY[]::text[];
  v_lit text; v_chk text; v_ref regclass; v_refcol text; v_id text;
BEGIN
  FOR r IN
    SELECT a.attname, a.atttypid, a.attnotnull, t.typtype, format_type(a.atttypid, a.atttypmod) AS tipo,
           pg_get_expr(d.adbin, d.adrelid) AS padrao, a.attidentity, a.attgenerated
      FROM pg_attribute a
      JOIN pg_type t ON t.oid = a.atttypid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = _tabela AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum
  LOOP
    IF r.attidentity <> '' OR r.attgenerated <> '' THEN CONTINUE; END IF;
    IF r.attname = _coluna THEN
      cols := array_append(cols, quote_ident(r.attname)); vals := array_append(vals, quote_literal(_ficha) || '::uuid');
    ELSIF r.attname = 'shop_id' THEN
      cols := array_append(cols, quote_ident(r.attname)); vals := array_append(vals, quote_literal(_loja) || '::uuid');
    ELSIF r.attnotnull AND r.padrao IS NULL AND EXISTS (
            SELECT 1 FROM pg_constraint k WHERE k.conrelid = _tabela AND k.contype = 'f'
               AND k.conkey = ARRAY[(SELECT a2.attnum FROM pg_attribute a2 WHERE a2.attrelid = _tabela AND a2.attname = r.attname)]) THEN
      SELECT k.confrelid, fa.attname INTO v_ref, v_refcol FROM pg_constraint k
        JOIN pg_attribute fa ON fa.attrelid = k.confrelid AND fa.attnum = k.confkey[1]
       WHERE k.conrelid = _tabela AND k.contype = 'f'
         AND k.conkey = ARRAY[(SELECT a2.attnum FROM pg_attribute a2 WHERE a2.attrelid = _tabela AND a2.attname = r.attname)]
       LIMIT 1;
      v_id := NULL;
      IF v_ref = 'public.clients'::regclass THEN v_id := _ficha::text;
      ELSIF v_ref = 'public.shops'::regclass THEN v_id := _loja::text;
      ELSE
        -- a linha da própria ficha, se a tabela referenciada tiver client_id
        IF EXISTS (SELECT 1 FROM pg_attribute a3 WHERE a3.attrelid = v_ref AND a3.attname = 'client_id' AND NOT a3.attisdropped) THEN
          EXECUTE format('SELECT %I::text FROM %s WHERE client_id = $1 LIMIT 1', v_refcol, v_ref) INTO v_id USING _ficha;
        END IF;
        IF v_id IS NULL THEN
          EXECUTE format('SELECT %I::text FROM %s LIMIT 1', v_refcol, v_ref) INTO v_id;
        END IF;
        IF v_id IS NULL AND _nivel < 2 THEN
          PERFORM pg_temp.semear(v_ref, '-', _ficha, _loja, _nivel + 1);
          EXECUTE format('SELECT %I::text FROM %s LIMIT 1', v_refcol, v_ref) INTO v_id;
        END IF;
      END IF;
      cols := array_append(cols, quote_ident(r.attname));
      vals := array_append(vals, quote_nullable(v_id) || '::' || r.tipo);
    ELSIF r.attnotnull AND r.padrao IS NULL THEN
      SELECT pg_get_constraintdef(c.oid) INTO v_chk FROM pg_constraint c
       WHERE c.conrelid = _tabela AND c.contype = 'c'
         AND pg_get_constraintdef(c.oid) ~ ('\m' || r.attname || '\M') AND pg_get_constraintdef(c.oid) ~ '''[^'']*'''
       LIMIT 1;
      v_lit := substring(v_chk FROM '''([^'']*)''');
      IF v_lit IS NOT NULL AND r.tipo IN ('text', 'character varying') THEN
        vals := array_append(vals, quote_literal(v_lit));
      ELSIF r.typtype = 'e' THEN
        vals := array_append(vals, (SELECT quote_literal(e.enumlabel) || '::' || r.tipo FROM pg_enum e
                                     WHERE e.enumtypid = r.atttypid ORDER BY e.enumsortorder LIMIT 1));
      ELSIF r.tipo = 'uuid' THEN vals := array_append(vals, 'gen_random_uuid()');
      ELSIF r.tipo IN ('text', 'character varying') THEN vals := array_append(vals, quote_literal('prova-' || gen_random_uuid()));
      ELSIF r.tipo IN ('integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision')
            OR r.tipo LIKE 'numeric(%' THEN vals := array_append(vals, '1');
      ELSIF r.tipo = 'boolean' THEN vals := array_append(vals, 'false');
      ELSIF r.tipo LIKE 'timestamp%' THEN vals := array_append(vals, 'now()');
      ELSIF r.tipo = 'date' THEN vals := array_append(vals, 'current_date');
      ELSIF r.tipo LIKE 'time%' THEN vals := array_append(vals, '''10:00''');
      ELSIF r.tipo IN ('jsonb', 'json') THEN vals := array_append(vals, '''{}''');
      ELSIF r.tipo LIKE '%[]' THEN vals := array_append(vals, '''{}''');
      ELSIF r.tipo = 'interval' THEN vals := array_append(vals, '''1 hour''');
      ELSE vals := array_append(vals, 'NULL');
      END IF;
      cols := array_append(cols, quote_ident(r.attname));
    END IF;
  END LOOP;
  BEGIN
    EXECUTE format('INSERT INTO %s (%s) VALUES (%s)', _tabela, array_to_string(cols, ', '), array_to_string(vals, ', '));
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'semear %: % %', _tabela, SQLSTATE, SQLERRM;
    RETURN false;
  END;
END $f$;

-- o caso "outro papel com o GUC forjado" precisa de um papel que não é postgres
-- e ignora RLS: o test-db-local roda este arquivo como supabase_admin
DO $$ BEGIN
  PERFORM pg_temp.confere(current_user = 'supabase_admin', 'rode como supabase_admin (scripts/test-db-local.mjs), não como ' || current_user);
END $$;

-- tenta um comando como _papel (com o GUC da porta ligado se _guc); devolve
-- 'ok:<linhas>' ou 'ERRO:SQLSTATE:mensagem'
CREATE FUNCTION pg_temp.como(_papel text, _guc boolean, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_n integer;
BEGIN
  BEGIN
    IF _papel IS NOT NULL THEN EXECUTE format('SET LOCAL ROLE %I', _papel); END IF;
    IF _guc THEN PERFORM set_config('brizu.lgpd_descarte', 'on', true); END IF;
    EXECUTE _sql;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'ok:' || v_n;
  EXCEPTION WHEN OTHERS THEN
    -- a subtransação é sempre desfeita: o teste só olha o resultado
    RESET ROLE;
    IF SQLSTATE = 'P0099' THEN RETURN SQLERRM; END IF;
    RETURN 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
END $f$;

CREATE FUNCTION pg_temp.linhas(_ficha uuid) RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE v_t regclass; v_n integer; v_total integer := 0;
BEGIN
  FOR v_t IN SELECT tabela FROM private.lgpd_tabelas_do_descarte() WHERE tabela <> 'public.protocol_executions'::regclass LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE client_id = $1', v_t) INTO v_n USING _ficha;
    v_total := v_total + v_n;
  END LOOP;
  SELECT v_total + count(*) INTO v_total FROM public.protocol_executions pe
    JOIN public.procedure_records pr ON pr.id = pe.procedure_record_id WHERE pr.client_id = _ficha;
  RETURN v_total;
END $f$;

-- Contrato: a lista do descarte é exatamente a das "reter" mais
-- protocol_executions; as outras tabelas da mesma guarda ficam fora; toda
-- tabela da lista (menos procedure_records) tem a guarda
DO $$
DECLARE v_dif text;
BEGIN
  SELECT string_agg(x::text, ', ') INTO v_dif FROM (
    (SELECT tabela AS x FROM private.lgpd_tabelas_do_descarte()
     EXCEPT SELECT to_regclass(d.tabela) FROM private.lgpd_decisao_por_tabela() d WHERE d.decisao = 'reter'
     EXCEPT SELECT 'public.protocol_executions'::regclass)
    UNION ALL
    (SELECT to_regclass(d.tabela) FROM private.lgpd_decisao_por_tabela() d WHERE d.decisao = 'reter'
     EXCEPT SELECT tabela FROM private.lgpd_tabelas_do_descarte())) s;
  PERFORM pg_temp.confere(v_dif IS NULL, 'lista do descarte diferente das "reter": ' || v_dif);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_tabelas_do_descarte()
    WHERE tabela IN ('public.financial_ledger_entries'::regclass, 'public.audit_logs'::regclass, 'public.payment_refunds'::regclass)),
    'tabela financeira ou de auditoria na lista do descarte');
  SELECT string_agg(t.tabela::text, ', ') INTO v_dif FROM private.lgpd_tabelas_do_descarte() t
   WHERE t.tabela <> 'public.procedure_records'::regclass
     AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = t.tabela AND g.tgfoid = 'public.guard_immutable()'::regprocedure);
  PERFORM pg_temp.confere(v_dif IS NULL, 'tabela da lista sem a guarda: ' || v_dif);
  PERFORM pg_temp.confere((SELECT NOT prosecdef FROM pg_proc WHERE oid = 'public.guard_immutable()'::regprocedure),
    'a guarda tem de ser SECURITY INVOKER (como DEFINER, current_user é sempre o dono)');
  -- FK de fora da lista para dentro dela: só before_after_photos -> procedure_records (SET NULL)
  SELECT string_agg(c.conrelid::regclass || '->' || c.confrelid::regclass || ':' || c.confdeltype::text, ', ') INTO v_dif
    FROM pg_constraint c
   WHERE c.contype = 'f'
     AND c.confrelid IN (SELECT tabela FROM private.lgpd_tabelas_do_descarte())
     AND c.conrelid NOT IN (SELECT tabela FROM private.lgpd_tabelas_do_descarte())
     AND NOT (c.conrelid = 'public.before_after_photos'::regclass AND c.confrelid = 'public.procedure_records'::regclass
              AND c.confdeltype = 'n');
  PERFORM pg_temp.confere(v_dif IS NULL, 'FK nova de fora da lista do descarte (decida antes: cascata ou SET NULL apagaria/mudaria dado retido): ' || v_dif);
END $$;

-- ACL
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_prazos_retencao(uuid)', 'public.lgpd_definir_prazo_retencao(uuid, text, integer, boolean)',
    'public.lgpd_prazo_aprovado(text)']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure),
      f || ' sem SECURITY DEFINER ou com search_path aberto');
  END LOOP;
  FOREACH f IN ARRAY ARRAY['private.lgpd_aplicar_descarte(integer, integer)', 'private.lgpd_agendar_descarte()',
    'private.lgpd_descarte_pode_apagar(regclass, jsonb)', 'private.lgpd_tabelas_do_descarte()']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('service_role', f, 'EXECUTE'), 'a API executa ' || f);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege(r, t, 'SELECT') AND NOT has_table_privilege(r, t, 'INSERT')
    AND (SELECT pg_get_userbyid(relowner) = 'postgres' FROM pg_class WHERE oid = t::regclass), 'privilégio ou dono de ' || t)
     FROM unnest(ARRAY['private.lgpd_prazos_retencao', 'private.lgpd_fichas_descartadas', 'private.lgpd_descarte_falhas',
                       'private.lgpd_descarte_em_curso']) AS t,
          unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r;
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.lgpd_prazos_retencao', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'private.lgpd_prazos_retencao', 'UPDATE')
    AND NOT has_table_privilege('service_role', 'private.lgpd_prazos_retencao', 'UPDATE'),
    'a tabela de prazos é lida ou mudada fora das funções');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-descarte' AND active
    AND schedule = '47 4 * * *' AND command = 'SELECT private.lgpd_aplicar_descarte();'), 'rotina brizu-lgpd-descarte');
END $$;

-- Preparação: FV (anonimizada há 61 meses), FN (anonimizada há 1 mês), FA (não
-- anonimizada, outra pessoa), FQ (anonimizada há 62 meses, mas o mapeamento
-- dela é usado por um registro da FA: apagar viraria UPDATE na linha da FA, que
-- a guarda recusa; a FQ falha sozinha e as outras seguem). Uma linha em cada
-- tabela do descarte para cada ficha. Pedidos: PV encerrado há 61 meses, PN
-- encerrado há 1 mês, PA aberto antigo.
DO $$
DECLARE
  v_sa uuid := gen_random_uuid(); v_g uuid := gen_random_uuid(); v_d uuid := gen_random_uuid();
  v_l uuid; v_f uuid; v_nome text; d record; v_nao text := ''; v_pv uuid; v_pn uuid; v_pa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-lgpd-descarte-' || u || '@teste.invalid' FROM unnest(ARRAY[v_sa, v_g, v_d]) AS u;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_sa, 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_d, 'Prova Descarte', 'prova-descarte-' || replace(v_sa::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_l, v_g, 'manager');
  INSERT INTO ids VALUES ('sa', v_sa), ('g', v_g), ('l', v_l);
  FOREACH v_nome IN ARRAY ARRAY['fv', 'fn', 'fa', 'fq'] LOOP
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_l, 'Prova ' || v_nome, '1196655' || lpad((random() * 9999)::int::text, 4, '0'))
    RETURNING id INTO v_f;
    INSERT INTO ids VALUES (v_nome, v_f);
    INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
    VALUES (v_l, v_f, 'procedure', 'prova', 'v1', 'accepted', now());
    FOR d IN SELECT t.tabela FROM private.lgpd_tabelas_do_descarte() t
              WHERE t.tabela NOT IN ('public.client_consents'::regclass, 'public.protocol_executions'::regclass) ORDER BY t.ordem DESC LOOP
      IF NOT pg_temp.semear(d.tabela, 'client_id', v_f, v_l) THEN v_nao := v_nao || d.tabela || ' '; END IF;
    END LOOP;
    -- a execução do protocolo do procedimento desta ficha (semear liga a FK
    -- obrigatória procedure_record_id à linha da própria ficha)
    IF NOT pg_temp.semear('public.protocol_executions'::regclass, '-', v_f, v_l) THEN v_nao := v_nao || 'protocol_executions '; END IF;
  END LOOP;
  UPDATE public.clients SET anonimizada_em = now() - interval '61 months', name = 'Cliente removido', phone = '' WHERE id = pg_temp.id('fv');
  -- a FQ é a mais antiga: sem a ordem por tentativas, ela ocuparia o lote de 1
  UPDATE public.clients SET anonimizada_em = now() - interval '62 months', name = 'Cliente removido', phone = '' WHERE id = pg_temp.id('fq');
  UPDATE public.clients SET anonimizada_em = now() - interval '1 month', name = 'Cliente removido', phone = '' WHERE id = pg_temp.id('fn');
  -- o registro da FA aponta para o mapeamento da FQ
  UPDATE public.brow_service_records SET brow_mapping_id = (SELECT id FROM public.brow_mappings WHERE client_id = pg_temp.id('fq') LIMIT 1)
   WHERE client_id = pg_temp.id('fa');
  INSERT INTO public.lgpd_pedidos_titular (tipo, user_id, shop_id, loja_nome, client_id, status, criado_em, prazo_em, respondido_em, origem)
  VALUES ('exclusao_na_loja', NULL, v_l, 'Prova Descarte', pg_temp.id('fv'), 'cancelado', now() - interval '62 months', now() - interval '62 months' + interval '15 days', now() - interval '61 months', 'titular')
  RETURNING id INTO v_pv;
  INSERT INTO public.lgpd_pedidos_titular (tipo, user_id, shop_id, loja_nome, client_id, status, criado_em, prazo_em, respondido_em, origem)
  VALUES ('exclusao_na_loja', NULL, v_l, 'Prova Descarte', pg_temp.id('fn'), 'anonimizado', now() - interval '2 months', now() - interval '2 months' + interval '15 days', now() - interval '1 month', 'titular')
  RETURNING id INTO v_pn;
  -- aberto com respondido_em antigo (a regra não proíbe): aberto nunca sai
  INSERT INTO public.lgpd_pedidos_titular (tipo, user_id, shop_id, loja_nome, client_id, status, criado_em, prazo_em, respondido_em, origem)
  VALUES ('exclusao_na_loja', NULL, v_l, 'Prova Descarte', pg_temp.id('fa'), 'aberto', now() - interval '70 months', now() - interval '70 months' + interval '15 days', now() - interval '69 months', 'conta_excluida')
  RETURNING id INTO v_pa;
  INSERT INTO ids VALUES ('pv', v_pv), ('pn', v_pn), ('pa', v_pa);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(v_nao = '', 'preparação sem linha de prova em: ' || v_nao);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id(n)) = 12, 'preparação: 12 linhas na ficha ' || n)
     FROM unnest(ARRAY['fv', 'fn', 'fa', 'fq']) AS n;
END $$;

-- Tudo "proposto": a rotina não apaga nada, e a porta não abre nem para postgres
DO $$
DECLARE v jsonb; r text;
BEGIN
  PERFORM pg_temp.confere((SELECT count(*) FROM private.lgpd_prazos_retencao WHERE situacao = 'proposto') = 2,
    'os dois prazos nascem como proposta');
  PERFORM pg_temp.confere(pg_temp.srv('SELECT public.lgpd_prazo_aprovado(''registros_tecnicos'')::text') IS NULL,
    'prazo só proposto não aparece como aprovado');
  -- o descarte trava os prazos até o fim da transação (FOR SHARE), para que
  -- uma mudança de prazo pela tela espere ele acabar: até aqui esta sessão só
  -- leu a tabela de prazos (AccessShareLock); a trava de linha aparece como
  -- RowShareLock da tabela
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid()
    AND relation = 'private.lgpd_prazos_retencao'::regclass AND mode = 'RowShareLock'),
    'preparação da prova da trava: a tabela de prazos já estava travada');
  v := private.lgpd_aplicar_descarte();
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid()
    AND relation = 'private.lgpd_prazos_retencao'::regclass AND mode = 'RowShareLock' AND granted),
    'o descarte não trava os prazos (a dona poderia aumentar o prazo no meio dele)');
  PERFORM pg_temp.confere((v ->> 'fichas')::int = 0 AND (v ->> 'pedidos')::int = 0
    AND v -> 'categorias_nao_aprovadas' = '["registros_tecnicos", "pedidos_lgpd_encerrados"]'::jsonb,
    'com tudo proposto a rotina apagou algo: ' || v::text);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fv')) = 12, 'ficha vencida perdeu linha sem prazo aprovado');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pv')), 'pedido apagado sem prazo aprovado');
  -- mesmo com a marca da ficha em curso (cada condição da porta vale sozinha)
  INSERT INTO private.lgpd_descarte_em_curso (transacao, client_id) VALUES (txid_current(), pg_temp.id('fv'));
  r := pg_temp.como('postgres', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  DELETE FROM private.lgpd_descarte_em_curso WHERE transacao = txid_current();
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'categoria proposta deixou postgres apagar: ' || r);
END $$;

-- a dona define e aprova; quem não é super_admin não muda; entrada inválida recusada
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 60, true)::text', pg_temp.id('g')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:42501:%', 'gerente de loja aprovou prazo: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_prazos_retencao(%L)::text', pg_temp.id('g')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:42501:%', 'gerente de loja leu os prazos: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 0, true)::text', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:22023:prazo_invalido%', 'prazo zero aceito: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 241, true)::text', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:22023:prazo_invalido%', 'prazo de 241 meses aceito: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''outra'', 60, true)::text', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:22023:categoria_desconhecida%', 'categoria desconhecida aceita: ' || r);
  -- mudar o número sem aprovar deixa "proposto"
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 72, false)->>''situacao''', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r = 'proposto', 'salvar sem aprovar: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 60, true)->>''situacao''', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r = 'aprovado', 'aprovar registros técnicos: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''pedidos_lgpd_encerrados'', 60, true)->>''situacao''', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r = 'aprovado', 'aprovar pedidos encerrados: ' || r);
  PERFORM pg_temp.confere(pg_temp.srv('SELECT public.lgpd_prazo_aprovado(''registros_tecnicos'')::text') = '60', 'prazo aprovado lido');
  -- salvar sem aprovar e sem mudar o número não revoga a aprovação nem registra nada
  r := pg_temp.srv(format('SELECT public.lgpd_definir_prazo_retencao(%L, ''registros_tecnicos'', 60, false)->>''situacao''', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r = 'aprovado', 'salvar o mesmo número sem aprovar revogou a aprovação: ' || r);
  r := pg_temp.srv(format('SELECT public.lgpd_prazos_retencao(%L)::text', pg_temp.id('sa')));
  PERFORM pg_temp.confere(r::jsonb @> format('[{"categoria": "registros_tecnicos", "meses": 60, "situacao": "aprovado", "aprovado_por_email": "prova-lgpd-descarte-%s@teste.invalid"}]', pg_temp.id('sa'))::jsonb,
    'lista dos prazos: ' || r);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log WHERE action = 'lgpd_prazo_retencao' AND actor_id = pg_temp.id('sa')) = 3,
    'cada definição de prazo fica no platform_audit_log');
END $$;

-- a porta estreita: só postgres, com o GUC, com a marca da ficha em curso, na
-- linha da ficha anonimizada e vencida. Cada condição vale sozinha: os casos
-- depois das duas primeiras têm a marca da própria ficha.
DO $$
DECLARE r text;
BEGIN
  -- outra função de dono postgres que ligue o GUC: sem a marca da ficha em curso, recusa
  r := pg_temp.como('postgres', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'postgres com o GUC e sem a marca apagou ficha vencida: ' || r);
  -- a marca de OUTRA ficha nesta transação não abre a porta para a FV
  INSERT INTO private.lgpd_descarte_em_curso (transacao, client_id) VALUES (txid_current(), pg_temp.id('fq'));
  r := pg_temp.como('postgres', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  DELETE FROM private.lgpd_descarte_em_curso WHERE transacao = txid_current();
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'a marca de outra ficha abriu a porta: ' || r);

  INSERT INTO private.lgpd_descarte_em_curso (transacao, client_id)
  SELECT txid_current(), pg_temp.id(n) FROM unnest(ARRAY['fv', 'fa', 'fn']) AS n;
  r := pg_temp.como(NULL, true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'outro papel (supabase_admin) com o GUC forjado apagou: ' || r);
  r := pg_temp.como('authenticated', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%' OR r = 'ok:0', 'authenticated com o GUC forjado apagou: ' || r);
  r := pg_temp.como('service_role', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%' OR r = 'ok:0', 'service_role com o GUC forjado apagou: ' || r);
  r := pg_temp.como('postgres', false, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'postgres sem o GUC apagou: ' || r);
  r := pg_temp.como('postgres', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fa')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'ficha não anonimizada apagada: ' || r);
  r := pg_temp.como('postgres', true, format('DELETE FROM public.chemical_history WHERE client_id = %L', pg_temp.id('fn')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'ficha com prazo ainda correndo apagada: ' || r);
  r := pg_temp.como('postgres', true, format('UPDATE public.chemical_history SET client_id = client_id WHERE client_id = %L', pg_temp.id('fv')));
  PERFORM pg_temp.confere(r LIKE 'ERRO:%immutable record%', 'UPDATE passou pela porta: ' || r);
  -- a porta não vale para as outras tabelas da mesma guarda
  PERFORM set_config('brizu.lgpd_descarte', 'on', true);
  PERFORM pg_temp.confere(NOT private.lgpd_descarte_pode_apagar(t, jsonb_build_object('client_id', pg_temp.id('fv'))),
    'a porta abre para ' || t)
     FROM unnest(ARRAY['public.financial_ledger_entries'::regclass, 'public.audit_logs'::regclass, 'public.payment_refunds'::regclass]) AS t;
  PERFORM set_config('brizu.lgpd_descarte', '', true);
  DELETE FROM private.lgpd_descarte_em_curso WHERE transacao = txid_current();
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fv')) = 12 AND pg_temp.linhas(pg_temp.id('fa')) = 12
    AND pg_temp.linhas(pg_temp.id('fn')) = 12, 'linha saiu numa tentativa recusada');
END $$;

-- o descarte. Lote de 1: a FQ (a mais antiga) falha e fica registrada; o
-- pedido vencido sai; no lote seguinte a FV (nunca falhou) vem antes da FQ e
-- sai inteira; a FN (prazo correndo) e a FA (outra pessoa) ficam inteiras
DO $$
DECLARE v0 jsonb; v jsonb; v2 jsonb; v_log integer;
BEGIN
  v0 := private.lgpd_aplicar_descarte(1);
  PERFORM pg_temp.confere((v0 ->> 'fichas')::int = 0 AND (v0 ->> 'falhas')::int = 1
    AND (v0 -> 'falhas_por_sqlstate') <> '{}'::jsonb AND (v0 ->> 'pedidos')::int = 1, 'primeiro lote (a FQ falha): ' || v0::text);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fq')) = 12, 'ficha que falhou ficou pela metade');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.lgpd_descarte_falhas WHERE client_id = pg_temp.id('fq')
    AND tentativas = 1 AND ultimo_sqlstate = (SELECT k FROM jsonb_object_keys(v0 -> 'falhas_por_sqlstate') AS k LIMIT 1)),
    'a falha da FQ não ficou registrada com o SQLSTATE');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_descarte_em_curso), 'a marca da ficha em curso sobrou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pv')), 'pedido encerrado vencido ficou');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pn'))
    AND EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pa')), 'pedido recente ou aberto apagado');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log WHERE action = 'lgpd_descarte_apos_prazo' AND metadata = v0) = 1,
    'a falha não ficou no platform_audit_log');

  v := private.lgpd_aplicar_descarte(1);
  PERFORM pg_temp.confere((v ->> 'fichas')::int = 1 AND (v ->> 'falhas')::int = 0, 'a ficha que nunca falhou não veio antes: ' || v::text);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fv')) = 0, 'ficha vencida ficou com linha: ' || v::text);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fn')) = 12, 'ficha com prazo correndo perdeu linha');
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fa')) = 12, 'ficha de outra pessoa perdeu linha');
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_object_keys(v -> 'tabelas')) = 12, 'contagem por tabela incompleta: ' || v::text);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.lgpd_fichas_descartadas WHERE client_id = pg_temp.id('fv'))
    AND NOT EXISTS (SELECT 1 FROM private.lgpd_fichas_descartadas WHERE client_id IN (pg_temp.id('fq'), pg_temp.id('fn'), pg_temp.id('fa'))),
    'marca das fichas descartadas');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.clients WHERE id = pg_temp.id('fv')), 'a casca da ficha não é apagada');
  SELECT count(*) INTO v_log FROM public.platform_audit_log WHERE action = 'lgpd_descarte_apos_prazo' AND metadata = v;
  PERFORM pg_temp.confere(v_log = 1, 'o descarte não ficou no platform_audit_log');
  PERFORM pg_temp.confere(current_setting('brizu.lgpd_descarte', true) IS DISTINCT FROM 'on', 'o GUC ficou ligado depois do descarte');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_descarte_em_curso), 'a marca da ficha em curso sobrou');
  -- de novo: a FV não é escolhida outra vez; a FQ falha de novo e soma tentativa
  v2 := private.lgpd_aplicar_descarte();
  PERFORM pg_temp.confere((v2 ->> 'pedidos')::int = 0 AND NOT (v2 -> 'tabelas') ? 'public.chemical_history', 'segunda rodada apagou de novo: ' || v2::text);
  PERFORM pg_temp.confere(pg_temp.linhas(pg_temp.id('fq')) = 12, 'ficha que falha perdeu linha na segunda rodada');
  PERFORM pg_temp.confere((SELECT tentativas FROM private.lgpd_descarte_falhas WHERE client_id = pg_temp.id('fq')) = 2,
    'tentativas da FQ não somaram');
END $$;

ROLLBACK;
