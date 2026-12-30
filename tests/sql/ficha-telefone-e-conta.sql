-- Telefone e conta da ficha protegidos (migração 20261124002250, PLANO-BRIZU R4,
-- F23), pela API de verdade: sessão authenticator com o papel e o JWT de cada
-- pessoa (por isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   cliente dono da ficha: troca o NOME e nada mais (telefone, loja, e-mail,
--     notas, pontos, id e conta recusam, também junto com o nome);
--   ficha legada ligada por user_id: o telefone também não muda;
--   recepção: troca o telefone de ficha SEM conta; não troca o de ficha COM conta;
--     continua trocando o nome;
--   profissional e usuário sem vínculo: não mudam nada;
--   privilégio de coluna: authenticated sem UPDATE em id, auth_user_id e user_id;
--   INSERT pela API: a ficha nasce sem conta (equipe e cliente);
--   inventário das SECURITY DEFINER expostas que gravam em clients.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- tenta um UPDATE como alguém; devolve 'ok:<linhas>' ou o motivo da recusa
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    RESET ROLE;
    RETURN 'ok:' || v;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    RETURN '42501:' || SQLERRM;
  END;
END $f$;
-- caminho do servidor: função SECURITY DEFINER (como book_appointment_guest ou
-- recalc_client_reliability) que muda a ficha na sessão do cliente
CREATE FUNCTION pg_temp.servidor_muda_ficha(_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER AS $f$
  UPDATE public.clients SET email = 'pelo-servidor@teste.invalid', total_completed = total_completed + 1
   WHERE id = _id
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text), pg_temp.id(text),
  pg_temp.tenta(text, text), pg_temp.servidor_muda_ficha(uuid) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid(); v_cliente uuid := gen_random_uuid();
  v_legado uuid := gen_random_uuid(); v_solto uuid := gen_random_uuid();
  v_novo uuid := gen_random_uuid();
  v_loja uuid; v_f uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-ficha-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_recep, v_prof, v_cliente, v_legado, v_solto, v_novo]) AS u;
  -- v_novo: conta sem ficha na loja (o INSERT ligado não esbarra na chave única)
  INSERT INTO ids VALUES ('novo', v_novo);
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Ficha', 'prova-ficha-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('prof', v_prof), ('cliente', v_cliente),
    ('legado', v_legado), ('solto', v_solto), ('loja', v_loja);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Com Conta', '11911110001', v_cliente)
    RETURNING id INTO v_f; INSERT INTO ids VALUES ('com_conta', v_f);
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Legado', '11911110002', v_legado)
    RETURNING id INTO v_f; INSERT INTO ids VALUES ('legado_ficha', v_f);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem Conta', '11911110003')
    RETURNING id INTO v_f; INSERT INTO ids VALUES ('sem_conta', v_f);
  -- outro cliente, com a própria ficha na mesma loja
  INSERT INTO auth.users (id, email) VALUES (v_solto, 'prova-ficha-outro-' || v_solto || '@teste.invalid')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Outro', '11911110004', v_solto)
    RETURNING id INTO v_f; INSERT INTO ids VALUES ('ficha_do_outro', v_f);
  -- loja em modo SOMENTE LEITURA (teste vencido há 60 dias) com ficha do mesmo cliente
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Ficha RO', 'prova-ficha-ro-' || replace(v_dona::text, '-', ''), now() - interval '60 days')
  RETURNING id INTO v_f; INSERT INTO ids VALUES ('loja_ro', v_f);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja_ro'), 'Na RO', '11911110005', v_cliente)
    RETURNING id INTO v_f; INSERT INTO ids VALUES ('ficha_ro', v_f);
  SET LOCAL session_replication_role = origin;
END $$;

-- privilégio de coluna
DO $$
BEGIN
  PERFORM pg_temp.confere(
    NOT has_column_privilege('authenticated', 'public.clients', 'auth_user_id', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.clients', 'user_id', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.clients', 'id', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.clients', 'UPDATE'),
    'authenticated ainda tem UPDATE em id/auth_user_id/user_id (ou de tabela)');
  PERFORM pg_temp.confere(
    has_column_privilege('authenticated', 'public.clients', 'name', 'UPDATE')
    AND has_column_privilege('authenticated', 'public.clients', 'phone', 'UPDATE')
    AND has_column_privilege('authenticated', 'public.clients', 'email', 'UPDATE'),
    'authenticated perdeu UPDATE de nome/telefone/e-mail (a equipe precisa)');
  -- anon: nenhuma escrita direta em clients (rodada r4-3)
  PERFORM pg_temp.confere(
    NOT has_table_privilege('anon', 'public.clients', 'INSERT')
    AND NOT has_any_column_privilege('anon', 'public.clients', 'UPDATE')
    AND NOT has_any_column_privilege('anon', 'public.clients', 'INSERT'),
    'anon tem INSERT ou UPDATE em public.clients');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'private.brizu_loja_aceita_escrita(uuid)', 'EXECUTE'),
    'anon executa private.brizu_loja_aceita_escrita');
  -- ligar a conta sem prova de posse: a função saiu (20261124002390)
  PERFORM pg_temp.confere(
    to_regprocedure('public.link_current_auth_user_clients()') IS NULL,
    'link_current_auth_user_clients ainda existe');
  -- inventário, com as chamadas transitivas: função SECURITY DEFINER exposta a
  -- anon/authenticated que grava em public.clients, direto ou chamando (pelo
  -- nome, em qualquer profundidade) outra que grava. Lista do que é permitido,
  -- cada uma revisada à mão:
  --   (dz23_set_client_archived saiu da lista: sem chamador, perdeu o EXECUTE de authenticated na
  --   20261124003140; se um dia voltar a ser exposta, este teste a reprova até ser revisada)
  --   - brizu_ficha_corrigir_telefone (20261124002840, R40): só a gestão da
  --     loja (is_shop_manager), só com a loja aceitando escrita, recusa ficha
  --     com conta do cliente (telefone_de_ficha_com_conta_exige_codigo, regra
  --     do R4) e só troca o telefone (o a01 normaliza);
  --   - brizu_conciliacao_da_loja (20261124002840, R40; 20261124003000, R032):
  --     a equipe lê, mas só a gestão grava, pela revisão sob demanda (tira a
  --     marca de quem ficou como único dono do número e fecha grupo), nunca
  --     conta nem telefone.
  --   - brizu_devolver_conta_pela_plataforma (20261124003445): só a super administração, com
  --     segundo fator, entrada recente, lista conferida e motivo; religa as fichas da própria
  --     conta guardada.
  --   - brizu_confirmar_pelo_codigo (20261124003497): só a gestão, com escrita, com o código
  --     que o aparelho da pessoa mostra e a segunda confirmação; muda a conta da ficha e
  --     só põe o telefone que essa conta já provou.
  --   - brizu_mover_horario_para_a_ficha (20261124003411): gestão e recepção passam o
  --     horário para a ficha do mesmo número; em clients só refaz as contagens de
  --     faltas e atendimentos, nunca conta nem telefone.
  -- Qualquer outra nessa lista precisa de revisão (pode contornar o gatilho do
  -- R4 ou ligar conta sem prova).
  PERFORM pg_temp.confere(
    (WITH RECURSIVE f AS (
       SELECT p.oid, p.proname::text AS nome, p.prosrc, p.prosecdef
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\_temp\_%'
          AND n.nspname NOT LIKE 'pg\_toast%'
          AND p.prokind IN ('f', 'p')
          AND p.prosrc IS NOT NULL
     ), w(oid, nome) AS (
       SELECT f.oid, f.nome FROM f
        WHERE f.prosrc ~* '(insert\s+into|update|merge\s+into)\s+(public\.)?"?clients"?\y'
       UNION
       SELECT c.oid, c.nome FROM f c JOIN w ON c.oid <> w.oid
        WHERE c.prosrc ~* ('\y' || w.nome || '\s*\(')
     )
     SELECT coalesce(array_agg(DISTINCT f.oid::regprocedure::text ORDER BY f.oid::regprocedure::text)
                       FILTER (WHERE f.oid NOT IN ('public.brizu_ficha_corrigir_telefone(uuid,text)'::regprocedure,
                                                   'public.brizu_conciliacao_da_loja(uuid)'::regprocedure,
                                                   'public.brizu_devolver_conta_pela_plataforma(uuid,text[],text)'::regprocedure,
                                                   'public.brizu_confirmar_pelo_codigo(uuid,text,boolean)'::regprocedure,
                                                   'public.brizu_mover_horario_para_a_ficha(uuid,uuid)'::regprocedure,
                                                   -- cria a ficha do número provado de quem chama, como a reserva (20261124003590)
                                                   'public.brizu_entrar_na_fila(uuid,date,uuid,uuid)'::regprocedure,
                                                   -- a gestão importa fichas por planilha (cria) e desfaz a importação (apaga só as intocadas),
                                                   -- com papel (is_shop_manager), plano e posse conferidos; não mexe em conta nem telefone de ficha que já existe (20261124003597)
                                                   'public.brizu_importar_clientes(uuid,uuid,text,jsonb)'::regprocedure,
                                                   'public.brizu_desfazer_importacao_de_clientes(uuid,uuid)'::regprocedure)), '{}')
       FROM w JOIN f ON f.oid = w.oid
      WHERE f.prosecdef
        AND (has_function_privilege('anon', f.oid, 'EXECUTE')
             OR has_function_privilege('authenticated', f.oid, 'EXECUTE')))
    = '{}'::text[],
    'função SECURITY DEFINER exposta ao cliente grava em public.clients (direto ou por outra): revisar');
  -- as da lista acima valem só para quem está logado: anon nunca
  -- executa (a exceção da lista não pode esconder uma exposição a anon)
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_ficha_corrigir_telefone(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_conciliacao_da_loja(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_devolver_conta_pela_plataforma(uuid,text[],text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_confirmar_pelo_codigo(uuid,text,boolean)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_mover_horario_para_a_ficha(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_entrar_na_fila(uuid,date,uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_importar_clientes(uuid,uuid,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_desfazer_importacao_de_clientes(uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_ficha_corrigir_telefone(uuid,text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_conciliacao_da_loja(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_mover_horario_para_a_ficha(uuid,uuid)', 'EXECUTE'),
    'as funções da lista devem ser só de authenticated, nunca de anon');
  -- o inventário acima lê o texto das funções: SQL dinâmico (EXECUTE de texto
  -- montado) escapa dele. Por isso toda SECURITY DEFINER exposta a anon ou
  -- authenticated com SQL dinâmico precisa estar nesta lista, revisada à mão
  -- (rodada r4-3, achado do Codex): beauty_team_has_dependencies, que monta um
  -- SELECT EXISTS (não grava), e brizu_mover_horario_para_a_ficha, que troca só a
  -- ficha do horário em nove tabelas de nome fixo (clients não está entre elas). Chamadas resolvidas pelo nome cobrem
  -- todas as sobrecargas (sobra para o lado seguro); a exceção acima é por
  -- assinatura exata.
  PERFORM pg_temp.confere(
    (SELECT coalesce(array_agg(p.oid::regprocedure::text ORDER BY p.oid::regprocedure::text), '{}')
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prosecdef
        AND p.prosrc ~* '\yexecute\y\s+(format|''|\$|[a-z_])'
        AND p.prosrc !~* '\yexecute\s+function\y'
        AND (has_function_privilege('anon', p.oid, 'EXECUTE')
             OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
        AND p.oid NOT IN ('public.beauty_team_has_dependencies(uuid,uuid[])'::regprocedure,
                          'public.brizu_mover_horario_para_a_ficha(uuid,uuid)'::regprocedure,
                          -- varre as tabelas com client_id por nome (format %I/%s) só com identificadores do catálogo,
                          -- nunca de texto do cliente, para achar as fichas intocadas a apagar (20261124003597)
                          'public.brizu_desfazer_importacao_de_clientes(uuid,uuid)'::regprocedure))
    = '{}'::text[],
    'função SECURITY DEFINER exposta ao cliente com SQL dinâmico fora da lista revisada: revisar');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE r text;
BEGIN
  -- o cliente troca o nome da própria ficha
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Nome Novo', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r = 'ok:1', 'cliente deveria trocar o próprio nome: ' || r);
  -- ... e nenhuma outra coluna: com privilégio de coluna, o gatilho recusa
  -- (lista do que é permitido: só o nome)
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET phone = %L WHERE id = %L', '11999990000', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou o telefone: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET shop_id = %L WHERE id = %L', pg_temp.id('loja_ro'), pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou a loja da ficha: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET email = %L WHERE id = %L', 'outro@teste.invalid', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou o e-mail: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET notes = %L WHERE id = %L', 'nota', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou as notas: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET loyalty_points = 999 WHERE id = %L', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou os pontos: ' || r);
  -- nome junto com outra coluna: recusa tudo
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET name = %L, phone = %L WHERE id = %L', 'Junto', '11999990003', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'cliente trocou nome e telefone juntos: ' || r);
  -- id, auth_user_id e user_id: sem privilégio de coluna
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET id = gen_random_uuid() WHERE id = %L', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'cliente trocou o id da ficha: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET auth_user_id = NULL WHERE id = %L', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'cliente mexeu na conta da ficha: ' || r);
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET user_id = %L WHERE id = %L', pg_temp.id('cliente'), pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'cliente mexeu no user_id da ficha: ' || r);
  -- o servidor (função SECURITY DEFINER) ainda muda a ficha na sessão do cliente
  r := pg_temp.tenta('cliente', format('SELECT pg_temp.servidor_muda_ficha(%L)', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r = 'ok:1', 'função do servidor não mudou a ficha na sessão do cliente: ' || r);
  -- ficha legada (user_id): o telefone também não muda
  r := pg_temp.tenta('legado', format('UPDATE public.clients SET phone = %L WHERE id = %L', '11999990001', pg_temp.id('legado_ficha')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_do_cliente_so_muda_o_nome%', 'ficha legada trocou o telefone: ' || r);

  -- a recepção troca o telefone de ficha SEM conta
  r := pg_temp.tenta('recep', format('UPDATE public.clients SET phone = %L WHERE id = %L', '11911119999', pg_temp.id('sem_conta')));
  PERFORM pg_temp.confere(r = 'ok:1', 'recepção deveria trocar o telefone de ficha sem conta: ' || r);
  -- ... não o de ficha COM conta
  r := pg_temp.tenta('recep', format('UPDATE public.clients SET phone = %L WHERE id = %L', '11999990002', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:telefone_de_ficha_com_conta_exige_codigo%', 'recepção trocou telefone de ficha com conta: ' || r);
  -- ... e continua trocando o nome de qualquer ficha da loja
  r := pg_temp.tenta('recep', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Pela Recepção', pg_temp.id('legado_ficha')));
  PERFORM pg_temp.confere(r = 'ok:1', 'recepção deveria trocar o nome: ' || r);

  -- profissional e outro cliente (dono de OUTRA ficha): não alcançam a ficha (RLS, 0 linhas)
  r := pg_temp.tenta('prof', format('UPDATE public.clients SET phone = %L WHERE id = %L', '11900000001', pg_temp.id('sem_conta')));
  PERFORM pg_temp.confere(r = 'ok:0' OR r LIKE '42501:%', 'profissional alcançou a ficha: ' || r);
  r := pg_temp.tenta('solto', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Invasor', pg_temp.id('sem_conta')));
  PERFORM pg_temp.confere(r = 'ok:0' OR r LIKE '42501:%', 'outro cliente alcançou ficha sem conta: ' || r);
  r := pg_temp.tenta('solto', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Invasor', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r = 'ok:0' OR r LIKE '42501:%', 'outro cliente alcançou a ficha alheia: ' || r);
  -- o outro cliente salva o PRÓPRIO nome
  r := pg_temp.tenta('solto', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Outro Novo', pg_temp.id('ficha_do_outro')));
  PERFORM pg_temp.confere(r = 'ok:1', 'o outro cliente deveria salvar o próprio nome: ' || r);
  -- loja somente leitura: o cliente não salva nem o nome
  r := pg_temp.tenta('cliente', format('UPDATE public.clients SET name = %L WHERE id = %L', 'Na RO Novo', pg_temp.id('ficha_ro')));
  -- (o texto do erro de RLS só traz o nome da política a partir do PG 16: basta
  -- o 42501; o efeito é conferido no estado final, nome 'Na RO' intacto)
  PERFORM pg_temp.confere(r LIKE '42501:%', 'loja somente leitura deixou o cliente salvar: ' || r);

  -- INSERT pela API (rodada r4-3): a ficha nasce sem conta. A recepção não
  -- cria ficha já ligada a uma conta (auth_user_id ou user_id)...
  r := pg_temp.tenta('recep', format('INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (%L, %L, %L, %L)',
    pg_temp.id('loja'), 'Ligada Na Criação', '11911110011', pg_temp.id('novo')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_nasce_sem_conta%', 'recepção criou ficha ligada a uma conta: ' || r);
  r := pg_temp.tenta('recep', format('INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (%L, %L, %L, %L)',
    pg_temp.id('loja'), 'Legada Na Criação', '11911110012', pg_temp.id('novo')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_nasce_sem_conta%', 'recepção criou ficha com user_id: ' || r);
  -- ... o cliente não cria a própria ficha com a conta (nem a de outro telefone)
  r := pg_temp.tenta('cliente', format('INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (%L, %L, %L, %L)',
    pg_temp.id('loja'), 'Tomada', '11911110013', pg_temp.id('cliente')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'cliente criou ficha ligada à própria conta: ' || r);
  -- ... e continua criando ficha sem conta
  r := pg_temp.tenta('recep', format('INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, %L, %L)',
    pg_temp.id('loja'), 'Nova Pela Recepção', '11911110010'));
  PERFORM pg_temp.confere(r = 'ok:1', 'recepção deveria criar ficha sem conta: ' || r);
END $$;

RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(
    (SELECT phone = '11911110001' AND name = 'Nome Novo' AND auth_user_id = pg_temp.id('cliente')
            AND shop_id = pg_temp.id('loja') AND email = 'pelo-servidor@teste.invalid'
       FROM public.clients WHERE id = pg_temp.id('com_conta')),
    'ficha com conta: só o nome (pelo cliente) e o e-mail (pelo servidor) deveriam ter mudado');
  PERFORM pg_temp.confere(
    (SELECT phone = '11911110002' AND name = 'Pela Recepção' FROM public.clients WHERE id = pg_temp.id('legado_ficha')),
    'ficha legada: telefone deveria ser o mesmo e o nome o da recepção');
  PERFORM pg_temp.confere(
    (SELECT phone = '11911119999' AND name = 'Sem Conta' FROM public.clients WHERE id = pg_temp.id('sem_conta')),
    'ficha sem conta: só o telefone da recepção deveria ter mudado');
  PERFORM pg_temp.confere(
    (SELECT name = 'Outro Novo' FROM public.clients WHERE id = pg_temp.id('ficha_do_outro'))
    AND (SELECT name = 'Na RO' FROM public.clients WHERE id = pg_temp.id('ficha_ro')),
    'o outro cliente salva a própria ficha; a ficha na loja somente leitura não muda');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.clients WHERE phone IN ('11911110011', '11911110012', '11911110013')) = 0
    AND (SELECT count(*) FROM public.clients
          WHERE phone = '11911110010' AND auth_user_id IS NULL AND user_id IS NULL) = 1,
    'INSERT: só a ficha sem conta da recepção deveria existir');
  -- o sistema (supabase_admin) ainda corrige a ficha com conta quando precisar
  UPDATE public.clients SET phone = '11911110009' WHERE id = pg_temp.id('com_conta');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = pg_temp.id('com_conta')) = '11911110009',
    'o sistema deveria poder corrigir a ficha');
END $$;

ROLLBACK;
