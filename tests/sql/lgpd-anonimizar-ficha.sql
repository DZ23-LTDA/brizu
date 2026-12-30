-- Anonimização da ficha pela loja e pedidos ao excluir a conta (LGPD fase 2,
-- F3, migração 20261124002620). Roda como supabase_admin
-- (scripts/test-db-local.mjs); as funções são chamadas com o papel
-- service_role, o único que as executa.
--   Contrato: toda FK para public.clients tem decisão em
--   private.lgpd_decisao_por_tabela() (e a lista não tem tabela que não existe).
--   T (titular): ficha F1 na loja 1, com uma linha em CADA tabela que aponta
--   para a ficha, conversa de WhatsApp pela ficha e outra só pelo telefone,
--   foto de antes e depois; ficha F2 na loja 2.
--   P (outra pessoa): ficha FP na loja 1, com as mesmas linhas, que não podem
--   mudar.
--   G1 (gerente da loja 1), R1 (recepção da loja 1), G2 (gerente da loja 2).
--   Anonimizar: só quem gerencia a loja DO PEDIDO e só pedido aberto; depois
--   dele, nada da F1 sobra nas tabelas "apagar", as "manter" ficam sem texto
--   livre, as "reter" (registros clínicos, técnicos e de consentimento,
--   imutáveis) ficam como estão, as "desligar" perdem o vínculo; a ficha vira "Cliente removido";
--   os arquivos entram na fila; a API não muda ficha anonimizada; repetir em
--   ficha já anonimizada só registra o atendimento.
--   Excluir a conta: pedido aberto do titular encerrado (conta_excluida) e um
--   de origem conta_excluida aberto em cada loja com ficha não anonimizada;
--   pedido de titular aberto sem user_id é barrado no banco.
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
    ELSIF _tabela = 'public.atendidos_da_ficha'::regclass AND r.attname = 'apelido' THEN
      -- só letras (20261124003165: o texto genérico "prova-<uuid>" tem dígitos)
      cols := array_append(cols, quote_ident(r.attname)); vals := array_append(vals, quote_literal('Pessoa Prova'));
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
      -- vazio não é valor: vem do CHECK (btrim(coluna) <> '')
      v_lit := nullif(substring(v_chk FROM '''([^'']*)'''), '');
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

-- Contrato: toda FK para clients tem decisão, e a lista não aponta para o vazio
DO $$
DECLARE v_falta text; v_sobra text;
BEGIN
  SELECT string_agg(x, ', ') INTO v_falta FROM (
    SELECT c.conrelid::regclass::text || '.' || a.attname AS x
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.contype = 'f' AND c.confrelid = 'public.clients'::regclass
    EXCEPT
    SELECT regexp_replace(d.tabela, '^public\.', '') || '.' || d.coluna FROM private.lgpd_decisao_por_tabela() d
    EXCEPT
    SELECT d.tabela || '.' || d.coluna FROM private.lgpd_decisao_por_tabela() d) s;
  PERFORM pg_temp.confere(v_falta IS NULL, 'tabela com FK para clients sem decisão na anonimização: ' || v_falta);
  SELECT string_agg(d.tabela || '.' || d.coluna, ', ') INTO v_sobra FROM private.lgpd_decisao_por_tabela() d
   WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(d.tabela) AND a.attname = d.coluna);
  PERFORM pg_temp.confere(v_sobra IS NULL, 'decisão para coluna que não existe: ' || v_sobra);
  PERFORM pg_temp.confere((SELECT count(*) FROM private.lgpd_decisao_por_tabela() WHERE decisao NOT IN ('apagar', 'manter', 'reter', 'desligar', 'ficha')) = 0,
    'decisão desconhecida na lista');
END $$;

-- ACL
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.lgpd_anonimizar_ficha(uuid, uuid)', 'public.lgpd_arquivos_a_apagar(integer)',
    'public.lgpd_arquivos_apagados(bigint[])']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = f::regprocedure),
      f || ' sem SECURITY DEFINER ou com search_path aberto');
  END LOOP;
  FOREACH f IN ARRAY ARRAY['private.lgpd_ficha_anonimizada_so_servidor()', 'private.lgpd_pedidos_ao_excluir_conta()',
    'private.lgpd_decisao_por_tabela()']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE'), 'a API executa ' || f);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'private.lgpd_arquivos_a_apagar', 'SELECT')
    AND NOT has_table_privilege('service_role', 'private.lgpd_arquivos_a_apagar', 'SELECT'),
    'a fila de arquivos é lida fora das funções');
END $$;

-- Preparação
DO $$
DECLARE
  v_t uuid := gen_random_uuid(); v_p uuid := gen_random_uuid(); v_g1 uuid := gen_random_uuid();
  v_d1 uuid := gen_random_uuid(); v_r1 uuid := gen_random_uuid(); v_g2 uuid := gen_random_uuid();
  v_l1 uuid; v_l2 uuid; v_f1 uuid; v_f2 uuid; v_fp uuid; v_fx uuid; v_imp uuid; d record; v_nao text := '';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-lgpd-anon-' || u || '@teste.invalid' FROM unnest(ARRAY[v_t, v_p, v_g1, v_d1, v_r1, v_g2]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_d1, 'Prova Anon Loja Um', 'prova-anon-um-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l1;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova Anon Loja Dois', 'prova-anon-dois-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_l1, v_g1, 'manager'), (v_l1, v_r1, 'reception'), (v_l2, v_g2, 'manager');
  INSERT INTO public.clients (shop_id, name, phone, email, birthday, notes, auth_user_id)
  VALUES (v_l1, 'Titular Anon', '11966660001', 'titular-anon@teste.invalid', '1990-01-02', 'SEGREDO-NOTA', v_t)
  RETURNING id INTO v_f1;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_l2, 'Titular Anon Dois', '11966660002', v_t)
  RETURNING id INTO v_f2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, notes)
  VALUES (v_l1, 'PESSOA-ALHEIA', '11966669999', v_p, 'NOTA-ALHEIA') RETURNING id INTO v_fp;
  -- as tabelas cuja linha genérica não passa nas regras delas
  -- um pagamento por ficha: a fila do comprovante por e-mail é única por pagamento
  INSERT INTO public.customer_payments (shop_id, client_id, customer_name, service_name, amount_cents, method, status, provider)
  SELECT v_l1, f, 'prova', 'prova', 100, 'PIX', 'PENDING', 'STRIPE' FROM unnest(ARRAY[v_f1, v_fp]) AS f;
  INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
  SELECT v_l1, f, 'procedure', 'prova', 'v1', 'accepted', now() FROM unnest(ARRAY[v_f1, v_fp]) AS f;
  INSERT INTO public.referrals (shop_id, referrer_client_id, referred_client_id, code)
  VALUES (v_l1, v_f1, v_fp, 'prova-' || gen_random_uuid()), (v_l1, v_fp, v_f1, 'prova-' || gen_random_uuid()),
         -- a outra pessoa indicada por alguém que não é a ficha anonimizada
         (v_l1, v_fp, v_fp, 'prova-' || gen_random_uuid());
  INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
  VALUES (v_l1, 'duplicada', ARRAY[v_f1, v_fp], v_f1), (v_l1, 'duplicada', ARRAY[v_fp], v_fp);
  -- brizu_fichas_importadas (fora do laço genérico: o pai exige declaracao no formato data):
  -- a ficha da F1 some ao anonimizar; a da FP (outra pessoa) fica
  INSERT INTO private.brizu_importacoes_de_clientes (shop_id, chave, declaracao, linhas)
  VALUES (v_l1, gen_random_uuid(), '2026-01-01', 2) RETURNING id INTO v_imp;
  INSERT INTO private.brizu_fichas_importadas (client_id, importacao_id, versao_ao_nascer)
  VALUES (v_f1, v_imp, now()), (v_fp, v_imp, now());
  -- uma linha em cada tabela da lista, para a F1 e para a FP
  FOR d IN SELECT * FROM private.lgpd_decisao_por_tabela()
            WHERE decisao IN ('apagar', 'manter', 'reter', 'desligar')
              AND tabela NOT IN ('public.client_consents', 'public.referrals', 'public.clientes_telefone_conciliacao',
                                 -- a semente genérica não monta a cadeia da importação (o pai exige declaracao no formato data);
                                 -- a ficha importada é apagada pela própria lgpd_anonimizar_ficha (20261124003597)
                                 'private.brizu_fichas_importadas') LOOP
    IF NOT pg_temp.semear(d.tabela::regclass, d.coluna, v_f1, v_l1) THEN v_nao := v_nao || d.tabela || ' '; END IF;
    PERFORM pg_temp.semear(d.tabela::regclass, d.coluna, v_fp, v_l1);
  END LOOP;
  -- colunas que apontam para a ficha sem FK (Sofia e sinais)
  PERFORM pg_temp.semear(t::regclass, 'customer_id', f, v_l1)
     FROM unnest(ARRAY['public.sales_hint_events', 'public.sofia_action_recommendations', 'public.sofia_customer_profiles',
                       'public.sofia_opportunities', 'public.sofia_relationship_health',
                       'public.sofia_relationship_hint_events', 'public.sofia_return_predictions']) AS t,
          unnest(ARRAY[v_f1, v_fp]) AS f;
  -- textos livres que têm de sumir nos registros mantidos
  UPDATE public.appointments SET notes = 'SEGREDO-AGENDA', cancellation_reason = 'SEGREDO-MOTIVO' WHERE client_id IN (v_f1, v_fp);
  UPDATE public.comandas SET notes = 'SEGREDO-COMANDA' WHERE client_id IN (v_f1, v_fp);
  UPDATE public.nps_responses SET comment = 'SEGREDO-NPS' WHERE client_id IN (v_f1, v_fp);
  UPDATE public.marketplace_leads SET session_id = 'SEGREDO-SESSAO', metadata = '{"nome": "SEGREDO-LEAD"}', utm = '{"c": "SEGREDO-UTM"}' WHERE client_id IN (v_f1, v_fp);
  -- a foto de antes e depois com arquivo, e a conversa só pelo telefone (sem a ficha)
  UPDATE public.before_after_photos SET storage_path = v_l1 || '/' || v_f1 || '/antes.jpg' WHERE client_id = v_f1;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_l1, '5511966660001', 'SEGREDO-CONTATO');
  -- outra ficha com o MESMO telefone (conciliação de telefone repetido) e a
  -- conversa dela: é de outra pessoa e tem de ficar
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (v_l1, 'MESMO-TELEFONE', '11966660001', true) RETURNING id INTO v_fx;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
  VALUES (v_l1, '11966660001', 'CONVERSA-DA-OUTRA-FICHA', v_fx);
  -- avaliação e aviso dela (do titular, de outra pessoa e do titular na outra loja), "agendado por" e motivos de falta
  WITH r AS (
    INSERT INTO public.shop_reviews (shop_id, user_id, author_name, rating, comment)
    VALUES (v_l1, v_t, 'SEGREDO-AUTOR', 5, 'fica'), (v_l1, v_p, 'AUTOR-ALHEIO', 4, 'fica'), (v_l2, v_t, 'AUTOR-LOJA-DOIS', 3, 'fica')
    RETURNING id, shop_id, author_name)
  INSERT INTO public.review_notifications (review_id, shop_id, channel, status, recipient, payload)
  SELECT id, shop_id, 'email', 'sent', author_name || '@teste.invalid', jsonb_build_object('nome', author_name) FROM r;
  -- quem é atendido no horário (003165): dado pessoal, às vezes de criança
  UPDATE public.appointments SET atendido_nome = CASE WHEN client_id = v_f1 THEN 'Bia' ELSE 'Leo' END WHERE client_id IN (v_f1, v_fp);
  UPDATE public.appointments SET agendado_por = CASE WHEN client_id = v_f1 THEN v_t ELSE v_g1 END WHERE client_id IN (v_f1, v_fp);
  UPDATE public.barber_no_show_events SET reason = 'SEGREDO-FALTA', stripe_error = 'SEGREDO-STRIPE',
         charge_status = 'waived', desfeita_em = now(), motivo_desfeita = 'SEGREDO-DESFEITA'
   WHERE client_id IN (v_f1, v_fp);
  INSERT INTO ids VALUES ('t', v_t), ('p', v_p), ('g1', v_g1), ('d1', v_d1), ('r1', v_r1), ('g2', v_g2),
    ('l1', v_l1), ('l2', v_l2), ('f1', v_f1), ('f2', v_f2), ('fp', v_fp);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(v_nao = '', 'preparação sem linha de prova em: ' || v_nao);
END $$;

-- o titular pede nas duas lojas
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)->>''situacao''', pg_temp.id('t'), pg_temp.id('f1'))) = 'criado', 'pedido na loja 1');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_pedir_exclusao_na_loja(%L, %L, NULL)->>''situacao''', pg_temp.id('t'), pg_temp.id('f2'))) = 'criado', 'pedido na loja 2');
  INSERT INTO ids SELECT 'pedido1', id FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('f1') AND status = 'aberto';
  INSERT INTO ids SELECT 'pedido2', id FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('f2') AND status = 'aberto';
END $$;

-- quem não gerencia a loja do pedido não anonimiza
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['r1', 'g2', 't', 'p'] LOOP
    PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id(r), pg_temp.id('pedido1')))
      LIKE 'ERRO:42501:sem_permissao_na_loja%', r || ' anonimizou a ficha da loja 1');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', gen_random_uuid(), pg_temp.id('pedido1')))
    LIKE 'ERRO:42501:sem_permissao_na_loja%', 'conta inexistente anonimizou');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('g1'), gen_random_uuid()))
    LIKE 'ERRO:42501:sem_permissao_na_loja%', 'pedido inexistente não foi recusado');
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('g1'), pg_temp.id('pedido2')))
    LIKE 'ERRO:42501:sem_permissao_na_loja%', 'gerente da loja 1 anonimizou na loja 2');
  PERFORM pg_temp.confere((SELECT anonimizada_em IS NULL AND name = 'Titular Anon' FROM public.clients WHERE id = pg_temp.id('f1')),
    'a ficha mudou numa tentativa recusada');
END $$;

-- a dona (owner_id) anonimiza
DO $$
DECLARE r jsonb; d record; v_n bigint; c record;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('d1'), pg_temp.id('pedido1')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'anonimizado', 'anonimizar: ' || r::text);
  PERFORM pg_temp.confere((r->>'arquivos')::int = 3, 'arquivos na fila: ' || r::text);
  -- a ficha
  SELECT * INTO c FROM public.clients WHERE id = pg_temp.id('f1');
  PERFORM pg_temp.confere(c.name = 'Cliente removido' AND c.phone = '' AND c.email IS NULL AND c.birthday IS NULL
    AND c.notes IS NULL AND c.auth_user_id IS NULL AND c.user_id IS NULL AND c.anonimizada_em IS NOT NULL
    AND c.archived_at IS NOT NULL, 'ficha não anonimizada por inteiro');
  -- o pedido
  PERFORM pg_temp.confere((SELECT status = 'anonimizado' AND respondido_por = pg_temp.id('d1')
                             FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pedido1')),
    'pedido não ficou anonimizado (o gatilho de troca de dono o encerrou?)');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'lgpd.pedido.encerrado'
                                       AND metadata->>'pedido_id' = pg_temp.id('pedido1')::text),
    'anonimizar registrou "mudou de dono"');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'lgpd.pedido.anonimizado'
                                   AND metadata->>'pedido_id' = pg_temp.id('pedido1')::text
                                   AND NOT (metadata::text ILIKE '%Titular Anon%')), 'anonimização sem registro (ou com conteúdo)');
  -- o lead do marketplace fica só como contagem, sem nada que ligue à pessoa
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.marketplace_leads WHERE client_id IS DISTINCT FROM pg_temp.id('fp')
    AND (session_id = 'SEGREDO-SESSAO' OR metadata::text LIKE '%SEGREDO%' OR utm::text LIKE '%SEGREDO%')), 'lead do marketplace manteve dado da pessoa');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.marketplace_leads WHERE client_id = pg_temp.id('fp') AND session_id = 'SEGREDO-SESSAO'),
    'o lead da outra pessoa mudou');
  -- cada tabela da lista
  FOR d IN SELECT * FROM private.lgpd_decisao_por_tabela() WHERE decisao IN ('apagar', 'manter', 'reter', 'desligar') LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', d.tabela, d.coluna) INTO v_n USING pg_temp.id('f1');
    IF d.decisao IN ('manter', 'reter') THEN
      PERFORM pg_temp.confere(v_n >= 1, d.tabela || ': registro mantido sumiu');
    ELSE
      PERFORM pg_temp.confere(v_n = 0, d.tabela || ' (' || d.decisao || '): a ficha anonimizada continua lá');
    END IF;
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', d.tabela, d.coluna) INTO v_n USING pg_temp.id('fp');
    PERFORM pg_temp.confere(v_n >= 1, d.tabela || ': a linha de OUTRA pessoa sumiu');
  END LOOP;
  FOR d IN SELECT unnest(ARRAY['public.sales_hint_events', 'public.sofia_action_recommendations', 'public.sofia_customer_profiles',
                               'public.sofia_opportunities', 'public.sofia_relationship_health',
                               'public.sofia_relationship_hint_events', 'public.sofia_return_predictions']) AS t LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE customer_id = $1', d.t) INTO v_n USING pg_temp.id('f1');
    PERFORM pg_temp.confere(v_n = 0, d.t || ': o dado da Sofia sobre a pessoa ficou');
    EXECUTE format('SELECT count(*) FROM %s WHERE customer_id = $1', d.t) INTO v_n USING pg_temp.id('fp');
    PERFORM pg_temp.confere(v_n >= 1, d.t || ': o dado de OUTRA pessoa sumiu');
  END LOOP;
  -- WhatsApp: a conversa só pelo telefone também saiu; a da outra pessoa ficou
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.whatsapp_conversations WHERE contact_name = 'SEGREDO-CONTATO'),
    'a conversa pelo telefone da ficha ficou');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.whatsapp_conversations WHERE contact_name = 'CONVERSA-DA-OUTRA-FICHA'),
    'a conversa de OUTRA ficha com o mesmo telefone sumiu');
  -- textos livres
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('f1')
                                       AND (notes IS NOT NULL OR cancellation_reason IS NOT NULL)), 'texto livre do agendamento ficou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.comandas WHERE client_id = pg_temp.id('f1') AND notes IS NOT NULL),
    'texto livre da comanda ficou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.nps_responses WHERE client_id = pg_temp.id('f1') AND comment IS NOT NULL),
    'comentário do NPS ficou');
  PERFORM pg_temp.confere((SELECT bool_and(notes = 'SEGREDO-AGENDA') FROM public.appointments WHERE client_id = pg_temp.id('fp')),
    'o texto de OUTRA pessoa sumiu');
  PERFORM pg_temp.confere((SELECT name = 'PESSOA-ALHEIA' AND notes = 'NOTA-ALHEIA' AND anonimizada_em IS NULL
                             FROM public.clients WHERE id = pg_temp.id('fp')), 'a ficha de OUTRA pessoa mudou');
  -- a fila de arquivos
  PERFORM pg_temp.confere((SELECT count(*) FROM private.lgpd_arquivos_a_apagar
                            WHERE pedido_id = pg_temp.id('pedido1')
                              AND ((bucket = 'before-after' AND caminho = pg_temp.id('l1') || '/' || pg_temp.id('f1') || '/antes.jpg' AND NOT prefixo)
                                   OR (bucket = 'whatsapp-media' AND prefixo AND caminho LIKE pg_temp.id('l1') || '/%/'))) = 3,
    'fila de arquivos sem a foto ou sem as pastas das conversas');
END $$;

-- avaliações, avisos delas, "agendado por" e motivos de falta: saem os do titular nesta loja, e só eles
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT string_agg(author_name, ',' ORDER BY author_name) FROM public.shop_reviews
                            WHERE shop_id IN (pg_temp.id('l1'), pg_temp.id('l2'))) = 'AUTOR-ALHEIO,AUTOR-LOJA-DOIS,Cliente',
    'o nome na avaliação do titular não virou "Cliente" (ou mudou o de outra)');
  PERFORM pg_temp.confere((SELECT bool_and(comment = 'fica') FROM public.shop_reviews WHERE shop_id = pg_temp.id('l1')),
    'a avaliação perdeu o texto');
  PERFORM pg_temp.confere((SELECT count(*) = 2 FROM public.review_notifications
                            WHERE shop_id IN (pg_temp.id('l1'), pg_temp.id('l2')) AND recipient IS NOT NULL AND payload IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.review_notifications WHERE coalesce(recipient, '') || coalesce(payload::text, '') LIKE '%SEGREDO%'),
    'o e-mail no aviso da avaliação não saiu (ou saiu o de outra)');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('f1') AND agendado_por IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('fp') AND agendado_por = pg_temp.id('g1')),
    'agendado_por do titular não saiu (ou saiu o da equipe)');
  PERFORM pg_temp.confere((SELECT bool_and(reason IS NULL AND stripe_error IS NULL AND motivo_desfeita = '[removido]')
                             FROM public.barber_no_show_events WHERE client_id = pg_temp.id('f1'))
    AND (SELECT bool_and(reason = 'SEGREDO-FALTA') FROM public.barber_no_show_events WHERE client_id = pg_temp.id('fp')),
    'os motivos da falta do titular não saíram (ou saíram os de outra)');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('f1') AND atendido_nome IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('fp') AND atendido_nome = 'Leo'),
    'o nome de quem é atendido não saiu (ou saiu o de outra ficha)');
END $$;

-- a API não muda a ficha anonimizada (nem a equipe da loja)
DO $$
DECLARE v_erro text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('g1'), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE public.clients SET name = 'Reidentificada', phone = '11966660001' WHERE id = pg_temp.id('f1');
    v_erro := 'sem erro';
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(v_erro = 'ficha_anonimizada', 'a equipe mudou a ficha anonimizada: ' || v_erro);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

-- nem o servidor devolve identificação à ficha anonimizada (contadores podem mudar);
-- a fila não aceita caminho absoluto
DO $$
DECLARE v_erro text;
BEGIN
  BEGIN
    UPDATE public.clients SET name = 'Reidentificada pelo servidor' WHERE id = pg_temp.id('f1');
    v_erro := 'sem erro';
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  PERFORM pg_temp.confere(v_erro = 'ficha_anonimizada', 'o servidor reidentificou a ficha anonimizada: ' || v_erro);
  BEGIN
    UPDATE public.clients SET anonimizada_em = NULL WHERE id = pg_temp.id('f1');
    v_erro := 'sem erro';
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  PERFORM pg_temp.confere(v_erro = 'ficha_anonimizada', 'a ficha deixou de ser anonimizada: ' || v_erro);
  UPDATE public.clients SET total_no_shows = total_no_shows + 1 WHERE id = pg_temp.id('f1');
  BEGIN
    INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho) VALUES ('before-after', '/raiz/x.jpg');
    v_erro := 'sem erro';
  EXCEPTION WHEN check_violation THEN v_erro := 'barrado';
  END;
  PERFORM pg_temp.confere(v_erro = 'barrado', 'a fila aceitou caminho absoluto');
END $$;

-- uma segunda ficha anonimizada na mesma loja: o telefone vazio não colide no índice único
DO $$
DECLARE v_f uuid; v_u uuid := gen_random_uuid(); v_p uuid; r jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_u, 'prova-lgpd-anon-2-' || v_u || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('l1'), 'Segunda Anon', '11966660003', v_u)
  RETURNING id INTO v_f;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em)
  VALUES (v_u, pg_temp.id('l1'), 'Prova Anon Loja Um', v_f, now() + interval '15 days') RETURNING id INTO v_p;
  r := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('g1'), v_p))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'anonimizado', 'segunda anonimização na mesma loja: ' || r::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clients WHERE shop_id = pg_temp.id('l1') AND anonimizada_em IS NOT NULL AND phone = '') = 2,
    'duas fichas anonimizadas na mesma loja');
END $$;

-- repetir: pedido já respondido; ficha já anonimizada com outro pedido aberto só registra
DO $$
DECLARE r jsonb; v_outro uuid;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('g1'), pg_temp.id('pedido1')))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'ja_respondido', 'repetir anonimizou de novo: ' || r::text);
  INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em, origem)
  VALUES (NULL, pg_temp.id('l1'), 'Prova Anon Loja Um', pg_temp.id('f1'), now() + interval '15 days', 'conta_excluida')
  RETURNING id INTO v_outro;
  r := pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)::text', pg_temp.id('g1'), v_outro))::jsonb;
  PERFORM pg_temp.confere(r->>'situacao' = 'anonimizado' AND (r->>'arquivos')::int = 0, 'ficha já anonimizada: ' || r::text);
  PERFORM pg_temp.confere((SELECT status = 'anonimizado' FROM public.lgpd_pedidos_titular WHERE id = v_outro),
    'o segundo pedido não ficou atendido');
END $$;

-- a fila de arquivos pelo servidor
DO $$
DECLARE r jsonb; v_ids bigint[];
BEGIN
  r := pg_temp.srv('SELECT public.lgpd_arquivos_a_apagar(500)::text')::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(r) >= 3, 'o servidor não recebeu os arquivos: ' || r::text);
  SELECT array_agg((x->>'id')::bigint) INTO v_ids FROM jsonb_array_elements(r) x
   WHERE x->>'caminho' LIKE pg_temp.id('l1') || '/%';
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_arquivos_apagados(%L)::text', v_ids))::int = array_length(v_ids, 1),
    'baixa dos arquivos apagados');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.lgpd_arquivos_a_apagar WHERE id = ANY (v_ids)), 'a fila ficou com os apagados');
END $$;

-- a lista da loja diz a origem
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.srv(format('SELECT public.lgpd_listar_pedidos_da_loja(%L, %L)::text', pg_temp.id('g1'), pg_temp.id('l1')))::jsonb;
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM jsonb_array_elements(r->'pedidos') x WHERE x->>'origem' = 'conta_excluida')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'pedidos') x WHERE x->>'origem' = 'titular'), 'lista da loja sem a origem');
  PERFORM pg_temp.confere(r::text NOT ILIKE '%Titular Anon%', 'a lista da loja mostra o nome apagado');
END $$;

-- excluir a conta: o pedido aberto do titular encerra e abre um de conta excluída
DO $$
DECLARE v_novo record; v_erro text;
BEGIN
  DELETE FROM auth.users WHERE id = pg_temp.id('t');
  PERFORM pg_temp.confere((SELECT status = 'encerrado' AND user_id IS NULL FROM public.lgpd_pedidos_titular WHERE id = pg_temp.id('pedido2')),
    'o pedido aberto do titular não foi encerrado ao excluir a conta');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'lgpd.pedido.encerrado'
                                   AND metadata->>'pedido_id' = pg_temp.id('pedido2')::text AND metadata->>'motivo' = 'conta_excluida'),
    'encerramento por conta excluída sem registro');
  SELECT * INTO v_novo FROM public.lgpd_pedidos_titular
   WHERE client_id = pg_temp.id('f2') AND status = 'aberto';
  PERFORM pg_temp.confere(v_novo.origem = 'conta_excluida' AND v_novo.user_id IS NULL
    AND v_novo.prazo_em > now() + interval '14 days', 'excluir a conta não abriu o pedido na loja 2');
  -- a ficha anonimizada da loja 1 não ganha pedido novo
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE client_id = pg_temp.id('f1') AND status = 'aberto'),
    'a ficha já anonimizada ganhou pedido novo');
  -- pedido de titular aberto sem user_id é barrado no banco
  BEGIN
    INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em, origem)
    VALUES (NULL, pg_temp.id('l1'), 'x', pg_temp.id('fp'), now() + interval '15 days', 'titular');
    v_erro := 'sem erro';
  EXCEPTION WHEN check_violation THEN v_erro := 'barrado';
  END;
  PERFORM pg_temp.confere(v_erro = 'barrado', 'pedido de titular aberto sem user_id entrou');
  -- quem gerencia a loja 2 anonimiza o pedido de conta excluída
  PERFORM pg_temp.confere(pg_temp.srv(format('SELECT public.lgpd_anonimizar_ficha(%L, %L)->>''situacao''', pg_temp.id('g2'), v_novo.id)) = 'anonimizado',
    'pedido de conta excluída não pôde ser atendido');
END $$;

ROLLBACK;
