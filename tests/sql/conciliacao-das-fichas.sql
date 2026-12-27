-- Conciliação das fichas pelo painel (migração 20261124002840, R40 fatia 1):
--   ACL: as duas funções do painel só para authenticated; revisão e gatilho
--     sem EXECUTE para os papéis da API e para o servidor;
--   leitura (brizu_conciliacao_da_loja): a equipe da loja (dona, gerente e,
--     desde a 20261124003000/R032, a recepção); profissional, dona de outra
--     loja e recepção de outra loja recusados; id órfão e ficha de outra loja
--     no array ficam de fora; telefone inteiro; a leitura da recepção não grava
--     nada (nenhum UPDATE em clients nem nos grupos: xmin igual) e esconde o
--     grupo que já não tem problema; só a leitura da gestão revê os grupos;
--   correção (brizu_ficha_corrigir_telefone): recepção, outra loja e loja em
--     modo de leitura recusadas; número inválido, igual ao da ficha marcada e
--     já cadastrado em outra ficha com erro próprio; número novo grava a forma
--     canônica, tira a marca e fecha o grupo com o autor;
--   revisão automática: UPDATE direto do telefone (pela API) também fecha;
--     ficha apagada deixa o grupo com uma só e ele fecha; titular apagada passa
--     a titularidade (e tira a marca) da primeira irmã viva; grupo 'invalido'
--     fecha quando a ficha ganha telefone válido;
-- A leitura e a escrita são as da API: session_user = authenticator (SET
-- SESSION AUTHORIZATION), papel authenticated e o JWT de cada pessoa.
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
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- roda um comando como alguém, como a API: devolve 'ok:<linhas>' ou
-- '<SQLSTATE>:<mensagem>'
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int; r text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    r := 'ok:' || v;
  EXCEPTION WHEN OTHERS THEN
    r := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;
-- a leitura da tela como alguém: devolve o jsonb dos grupos ou '<SQLSTATE>:…'
CREATE FUNCTION pg_temp.le(_quem text, _loja uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.criado_em, g.grupo), '[]'::jsonb)::text
      INTO r FROM public.brizu_conciliacao_da_loja(_loja) AS g;
  EXCEPTION WHEN OTHERS THEN
    r := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text),
  pg_temp.tenta(text, text), pg_temp.le(text, uuid) TO PUBLIC;
GRANT SELECT ON ids TO authenticator;

-- 1. ACL
SELECT pg_temp.confere(
  has_function_privilege('authenticated', 'public.brizu_ficha_corrigir_telefone(uuid,text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_conciliacao_da_loja(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_ficha_corrigir_telefone(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_conciliacao_da_loja(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'private.brizu_conciliacao_rever(uuid, boolean, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'private.brizu_conciliacao_rever(uuid, boolean, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'private.brizu_ficha_rever_conciliacao()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'private.brizu_conciliacao_tirar_marca(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'private.brizu_conciliacao_tirar_marca(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'private.brizu_conciliacao_garantir_grupo(uuid,uuid,text)', 'EXECUTE'),
  'ACL das funções da conciliação');

-- 2. lojas, pessoas, fichas e grupos (gatilhos desligados para montar o estado
--    que a migração da forma canônica deixa: irmãs marcadas, ficha inválida)
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ger uuid := gen_random_uuid();
  v_rec uuid := gen_random_uuid(); v_outra uuid := gen_random_uuid();
  v_dona_ro uuid := gen_random_uuid(); v_prof_u uuid := gen_random_uuid();
  v_rec_b uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_ro uuid; v_c uuid; v_prof uuid; v_serv uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-2840-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_ger, v_rec, v_outra, v_dona_ro, v_prof_u, v_rec_b]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 2840', 'prova-2840-' || replace(v_dona::text, '-', ''), 'active', now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_outra, 'Prova 2840 B', 'prova-2840-b-' || replace(v_outra::text, '-', ''), 'active', now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  -- loja em modo de leitura: teste vencido, sem plano
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_ro, 'Prova 2840 RO', 'prova-2840-ro-' || replace(v_dona_ro::text, '-', ''), 'active', now() - interval '1 day', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_ger, 'manager'), (v_loja, v_rec, 'reception'),
    (v_loja, v_prof_u, 'professional'), (v_loja_b, v_rec_b, 'reception'),
    (v_loja_b, v_outra, 'owner'), (v_loja_ro, v_dona_ro, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('dona', v_dona), ('gerente', v_ger), ('recepcao', v_rec),
    ('outra', v_outra), ('dona_ro', v_dona_ro), ('profissional', v_prof_u), ('recepcao_b', v_rec_b), ('loja', v_loja), ('loja_b', v_loja_b), ('loja_ro', v_loja_ro);

  -- G1: duplicada, titular t e irmã m marcada
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'T Titular', '11922220001') RETURNING id INTO v_c; INSERT INTO ids VALUES ('t', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'M Irmã', '5511922220001', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('m', v_c);
  -- G2: inválida
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'I Inválida', 'não informado', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('inv', v_c);
  -- ficha comum, dona do número '11922220005'
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'N Comum', '11922220005') RETURNING id INTO v_c; INSERT INTO ids VALUES ('n', v_c);
  -- G3: duplicada com id órfão e uma ficha de OUTRA loja no array
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'P Com Órfão', '11922220006') RETURNING id INTO v_c; INSERT INTO ids VALUES ('p', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_b, 'Q Outra Loja', '11922220006') RETURNING id INTO v_c; INSERT INTO ids VALUES ('q', v_c);
  INSERT INTO ids VALUES ('orfao', gen_random_uuid());
  -- G4: titular tz e duas irmãs marcadas
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'TZ Titular', '11922220007') RETURNING id INTO v_c; INSERT INTO ids VALUES ('tz', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'S1 Irmã', '11922220007', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('s1', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'S2 Irmã', '11922220007', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('s2', v_c);
  -- G5: duplicada que a dona resolve com UPDATE direto
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'A Titular', '11922220008') RETURNING id INTO v_c; INSERT INTO ids VALUES ('a', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'B Irmã', '11922220008', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('b', v_c);
  -- G6: duplicada com uma irmã que vai ser apagada
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'U Titular', '11922220011') RETURNING id INTO v_c; INSERT INTO ids VALUES ('u', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'V Irmã', '11922220011', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('v', v_c);
  -- G7 e G8: a titular tw some; x1 vira titular e também está no grupo G8 (já
  -- sem problema, ainda aberto), que tem de ser revisto junto
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'TW Titular', '11922220015') RETURNING id INTO v_c; INSERT INTO ids VALUES ('tw', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'X1 Irmã', '11922220015', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('x1', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'X2 Irmã', '11922220015', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('x2', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Y Outra', '11922220016') RETURNING id INTO v_c; INSERT INTO ids VALUES ('y', v_c);
  -- G9: a dona troca o número da TITULAR; a irmã fica como a única com o número
  -- e tem de perder a marca (achado ALTO do DeepSeek, rodada 2)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'K1 Titular', '11922220017') RETURNING id INTO v_c; INSERT INTO ids VALUES ('k1', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'K2 Irmã', '11922220017', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('k2', v_c);
  -- G10: ficha marcada cujo número não é de mais ninguém; a dona confirma o próprio número
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'Z1 Marcada', '11922220019', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('z1', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Z2 Outra', '11922220020') RETURNING id INTO v_c; INSERT INTO ids VALUES ('z2', v_c);
  -- G11: m3 marcada com o número de o3 (sem marca, de FORA do grupo); o grupo de
  -- m3 com z3 já não tem número repetido (achado ALTO do DeepSeek, rodada 3)
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja, 'M3 Marcada', '11922220021', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('m3', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Z3 Outra', '11922220022') RETURNING id INTO v_c; INSERT INTO ids VALUES ('z3', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'O3 Dona do Número', '11922220021') RETURNING id INTO v_c; INSERT INTO ids VALUES ('o3', v_c);
  -- ficha marcada na loja em modo de leitura
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (v_loja_ro, 'R Loja RO', 'não informado', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('ro', v_c);
  -- última visita de t
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof 2840', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte 2840', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, pg_temp.id('t'), '2026-11-10 13:00-03', '2026-11-10 13:30-03', 'completed', 50);

  INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id) VALUES
    (v_loja, 'duplicada', ARRAY[pg_temp.id('t'), pg_temp.id('m')], pg_temp.id('t')),
    (v_loja, 'invalido', ARRAY[pg_temp.id('inv')], NULL),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('p'), pg_temp.id('orfao'), pg_temp.id('q')], pg_temp.id('p')),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('tz'), pg_temp.id('s1'), pg_temp.id('s2')], pg_temp.id('tz')),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('a'), pg_temp.id('b')], pg_temp.id('a')),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('u'), pg_temp.id('v')], pg_temp.id('u')),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('tw'), pg_temp.id('x1'), pg_temp.id('x2')], pg_temp.id('tw')),
    (v_loja, 'troca_conflito', ARRAY[pg_temp.id('x1'), pg_temp.id('y')], NULL),
    (v_loja, 'duplicada', ARRAY[pg_temp.id('k1'), pg_temp.id('k2')], pg_temp.id('k1')),
    (v_loja, 'troca_conflito', ARRAY[pg_temp.id('z1'), pg_temp.id('z2')], NULL),
    (v_loja, 'troca_conflito', ARRAY[pg_temp.id('m3'), pg_temp.id('z3')], NULL),
    (v_loja_ro, 'invalido', ARRAY[pg_temp.id('ro')], NULL);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.aberto(_ficha text) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                  WHERE resolvido_em IS NULL AND client_ids @> ARRAY[pg_temp.id(_ficha)])
$f$;

-- 3. o grupo com órfão e ficha de outra loja: a revisão vê só a viva da loja e fecha
SELECT private.brizu_conciliacao_rever(pg_temp.id('orfao'));
SELECT pg_temp.confere(NOT pg_temp.aberto('p'), 'grupo com órfão e ficha de outra loja fecha');

-- retrato das fichas e dos grupos da loja, com o xmin de cada linha: qualquer
-- UPDATE (mesmo sem mudar valor) troca o xmin e muda o retrato
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT md5(coalesce((SELECT string_agg(c.xmin::text || ':' || to_jsonb(c)::text, '|' ORDER BY c.id)
                         FROM public.clients AS c WHERE c.shop_id = pg_temp.id('loja')), '')
          || '#' ||
          coalesce((SELECT string_agg(k.xmin::text || ':' || to_jsonb(k)::text, '|' ORDER BY k.id)
                      FROM public.clientes_telefone_conciliacao AS k WHERE k.shop_id = pg_temp.id('loja')), ''))
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.retrato() TO PUBLIC;

-- 4. leitura da tela
SELECT pg_temp.confere(pg_temp.le('profissional', pg_temp.id('loja')) LIKE '42501:%', 'profissional não lê');
SELECT pg_temp.confere(pg_temp.le('outra', pg_temp.id('loja')) LIKE '42501:%', 'dona de outra loja não lê');
SELECT pg_temp.confere(pg_temp.le('recepcao_b', pg_temp.id('loja')) LIKE '42501:%', 'recepção de outra loja não lê');
SELECT pg_temp.confere(pg_temp.tenta('profissional',
  format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja'))) = 'ok:0',
  'profissional não lê a tabela dos grupos');
SELECT pg_temp.confere(pg_temp.tenta('recepcao_b',
  format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja'))) = 'ok:0',
  'recepção de outra loja não lê a tabela dos grupos');
-- a tabela crua (client_ids pode ter id órfão ou de outra loja) segue só da
-- gestão: a recepção lê só pela função, que filtra (P2 do Codex na 3000)
SELECT pg_temp.confere(pg_temp.tenta('recepcao',
  format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja'))) = 'ok:0',
  'recepção não lê a tabela crua dos grupos');
SELECT pg_temp.confere(pg_temp.tenta('gerente',
  format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L AND resolvido_em IS NULL', pg_temp.id('loja'))) = 'ok:10',
  'gerente lê a tabela dos grupos da própria loja');
-- R032: a recepção lê os grupos da própria loja SEM rever nada
DO $$
DECLARE antes text := pg_temp.retrato(); r jsonb;
BEGIN
  r := pg_temp.le('recepcao', pg_temp.id('loja'))::jsonb;
  PERFORM pg_temp.confere(pg_temp.retrato() = antes,
    'a leitura da recepção não grava nada (fichas e grupos com o mesmo xmin)');
  -- sem a revisão, os 10 grupos abertos têm problema (ficha marcada ou número repetido)
  PERFORM pg_temp.confere(jsonb_array_length(r) = 10, 'recepção lê os 10 grupos abertos, veio ' || r::text);
  PERFORM pg_temp.confere(r::text LIKE '%11922220001%' AND r::text LIKE '%M Irmã%',
    'recepção vê as fichas do grupo de t com o telefone');
  PERFORM pg_temp.confere(NOT r::text LIKE '%' || pg_temp.id('q') || '%',
    'ficha de outra loja fica fora da leitura da recepção');
  PERFORM pg_temp.confere((SELECT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('z1'))
    AND pg_temp.aberto('y'), 'a leitura da recepção não tira marca nem fecha grupo');
END $$;
DO $$
DECLARE r jsonb := pg_temp.le('gerente', pg_temp.id('loja'))::jsonb; g jsonb;
BEGIN
  -- abrir a lista revê os grupos: o de x1 com y (sem número repetido) fecha e
  -- x1 fica no grupo com tw; z1 (marcada com um número só dela) perde a marca;
  -- m3 vai para um grupo com o3, a dona do número. Sobram 8 grupos abertos
  PERFORM pg_temp.confere(jsonb_array_length(r) = 8, 'gerente lê os 8 grupos abertos, veio ' || r::text);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r) AS x
                                       WHERE x->>'motivo' = 'troca_conflito')
    AND (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('z1'))
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r) AS x
                 WHERE (x->'fichas'->0->>'id')::uuid = pg_temp.id('o3')
                   AND (x->'fichas'->1->>'id')::uuid = pg_temp.id('m3')),
    'abrir a lista revê os grupos parados');
  SELECT x INTO g FROM jsonb_array_elements(r) AS x WHERE x->>'motivo' = 'duplicada'
     AND (x->'fichas'->0->>'id')::uuid = pg_temp.id('t');
  PERFORM pg_temp.confere(jsonb_array_length(g->'fichas') = 2
    AND g->'fichas'->0->>'telefone' = '11922220001'
    AND (g->'fichas'->0->>'titular')::boolean
    AND NOT (g->'fichas'->1->>'titular')::boolean
    AND (g->'fichas'->1->>'marcada')::boolean
    AND g->'fichas'->0->>'ultima_visita' IS NOT NULL,
    'grupo de t: telefone inteiro, titular, marcada e última visita: ' || g::text);
  PERFORM pg_temp.confere(NOT r::text LIKE '%' || pg_temp.id('q') || '%',
    'ficha de outra loja fica fora da leitura');
END $$;

-- 5. correção do telefone: recusas
SELECT pg_temp.confere(pg_temp.tenta('recepcao', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '11922220009')) LIKE '42501:sem_permissao%', 'recepção não corrige');
SELECT pg_temp.confere(pg_temp.tenta('outra', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '11922220009')) LIKE '42501:sem_permissao%', 'outra loja não corrige');
SELECT pg_temp.confere(pg_temp.tenta('dona_ro', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('ro'), '11922220012')) LIKE '42501:loja_somente_leitura%', 'loja em modo de leitura não corrige');
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '123')) LIKE '22023:telefone_invalido%', 'número inválido');
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '(11) 92222-0001')) LIKE '23505:telefone_ja_cadastrado%', 'mesmo número da marcada');
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '11922220005')) LIKE '23505:telefone_ja_cadastrado%', 'número de outra ficha');
SELECT pg_temp.confere(pg_temp.aberto('m'), 'recusas não fecham o grupo');

-- 6. correção do telefone: a gerente corrige a irmã; grava canônico, tira a marca, fecha com autor
SELECT pg_temp.confere(pg_temp.tenta('gerente', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('m'), '+55 (11) 92222-0009')) LIKE 'ok:%', 'gerente corrige a irmã');
SELECT pg_temp.confere(
  (SELECT phone = '11922220009' AND NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('m')),
  'irmã com o número canônico e sem a marca');
SELECT pg_temp.confere(
  (SELECT resolvido_em IS NOT NULL AND resolvido_por = pg_temp.id('gerente')
     FROM public.clientes_telefone_conciliacao WHERE client_ids @> ARRAY[pg_temp.id('m')]),
  'grupo de t fechado pela gerente');

-- 7. inválida corrigida: grupo 'invalido' fecha
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('inv'), '11922220010')) LIKE 'ok:%', 'dona corrige a inválida');
SELECT pg_temp.confere(NOT pg_temp.aberto('inv'), 'grupo da inválida fechado');

-- 8. UPDATE direto do telefone pela API também fecha o grupo
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'UPDATE public.clients SET phone = %L WHERE id = %L', '11922220013', pg_temp.id('b'))) = 'ok:1', 'dona troca o telefone direto');
SELECT pg_temp.confere(NOT pg_temp.aberto('b'), 'troca direta fecha o grupo');

-- 9. irmã apagada: sobra uma, o grupo fecha
DELETE FROM public.clients WHERE id = pg_temp.id('v');
SELECT pg_temp.confere(NOT pg_temp.aberto('u'), 'irmã apagada fecha o grupo');

-- 10. titular apagada: a primeira irmã viva vira titular e perde a marca; o grupo segue aberto
DELETE FROM public.clients WHERE id = pg_temp.id('tz');
SELECT pg_temp.confere(
  (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('s1'))
    AND (SELECT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('s2'))
    AND (SELECT titular_id = pg_temp.id('s1') AND resolvido_em IS NULL
           FROM public.clientes_telefone_conciliacao WHERE client_ids @> ARRAY[pg_temp.id('s2')]),
  's1 vira titular sem a marca, s2 segue marcada, grupo aberto');
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('s2'), '11922220014')) LIKE 'ok:%', 'dona corrige s2');
SELECT pg_temp.confere(NOT pg_temp.aberto('s2'), 'grupo de s1 e s2 fechado');

-- 11. titular apagada promove x1, e o outro grupo aberto de x1 é revisto e fecha
DELETE FROM public.clients WHERE id = pg_temp.id('tw');
SELECT pg_temp.confere(
  (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('x1'))
    AND (SELECT resolvido_em IS NULL FROM public.clientes_telefone_conciliacao
          WHERE motivo = 'duplicada' AND client_ids @> ARRAY[pg_temp.id('x2')]),
  'x1 promovido e o grupo de x1 e x2 segue aberto');
SELECT pg_temp.confere(
  (SELECT resolvido_em IS NOT NULL FROM public.clientes_telefone_conciliacao
    WHERE motivo = 'troca_conflito' AND client_ids @> ARRAY[pg_temp.id('y')]),
  'o outro grupo de x1 foi revisto e fechou');

-- 12. a dona troca o número da titular: o grupo fecha e a irmã, agora a única
--     com o número, perde a marca
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'UPDATE public.clients SET phone = %L WHERE id = %L', '11922220018', pg_temp.id('k1'))) = 'ok:1', 'dona troca o número da titular');
SELECT pg_temp.confere(NOT pg_temp.aberto('k2')
    AND (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('k2')),
  'grupo fechado e a irmã sem a marca');

-- 13. marcada com número que não é de mais ninguém: confirmar o próprio número tira a marca
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('z1'), '(11) 92222-0019')) LIKE 'ok:%', 'dona confirma o próprio número');
SELECT pg_temp.confere(NOT pg_temp.aberto('z1')
    AND (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('z1')),
  'confirmar o próprio número tira a marca e fecha o grupo');

-- 14. telefone nulo é inválido
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, NULL)', pg_temp.id('n'))) LIKE '22023:telefone_invalido%', 'telefone nulo');

-- 15. o grupo de m3 fecha, mas m3 segue marcada (o número é de o3): ganha um
--     grupo aberto novo com a dona do número, em vez de sumir da tela
SELECT private.brizu_conciliacao_rever(pg_temp.id('m3'));
SELECT pg_temp.confere(
  (SELECT resolvido_em IS NOT NULL FROM public.clientes_telefone_conciliacao
    WHERE motivo = 'troca_conflito' AND client_ids @> ARRAY[pg_temp.id('z3')])
    AND (SELECT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('m3'))
    AND EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                 WHERE resolvido_em IS NULL AND motivo = 'duplicada'
                   AND client_ids = ARRAY[pg_temp.id('o3'), pg_temp.id('m3')]
                   AND titular_id = pg_temp.id('o3')),
  'm3 sai do grupo velho para um grupo aberto com a dona do número');

-- 16 e 17. a anonimização da LGPD, na ordem da 20261124002620: tira a titular e
--     o id dos grupos, DEPOIS anonimiza a ficha (telefone vazio)
DO $$
DECLARE v_c uuid;
BEGIN
  -- como no começo: ficha antiga (inválida, marcada) sem passar pelos gatilhos
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (pg_temp.id('loja'), 'L1 Única', 'sem número', true) RETURNING id INTO v_c;
  INSERT INTO ids VALUES ('l1', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'L2 Titular', '11922220031') RETURNING id INTO v_c;
  INSERT INTO ids VALUES ('l2', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (pg_temp.id('loja'), 'L3 Irmã', '11922220031', true) RETURNING id INTO v_c;
  INSERT INTO ids VALUES ('l3', v_c);
  INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id) VALUES
    (pg_temp.id('loja'), 'invalido', ARRAY[pg_temp.id('l1')], NULL),
    (pg_temp.id('loja'), 'duplicada', ARRAY[pg_temp.id('l2'), pg_temp.id('l3')], pg_temp.id('l2'));
  SET LOCAL session_replication_role = origin;
END;
$$;
CREATE FUNCTION pg_temp.anonimiza(_ficha uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.clientes_telefone_conciliacao SET titular_id = NULL WHERE titular_id = _ficha;
  UPDATE public.clientes_telefone_conciliacao
     SET client_ids = array_remove(client_ids, _ficha) WHERE _ficha = ANY (client_ids);
  UPDATE public.clients SET name = 'Cliente removido', phone = '', anonimizada_em = now() WHERE id = _ficha;
END;
$$;
-- 16. a única ficha do grupo: a anonimização não estoura a regra do grupo, e o
--     grupo vazio fecha
SELECT pg_temp.anonimiza(pg_temp.id('l1'));
SELECT pg_temp.confere(
  (SELECT resolvido_em IS NOT NULL AND cardinality(client_ids) = 0
     FROM public.clientes_telefone_conciliacao
    WHERE motivo = 'invalido' AND titular_id IS NULL AND cardinality(client_ids) = 0
      AND shop_id = pg_temp.id('loja')),
  'anonimizar a única ficha do grupo fecha o grupo vazio');
-- 17. a titular é anonimizada: no fim da transação o grupo é revisto, a irmã
--     (agora a única com o número) perde a marca e nenhum grupo cita a titular
SELECT pg_temp.anonimiza(pg_temp.id('l2'));
SET CONSTRAINTS z_brizu_grupo_rever_conciliacao IMMEDIATE;
SELECT pg_temp.confere(NOT pg_temp.aberto('l3')
    AND (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('l3'))
    AND NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                     WHERE client_ids @> ARRAY[pg_temp.id('l2')]),
  'grupo da titular anonimizada revisto: a irmã perde a marca');
SET CONSTRAINTS z_brizu_grupo_rever_conciliacao DEFERRED;

-- 18. fichas antigas sem telefone (de antes da forma canônica) não contam como
--     o mesmo número
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'E1 Sem Número', '');
INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'E2 Sem Número', '');
SET LOCAL session_replication_role = origin;
INSERT INTO ids SELECT 'e' || row_number() OVER (ORDER BY name), id FROM public.clients
 WHERE shop_id = pg_temp.id('loja') AND name IN ('E1 Sem Número', 'E2 Sem Número');
INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
VALUES (pg_temp.id('loja'), 'troca_conflito', ARRAY[pg_temp.id('e1'), pg_temp.id('e2')], NULL);
SELECT private.brizu_conciliacao_rever(pg_temp.id('e1'));
SELECT pg_temp.confere(
  (SELECT resolvido_em IS NOT NULL FROM public.clientes_telefone_conciliacao
    WHERE client_ids = ARRAY[pg_temp.id('e1'), pg_temp.id('e2')]),
  'duas fichas sem telefone não são número repetido');

-- 19. ficha ligada à conta de um cliente: a gestão não troca o número (só o
--     titular, com código); confirmar o próprio número segue permitido
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (shop_id, name, phone, auth_user_id, telefone_em_conciliacao)
VALUES (pg_temp.id('loja'), 'W Com Conta', '11922220041', pg_temp.id('outra'), true);
SET LOCAL session_replication_role = origin;
INSERT INTO ids SELECT 'w', id FROM public.clients
 WHERE shop_id = pg_temp.id('loja') AND name = 'W Com Conta';
SELECT pg_temp.confere(pg_temp.tenta('gerente', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('w'), '11922220042'))
  LIKE '42501:telefone_de_ficha_com_conta_exige_codigo%', 'gerente não troca o telefone de ficha com conta');
SELECT pg_temp.confere(
  (SELECT phone FROM public.clients WHERE id = pg_temp.id('w')) = '11922220041',
  'o telefone da ficha com conta ficou como estava');
SELECT pg_temp.confere(pg_temp.tenta('gerente', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('w'), '(11) 92222-0041')) LIKE 'ok:%',
  'gerente confirma o próprio número da ficha com conta');
SELECT pg_temp.confere((SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('w')),
  'confirmar o próprio número tira a marca da ficha com conta');

-- 20 e 21: fichas
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES
  (pg_temp.id('loja'), 'M20 Marcada', '11922220051', true),
  (pg_temp.id('loja'), 'X20 Outra', '11922220052', false),
  (pg_temp.id('loja'), 'F20 Sem Marca', '11922220053', false),
  (pg_temp.id('loja'), 'T21 Titular', '11922220061', false),
  (pg_temp.id('loja'), 'S21 Irmã', '11922220061', true);
SET LOCAL session_replication_role = origin;
INSERT INTO ids SELECT lower(split_part(name, ' ', 1)), id FROM public.clients
 WHERE shop_id = pg_temp.id('loja')
   AND name IN ('M20 Marcada', 'X20 Outra', 'F20 Sem Marca', 'T21 Titular', 'S21 Irmã');
INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id) VALUES
  (pg_temp.id('loja'), 'troca_conflito', ARRAY[pg_temp.id('m20'), pg_temp.id('x20')], NULL),
  (pg_temp.id('loja'), 'duplicada', ARRAY[pg_temp.id('t21'), pg_temp.id('s21')], pg_temp.id('t21'));

-- 20. a gestão dá a F20 o número da marcada M20 (de outro grupo): M20 vai para
--     um grupo aberto com a nova dona, e o grupo velho dela fecha
SELECT pg_temp.confere(pg_temp.tenta('gerente', format(
  'SELECT public.brizu_ficha_corrigir_telefone(%L, %L)', pg_temp.id('f20'), '11922220051')) LIKE 'ok:%',
  'gerente dá a F20 o número da marcada');
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
           WHERE resolvido_em IS NULL AND motivo = 'duplicada'
             AND client_ids = ARRAY[pg_temp.id('f20'), pg_temp.id('m20')]
             AND titular_id = pg_temp.id('f20'))
    AND (SELECT resolvido_em IS NOT NULL FROM public.clientes_telefone_conciliacao
          WHERE client_ids = ARRAY[pg_temp.id('m20'), pg_temp.id('x20')]),
  'a marcada vai para um grupo aberto com a nova dona do número');

-- 21. a sessão não desliga a revisão: com o parâmetro forjado, trocar o
--     número da titular ainda fecha o grupo e tira a marca da irmã
SELECT pg_temp.confere(pg_temp.tenta('dona', format(
  'UPDATE public.clients SET phone = %L WHERE id = %L AND set_config(''brizu.revendo_conciliacao'', ''sim'', true) = ''sim''',
  '11922220062', pg_temp.id('t21'))) = 'ok:1', 'dona troca o número com o parâmetro forjado');
SELECT pg_temp.confere(NOT pg_temp.aberto('s21')
    AND (SELECT NOT telefone_em_conciliacao FROM public.clients WHERE id = pg_temp.id('s21')),
  'o parâmetro de sessão não pula a revisão');

-- 22. grupo que ficou aberto sem problema (como depois de uma ficha presa por
--     outra transação): abrir a lista o revê, e ele some dela
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES
  (pg_temp.id('loja'), 'G22 Uma', '11922220071', false),
  (pg_temp.id('loja'), 'H22 Outra', '11922220072', false);
SET LOCAL session_replication_role = origin;
INSERT INTO ids SELECT lower(split_part(name, ' ', 1)), id FROM public.clients
 WHERE shop_id = pg_temp.id('loja') AND name IN ('G22 Uma', 'H22 Outra');
INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
VALUES (pg_temp.id('loja'), 'troca_conflito', ARRAY[pg_temp.id('g22'), pg_temp.id('h22')], NULL);
DO $$
DECLARE antes text := pg_temp.retrato();
BEGIN
  PERFORM pg_temp.confere(pg_temp.le('recepcao', pg_temp.id('loja')) NOT LIKE '%G22 Uma%',
    'a recepção não vê o grupo parado sem problema');
  PERFORM pg_temp.confere(pg_temp.retrato() = antes AND pg_temp.aberto('g22'),
    'a leitura da recepção não fecha o grupo parado nem grava nada');
END $$;
SELECT pg_temp.confere(pg_temp.le('gerente', pg_temp.id('loja')) NOT LIKE '%G22 Uma%',
  'abrir a lista revê o grupo parado e ele não aparece');
SELECT pg_temp.confere(NOT pg_temp.aberto('g22'), 'o grupo parado fechou ao abrir a lista');

ROLLBACK;
