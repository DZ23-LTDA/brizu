-- Lista de clientes com teto (migração 20261124003661), pela API de verdade: sessão authenticator com o papel e o
-- JWT de cada pessoa (por isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   ataque: ler, filtrar, ordenar ou pedir de volta (RETURNING) telefone, e-mail, aniversário,
--     telefone_em_conciliacao e email_informado_pelo_cliente da tabela clients falha para TODA a equipe, para o
--     próprio cliente e para o anônimo; a view client_intelligence não tem mais phone;
--   o contato só vem pelas funções, da própria loja e para quem é da equipe:
--     brizu_lista_de_clientes e brizu_contatos_das_fichas devolvem à equipe, recusam (forbidden 42501) o
--     profissional, o cliente e a outra loja; brizu_meu_contato devolve só as fichas da própria pessoa;
--   o que as telas fazem sem contato continua: ler e salvar o NOME (brizu_salvar_ficha), ver a lista por nome;
--   o teto: passando do teto de login, a função exige login recente; com login recente, passa; a dona é avisada;
--   contraprova: com o privilégio de antes (GRANT da coluna), o mesmo ataque passa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:  npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- roda um SQL como a pessoa; QUALQUER erro vira 'SQLSTATE:SQLERRM' (o teto é P0001, não só insufficient_privilege)
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text, _recente boolean DEFAULT false) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; v_claims jsonb;
BEGIN
  IF _quem IN ('anon', 'service_role') THEN
    PERFORM set_config('request.jwt.claims', json_build_object('role', _quem)::text, true);
    EXECUTE format('SET LOCAL ROLE %I', _quem);
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    v_claims := jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated');
    -- login recente: um amr com timestamp de agora (a régua de private.brizu_login_recente)
    IF _recente THEN
      v_claims := v_claims || jsonb_build_object('amr',
        jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch FROM now())::bigint)));
    END IF;
    PERFORM set_config('request.jwt.claims', v_claims::text, true);
    -- sessão authenticator de verdade (não só SET ROLE): senão session_user=supabase_admin e funções como
    -- dz23_can_write, que liberam supabase_admin/postgres, dariam falso positivo (a prova por papel só vale assim)
    SET SESSION AUTHORIZATION authenticator;
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.tenta(text, text, boolean) TO PUBLIC;

DO $$
DECLARE v_loja uuid; v_loja_b uuid; v_ficha uuid; v_ficha_cliente uuid; v_ficha_b uuid; q text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'dona_b'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
  SELECT i.id, 'prova-lista-' || i.id || '@teste.invalid', now(), now() FROM ids i;

  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Lista', 'prova-lista-' || pg_temp.id('dona'), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Lista B', 'prova-lista-b-' || pg_temp.id('dona_b'), now() + interval '10 days')
  RETURNING id INTO v_loja_b;

  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional'),
    (v_loja_b, pg_temp.id('dona_b'), 'owner')
  ON CONFLICT DO NOTHING;

  -- 4 fichas na loja A: uma é a do 'cliente' (conta ligada), as outras three só cadastro
  INSERT INTO public.clients (shop_id, name, phone, email, birthday, auth_user_id)
  VALUES (v_loja, 'Zé Araújo', '+5511900000001', 'ze@teste.invalid', '1990-05-10', pg_temp.id('cliente'))
  RETURNING id INTO v_ficha_cliente;
  INSERT INTO public.clients (shop_id, name, phone, email)
  VALUES (v_loja, 'Ana Lima', '+5511900000002', 'ana@teste.invalid'),
         (v_loja, 'Bruno Sá', '+5511900000003', NULL),
         (v_loja, 'Caio Réu', '+5511900000004', 'caio@teste.invalid');
  SELECT id INTO v_ficha FROM public.clients WHERE shop_id = v_loja AND name = 'Ana Lima';

  -- uma conta de fidelidade para a ficha do 'cliente' (Zé Araújo)
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_ficha_cliente, 100, 500, 'silver');

  -- loja B SEM PLANO (past_due/expirado): prova a trava dz23_write_gate_update dentro de brizu_salvar_ficha
  UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = now() - interval '20 days',
         trial_ends_at = now() - interval '40 days' WHERE id = v_loja_b;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_b, 'Ficha B', '+5511900000099')
  RETURNING id INTO v_ficha_b;

  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('ficha', v_ficha),
    ('ficha_cliente', v_ficha_cliente), ('ficha_b', v_ficha_b);
  SET LOCAL session_replication_role = origin;
END $$;

-- ------------------------------------------------------------------ A) contato fora da leitura direta pela API
-- ler a coluna de contato falha para toda a equipe, o cliente e o anônimo
SELECT pg_temp.confere(
  pg_temp.tenta(q, format('SELECT phone FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) LIKE '42501:%',
  'equipe/cliente não deveria ler clients.phone direto: ' || q)
FROM unnest(ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'anon']) AS q;

-- filtrar e ordenar por contato também falha (precisa de SELECT na coluna)
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT name FROM public.clients WHERE id = %L AND phone LIKE %L', pg_temp.id('ficha'), '%9000%')) LIKE '42501:%',
  'filtrar por phone não deveria passar');
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', 'SELECT email FROM public.clients ORDER BY birthday LIMIT 1') LIKE '42501:%',
  'ler/ordenar por email/birthday não deveria passar');
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT telefone_em_conciliacao::text FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) LIKE '42501:%',
  'ler telefone_em_conciliacao não deveria passar');
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT email_informado_pelo_cliente::text FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) LIKE '42501:%',
  'ler email_informado_pelo_cliente não deveria passar');
-- RETURNING de coluna revogada numa escrita permitida também falha
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('UPDATE public.clients SET name = name WHERE id = %L RETURNING phone', pg_temp.id('ficha'))) LIKE '42501:%',
  'RETURNING phone não deveria passar');

-- o NOME continua legível para a equipe (a lista/agenda por nome não quebra)
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT name FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) = 'Ana Lima',
  'a equipe deveria continuar lendo o nome');

-- ------------------------------------------------------------------ B) client_intelligence sem phone
SELECT pg_temp.confere(
  NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.client_intelligence'::regclass AND a.attname = 'phone'),
  'client_intelligence não deveria mais ter a coluna phone');
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT phone FROM public.client_intelligence WHERE client_id = %L', pg_temp.id('ficha'))) LIKE '42703:%',
  'selecionar phone da view deveria falhar (coluna não existe)');

-- ------------------------------------------------------------------ C) as funções autorizam por papel
-- a lista: equipe recebe fichas com contato; prof, cliente e outra loja recebem forbidden
SELECT pg_temp.confere(
  (pg_temp.tenta(q, format('SELECT (r->''total'')::int FROM public.brizu_lista_de_clientes(%L) r', pg_temp.id('loja'))))::int >= 1,
  'a equipe deveria ler a lista: ' || q)
FROM unnest(ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao']) AS q;
SELECT pg_temp.confere(
  pg_temp.tenta(q, format('SELECT public.brizu_lista_de_clientes(%L)::text', pg_temp.id('loja'))) LIKE '42501:%',
  'prof/cliente/estranho não deveriam ler a lista: ' || q)
FROM unnest(ARRAY['prof', 'cliente', 'estranho']) AS q;
-- a loja B não vê a loja A
SELECT pg_temp.confere(
  pg_temp.tenta('dona_b', format('SELECT public.brizu_lista_de_clientes(%L)::text', pg_temp.id('loja'))) LIKE '42501:%',
  'a dona da loja B não deveria ler a lista da loja A');
-- a lista traz o telefone de verdade (o contato que a tela mostra)
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->''fichas''->0->>''phone'') FROM public.brizu_lista_de_clientes(%L, NULL, %L) r', pg_temp.id('loja'), 'Ana')) = '+5511900000002',
  'a lista deveria trazer o telefone da ficha buscada');

-- contatos por ids: equipe sim; outra loja/prof não; acima de 50 recusa
SELECT pg_temp.confere(
  (pg_temp.tenta('dona', format('SELECT count(*) FROM public.brizu_contatos_das_fichas(%L, ARRAY[%L]::uuid[])', pg_temp.id('loja'), pg_temp.id('ficha'))))::int = 1,
  'a equipe deveria ler o contato por id');
SELECT pg_temp.confere(
  pg_temp.tenta('prof', format('SELECT count(*) FROM public.brizu_contatos_das_fichas(%L, ARRAY[%L]::uuid[])', pg_temp.id('loja'), pg_temp.id('ficha'))) LIKE '42501:%',
  'o profissional não deveria ler o contato por id');
SELECT pg_temp.confere(
  pg_temp.tenta('dona_b', format('SELECT count(*) FROM public.brizu_contatos_das_fichas(%L, ARRAY[%L]::uuid[])', pg_temp.id('loja'), pg_temp.id('ficha'))) LIKE '42501:%',
  'a outra loja não deveria ler o contato por id');
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT count(*) FROM public.brizu_contatos_das_fichas(%L, (SELECT array_agg(gen_random_uuid()) FROM generate_series(1,51)))', pg_temp.id('loja'))) LIKE '22023:%',
  'mais de 50 ids deveria recusar');
-- a loja A não lê contato de ficha da loja B passando o id (amarração à loja): devolve 0 linhas
SELECT pg_temp.confere(
  (pg_temp.tenta('dona', format('SELECT count(*) FROM public.brizu_contatos_das_fichas(%L, ARRAY[%L]::uuid[])', pg_temp.id('loja_b'), pg_temp.id('ficha')))) LIKE '42501:%',
  'a dona da loja A não é staff da B: forbidden');

-- ------------------------------------------------------------------ D) meu_contato: só as próprias fichas
SELECT pg_temp.confere(
  (pg_temp.tenta('cliente', format('SELECT count(*) FROM public.brizu_meu_contato() WHERE phone = %L', '+5511900000001')))::int = 1,
  'o cliente deveria ler o contato da própria ficha');
SELECT pg_temp.confere(
  (pg_temp.tenta('estranho', 'SELECT count(*) FROM public.brizu_meu_contato()'))::int = 0,
  'quem não tem ficha não lê contato nenhum por meu_contato');

-- ------------------------------------------------------------------ D2) contas de fidelidade (resgate): só a equipe, com contato
SELECT pg_temp.confere(
  (pg_temp.tenta('dona', format('SELECT count(*) FROM public.brizu_contas_de_fidelidade(%L, %L, 20) WHERE phone = %L', pg_temp.id('loja'), 'Zé', '+5511900000001')))::int = 1,
  'a equipe deveria achar a conta de fidelidade pelo nome, com o telefone');
SELECT pg_temp.confere(
  (pg_temp.tenta('recepcao', format('SELECT count(*) FROM public.brizu_contas_de_fidelidade(%L, %L, 20)', pg_temp.id('loja'), '900000001')))::int = 1,
  'a busca por telefone deveria achar a conta de fidelidade');
SELECT pg_temp.confere(
  pg_temp.tenta('prof', format('SELECT count(*) FROM public.brizu_contas_de_fidelidade(%L, %L, 20)', pg_temp.id('loja'), 'Zé')) LIKE '42501:%',
  'o profissional não deveria ler as contas de fidelidade');
SELECT pg_temp.confere(
  pg_temp.tenta('dona_b', format('SELECT count(*) FROM public.brizu_contas_de_fidelidade(%L, %L, 20)', pg_temp.id('loja'), 'Zé')) LIKE '42501:%',
  'a outra loja não deveria ler as contas de fidelidade da loja A');

-- ------------------------------------------------------------------ D3) ficha por telefone (criação rápida): id/nome, sem vazar telefone
SELECT pg_temp.confere(
  (pg_temp.tenta('recepcao', format('SELECT name FROM public.brizu_ficha_por_telefone(%L, %L)', pg_temp.id('loja'), '+5511900000002'))) = 'Ana Lima',
  'a equipe deveria achar a ficha pelo telefone (id/nome)');
SELECT pg_temp.confere(
  pg_temp.tenta('estranho', format('SELECT name FROM public.brizu_ficha_por_telefone(%L, %L)', pg_temp.id('loja'), '+5511900000002')) LIKE '42501:%',
  'quem não é da loja não acha ficha por telefone');

-- ------------------------------------------------------------------ E) teto: aviso à dona; continua sob o teto; login recente acima
-- zera o contador (o bloco C já leu) e baixa os tetos: aviso em 2, login em 10. Cada leitura traz 4 fichas.
DELETE FROM private.brizu_leitura_de_contato;
UPDATE private.brizu_config_leitura_contato SET teto_aviso = 2, teto_login = 10;
-- leitura 1 (recepção, sem login): passa (4 <= 10) e cruza o teto de aviso (2)
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->''total'')::int FROM public.brizu_lista_de_clientes(%L) r', pg_temp.id('loja')))::int = 4,
  'leitura 1 sob o teto de login deveria passar');
-- a dona foi avisada, sem dado de cliente
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM private.brizu_avisos_por_email a
           WHERE a.user_id = pg_temp.id('dona') AND a.tipo = 'clientes.leitura_em_massa'),
  'a dona deveria ter um aviso de leitura em massa');
SELECT pg_temp.confere(
  NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email a
              WHERE a.tipo = 'clientes.leitura_em_massa' AND a.dados::text LIKE '%900000%'),
  'o aviso não deveria conter telefone de cliente');
-- leitura 2 (sem login): ainda sob o teto (8 <= 10), passa
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->''total'')::int FROM public.brizu_lista_de_clientes(%L) r', pg_temp.id('loja')))::int = 4,
  'leitura 2 ainda sob o teto deveria passar');
-- leitura 3 (sem login): passa de 10 -> recusa pedindo login recente
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT public.brizu_lista_de_clientes(%L)::text', pg_temp.id('loja'))) LIKE '%LOGIN_RECENTE_NECESSARIO%',
  'acima do teto de login, sem login recente, deveria recusar');
-- leitura 3 com login recente: passa
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->''total'')::int FROM public.brizu_lista_de_clientes(%L) r', pg_temp.id('loja')), true)::int = 4,
  'com login recente, acima do teto, deveria passar');
-- o aviso sai UMA vez por dia (a leitura 2 não enfileira outro)
SELECT pg_temp.confere(
  (SELECT count(*) FROM private.brizu_avisos_por_email a
    WHERE a.user_id = pg_temp.id('dona') AND a.tipo = 'clientes.leitura_em_massa') = 1,
  'o aviso de leitura em massa deveria sair uma vez por dia');
-- o oráculo por telefone (ficha_por_telefone) também conta no volume: acima do teto, sem login, recusa
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT count(*) FROM public.brizu_ficha_por_telefone(%L, %L)', pg_temp.id('loja'), '+5511900000002')) LIKE '%LOGIN_RECENTE_NECESSARIO%',
  'ficha_por_telefone acima do teto, sem login, deveria recusar (conta no volume)');
-- a contagem por TELEFONE (tamanho 0) também conta; por nome não tira login
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->>''total'') FROM public.brizu_lista_de_clientes(%L, NULL, %L, NULL, 0) r', pg_temp.id('loja'), '+5511900000002')) LIKE '%LOGIN_RECENTE_NECESSARIO%',
  'contar por telefone acima do teto, sem login, deveria recusar');
-- devolve os tetos ao padrão (a transação será desfeita de todo jeito)
UPDATE private.brizu_config_leitura_contato SET teto_aviso = 800, teto_login = 2000;

-- ------------------------------------------------------------------ F) salvar a ficha (nome) continua, mesmo com a coluna revogada
SELECT pg_temp.confere(
  pg_temp.tenta('gerente', format('SELECT public.brizu_salvar_ficha(%L, (SELECT updated_at FROM public.clients WHERE id = %L), %L)',
    pg_temp.id('ficha'), pg_temp.id('ficha'), 'Ana Lima Nova')) = 'ok',
  'a gerência deveria salvar o nome da ficha');
SELECT pg_temp.confere(
  pg_temp.tenta('estranho', format('SELECT public.brizu_salvar_ficha(%L, now(), %L)', pg_temp.id('ficha'), 'Hack')) = 'sem_permissao',
  'quem não é da loja não salva a ficha');

-- ------------------------------------------------------------------ F2) trava de plano (dz23_write_gate_update) dentro da DEFINER
-- a loja B está sem plano: dz23_can_write é falso (conferido numa sessão authenticator de verdade)
SELECT pg_temp.confere(
  pg_temp.tenta('dona_b', format('SELECT public.dz23_can_write(%L)::text', pg_temp.id('loja_b'))) = 'false',
  'loja B deveria estar sem plano (dz23_can_write = false) numa sessão authenticator');
-- a dona da loja B é equipe, mas sem plano NÃO grava a ficha: brizu_salvar_ficha segue INVOKER, então o gate
-- restritivo dz23_write_gate_update recusa a gravação com 42501 (sem bypass de DEFINER)
SELECT pg_temp.confere(
  pg_temp.tenta('dona_b', format('SELECT public.brizu_salvar_ficha(%L, (SELECT updated_at FROM public.clients WHERE id = %L), %L)',
    pg_temp.id('ficha_b'), pg_temp.id('ficha_b'), 'Nome Novo')) LIKE '42501:%',
  'loja sem plano não deveria gravar a ficha nem pela equipe (gate de plano, 42501)');

-- ------------------------------------------------------------------ F3) o exportar entra no MESMO volume
-- o exportar (20261124003433) conta os contatos baixados no mesmo registro por (pessoa, loja, dia): não é porta de fuga.
-- Não bloqueia (já exige login recente), só soma. Tetos altos aqui para o próprio exportar não exigir nada além disso.
TRUNCATE private.brizu_leitura_de_contato;
UPDATE private.brizu_config_leitura_contato SET teto_aviso = 800, teto_login = 2000;
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT (public.brizu_exportar_clientes(%L, true)->>''quantidade'')', pg_temp.id('loja')), true) = '4',
  'a dona deveria exportar as 4 fichas da loja');
SELECT pg_temp.confere(
  (SELECT coalesce(sum(quantidade), 0) FROM private.brizu_leitura_de_contato
     WHERE user_id = pg_temp.id('dona') AND shop_id = pg_temp.id('loja')) = 4,
  'o exportar não somou os contatos baixados ao volume compartilhado');

-- ------------------------------------------------------------------ F4) ficha anonimizada some da lista (achado do lote 6)
-- brizu_lista_de_clientes não filtrava anonimizada_em (as outras leituras de contato filtram). Uma ficha
-- anonimizada (LGPD) não deve aparecer na lista em ramo nenhum. Anonimiza uma das 4 e confere os três ramos + o total.
TRUNCATE private.brizu_leitura_de_contato;
UPDATE public.clients SET anonimizada_em = now() WHERE id = pg_temp.id('ficha');
-- ramo "Todos", contagem (tamanho 0): 4 -> 3
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->>''total'')::int FROM public.brizu_lista_de_clientes(%L, NULL, NULL, NULL, 0) r', pg_temp.id('loja')), true)::int = 3,
  'a contagem Todos deveria esconder a ficha anonimizada (3, não 4)');
-- ramo "Todos", lista + total: total 3 e a ficha anonimizada fora das fichas devolvidas
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->>''total'')::int FROM public.brizu_lista_de_clientes(%L) r', pg_temp.id('loja')), true)::int = 3
    AND pg_temp.tenta('recepcao', format('SELECT public.brizu_lista_de_clientes(%L)::text', pg_temp.id('loja')), true) NOT LIKE '%Ana Lima Nova%',
  'a lista Todos deveria esconder a ficha anonimizada (total 3 e fora das fichas)');
-- ramo "segmento": as 4 fichas são "novo" (criadas agora, sem atendimento); contagem e lista escondem a anonimizada
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT (r->>''total'')::int FROM public.brizu_lista_de_clientes(%L, %L, NULL, NULL, 0) r', pg_temp.id('loja'), 'novo'), true)::int = 3,
  'a contagem do segmento novo deveria esconder a ficha anonimizada (3)');
SELECT pg_temp.confere(
  pg_temp.tenta('recepcao', format('SELECT public.brizu_lista_de_clientes(%L, %L)::text', pg_temp.id('loja'), 'novo'), true) NOT LIKE '%Ana Lima Nova%',
  'a lista do segmento novo deveria esconder a ficha anonimizada');

-- ------------------------------------------------------------------ G) contraprova: com o GRANT de antes, o ataque passa
DO $$
BEGIN
  EXECUTE format('GRANT SELECT (phone) ON public.clients TO authenticated');
END $$;
SELECT pg_temp.confere(
  pg_temp.tenta('dona', format('SELECT phone FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) = '+5511900000002',
  'contraprova: com o privilégio de antes, ler phone passa (então o corte é o que fecha)');

ROLLBACK;
