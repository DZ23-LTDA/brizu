-- Forma canônica do telefone da ficha (migração 20261124002390, F23 passo 1):
--   casos: a função canônica e a de validade, contra a MESMA lista do espelho
--     do servidor (tests/fixtures/telefones-canonicos.json; o teste
--     tests/unit/telefone-canonico-espelho.test.ts confere que as duas listas
--     são iguais);
--   estrutura: único por (loja, forma canônica), gatilhos novos, funções sem
--     prova removidas, conciliação só leitura para a gestão (a recepção, desde a 3000, só pela função);
--   migração: fichas antigas em formatos misturados são normalizadas, as
--     duplicadas NÃO são fundidas (titular pela ordem decidida, demais marcadas
--     com o telefone como estava), inválidas ficam e são listadas, nenhum
--     gatilho de clients dispara, nenhuma conta é ligada, repetir não duplica;
--   gatilho pela API (papel authenticated, a dona da loja): grava a forma
--     canônica, recusa número fora do padrão e duplicado em outro formato, a
--     marca de conciliação só o servidor grava, o mesmo número em outro formato
--     não é "troca de telefone";
--   agendamento (book_appointment_guest e book_appointment_whatsapp): acha a
--     ficha em qualquer formato; sem login, a de quem tem conta não recebe a reserva (3411)
--     em nenhum formato; ficha nova de conta logada sem prova do telefone
--     nasce sem e-mail.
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
-- roda um comando como alguém (JWT de verdade, papel authenticated);
-- devolve 'ok:<linhas>' ou '<SQLSTATE>:<mensagem>'
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    RESET ROLE;
    RETURN 'ok:' || v;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLSTATE || ':' || SQLERRM;
  END;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text),
  pg_temp.tenta(text, text) TO PUBLIC;

-- 1. casos (a mesma lista de tests/fixtures/telefones-canonicos.json)
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      -- casos:inicio
      ('11987654321', '11987654321', true),
      ('(11) 98765-4321', '11987654321', true),
      ('+55 11 98765-4321', '11987654321', true),
      ('5511987654321', '11987654321', true),
      ('+5511987654321', '11987654321', true),
      ('1133334444', '1133334444', true),
      ('551133334444', '1133334444', true),
      ('(55) 99999-1234', '55999991234', true),
      ('5555999991234', '55999991234', true),
      ('6133334444', '6133334444', true),
      ('01198765432', '01198765432', false),
      ('119876543', '119876543', false),
      ('11187654321', '11187654321', false),
      ('1193334444', '11993334444', true),
      ('6181234567', '61981234567', true),
      ('(61) 8123-4567', '61981234567', true),
      ('556181234567', '61981234567', true),
      ('6161234567', '61961234567', true),
      ('61981234567', '61981234567', true),
      ('61971234567', '61971234567', true),
      ('6171234567', '61971234567', true),
      ('(61) 7123-4567', '61971234567', true),
      ('556171234567', '61971234567', true),
      ('6151234567', '6151234567', true),
      ('6121234567', '6121234567', true),
      ('+1 618 123 4567', '16181234567', false),
      ('+1 415 555 2671', '14155552671', false),
      ('+7 999 123 4567', '79991234567', false),
      ('79991234567', '79991234567', true),
      ('5511', '5511', false),
      ('abc', NULL, false),
      ('', NULL, false)
      -- casos:fim
    ) AS t(entrada, nacional, valido)
  LOOP
    PERFORM pg_temp.confere(
      private.brizu_cadastro_fone_nacional(r.entrada) IS NOT DISTINCT FROM r.nacional,
      format('forma canônica de %L: %L (esperado %L)', r.entrada,
             private.brizu_cadastro_fone_nacional(r.entrada), r.nacional));
    PERFORM pg_temp.confere(
      private.brizu_fone_nacional_valido(r.entrada) = r.valido,
      format('validade de %L: %s (esperado %s)', r.entrada,
             private.brizu_fone_nacional_valido(r.entrada), r.valido));
  END LOOP;
  PERFORM pg_temp.confere(private.brizu_fone_nacional_valido(NULL) = false, 'nulo é válido');
END $$;

-- 2. estrutura
DO $$
DECLARE v_def text;
BEGIN
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clients'::regclass
       AND conname = 'clients_shop_id_phone_key'),
    'o único antigo (texto exato) continua');
  SELECT indexdef INTO v_def FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'clients_shop_fone_nacional_uniq';
  PERFORM pg_temp.confere(v_def ILIKE 'CREATE UNIQUE INDEX%(shop_id, private.brizu_cadastro_fone_nacional(phone))%WHERE (NOT telefone_em_conciliacao)%',
    'único pela forma canônica ausente ou diferente: ' || coalesce(v_def, 'nenhum'));
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indrelid = 'public.clients'::regclass AND i.indisunique AND NOT i.indisprimary
       AND i.indexprs IS NULL
       AND i.indkey::int2[] @> ARRAY[(SELECT attnum FROM pg_attribute
                                       WHERE attrelid = 'public.clients'::regclass AND attname = 'phone')]),
    'há outro único pelo texto do telefone');
  PERFORM pg_temp.confere((
    SELECT count(*) FROM pg_trigger t
     WHERE t.tgrelid = 'public.clients'::regclass AND NOT t.tgisinternal
       AND t.tgname IN ('a00_brizu_ficha_conciliacao_so_servidor', 'a01_brizu_ficha_fone_canonico')
       AND t.tgenabled = 'O') = 2, 'gatilhos novos ausentes ou desligados');
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.clients'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'O'),
    'há gatilho de clients desligado');
  PERFORM pg_temp.confere((
    SELECT count(*) FROM pg_trigger t
     WHERE t.tgrelid = 'public.clients'::regclass AND NOT t.tgisinternal) >= 14,
    'gatilhos de clients a menos que os 12 de antes mais os 2 novos');
  PERFORM pg_temp.confere(
    (SELECT prosecdef FROM pg_proc WHERE oid = 'private.brizu_ficha_fone_canonico()'::regprocedure)
    AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'private.brizu_ficha_conciliacao_so_servidor()'::regprocedure),
    'a01 deveria ser SECURITY DEFINER e a00 SECURITY INVOKER');
  PERFORM pg_temp.confere(
    to_regprocedure('public.upsert_public_booking_client(uuid,text,text,text)') IS NULL
    AND to_regprocedure('public.link_clients_to_auth_user(uuid,text,text)') IS NULL
    AND to_regprocedure('public.link_current_auth_user_clients()') IS NULL
    AND to_regprocedure('public.link_my_client_records()') IS NULL,
    'função de ligação sem prova ainda existe');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('authenticated', 'private.brizu_f23_normalizar_fichas()', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'private.brizu_f23_normalizar_fichas()', 'EXECUTE'),
    'a normalização é executável pela API');
  PERFORM pg_temp.confere(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.clientes_telefone_conciliacao'::regclass)
    AND has_table_privilege('authenticated', 'public.clientes_telefone_conciliacao', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.clientes_telefone_conciliacao', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.clientes_telefone_conciliacao', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.clientes_telefone_conciliacao', 'DELETE')
    AND NOT has_table_privilege('anon', 'public.clientes_telefone_conciliacao', 'SELECT'),
    'conciliação: privilégios errados');
END $$;

-- 3. montagem: loja própria, a dona, duas contas e fichas ANTIGAS em formatos
-- misturados, gravadas como antes da migração: com o único ANTIGO por texto
-- (shop_id, phone), sem o único novo e sem os gatilhos. O caso D é o que
-- derrubava a migração: a titular "+55 (11) 91111-0001" vira "11911110001",
-- texto de uma irmã (achado CRÍTICO do DeepSeek, rodada 1). O único novo é
-- recriado depois da normalização.
DROP INDEX public.clients_shop_fone_nacional_uniq;
ALTER TABLE public.clients ADD CONSTRAINT clients_shop_id_phone_key UNIQUE (shop_id, phone);
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_x uuid := gen_random_uuid(); v_y uuid := gen_random_uuid();
  v_loja uuid; v_prof uuid; v_serv uuid; v_c uuid;
  v_ini timestamptz := date_trunc('hour', now()) + interval '6 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-fone-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_x, v_y]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Telefone', 'prova-telefone-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof Prova', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO ids VALUES ('dona', v_dona), ('x', v_x), ('y', v_y), ('loja', v_loja);

  -- grupo D: a ficha com conta é a titular (mesmo sendo a mais nova)
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja, 'D Sem Conta Velha', '11911110001', now() - interval '3 days') RETURNING id INTO v_c; INSERT INTO ids VALUES ('d2', v_c);
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja, 'D Formato 55', '5511911110001', now() - interval '2 days') RETURNING id INTO v_c; INSERT INTO ids VALUES ('d3', v_c);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'D Com Conta', '+55 (11) 91111-0001', v_x, now() - interval '1 day') RETURNING id INTO v_c; INSERT INTO ids VALUES ('d1', v_c);
  -- grupo E: sem conta; a titular é a com mais agendamentos
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja, 'E Velha', '11911110002', now() - interval '3 days') RETURNING id INTO v_c; INSERT INTO ids VALUES ('e1', v_c);
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja, 'E Com Agendamento', '(11) 91111-0002', now() - interval '1 day') RETURNING id INTO v_c; INSERT INTO ids VALUES ('e2', v_c);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c, v_ini, v_ini + interval '30 minutes', 'confirmed', 50);
  -- única em formato antigo, já normal, fora do padrão, e uma de outra conta
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'S Antiga', '+55 11 91111-0003') RETURNING id INTO v_c; INSERT INTO ids VALUES ('s', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'N Normal', '11911110004') RETURNING id INTO v_c; INSERT INTO ids VALUES ('n', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'I Estrangeira', '+1 415 555 2671') RETURNING id INTO v_c; INSERT INTO ids VALUES ('i', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'X Sem Digito', 'não informado') RETURNING id INTO v_c; INSERT INTO ids VALUES ('x0', v_c);
  -- estrangeira "+7" ao lado da brasileira DDD 79 de MESMOS dígitos: nunca se
  -- fundem nem se marcam juntas (achado ALTO do Codex, rodada 2)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'R7 Estrangeira', '+7 991 111 0009') RETURNING id INTO v_c; INSERT INTO ids VALUES ('r7', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'B79 Brasileira', '79911110009') RETURNING id INTO v_c; INSERT INTO ids VALUES ('b79', v_c);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Y Com Conta', '11911110008', v_y) RETURNING id INTO v_c; INSERT INTO ids VALUES ('yc', v_c);
  UPDATE public.clients SET updated_at = now() - interval '1 day' WHERE shop_id = v_loja;
  SET LOCAL session_replication_role = origin;
END $$;

-- a normalização da migração (o mesmo código), duas vezes
SELECT private.brizu_f23_normalizar_fichas();
SELECT private.brizu_f23_normalizar_fichas();
-- o único da migração tem de se criar sobre o resultado
CREATE UNIQUE INDEX clients_shop_fone_nacional_uniq
  ON public.clients (shop_id, private.brizu_cadastro_fone_nacional(phone))
  WHERE NOT telefone_em_conciliacao;

DO $$
DECLARE r record;
BEGIN
  -- titulares e únicas: forma canônica; marcadas: o telefone como estava
  FOR r IN SELECT * FROM (VALUES
      ('d1', '11911110001', false), ('d2', '11911110001', true), ('d3', '5511911110001', true),
      ('e2', '11911110002', false), ('e1', '11911110002', true),
      ('s', '11911110003', false), ('n', '11911110004', false),
      ('i', '+1 415 555 2671', true), ('yc', '11911110008', false),
      ('x0', 'não informado', true),
      ('r7', '+7 991 111 0009', true), ('b79', '79911110009', false)) AS t(nome, fone, marcada)
  LOOP
    PERFORM pg_temp.confere((SELECT phone = r.fone AND telefone_em_conciliacao = r.marcada
                               FROM public.clients WHERE id = pg_temp.id(r.nome)),
      format('ficha %s depois da migração: telefone ou marca inesperados', r.nome));
  END LOOP;
  -- nada fundido nem apagado
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clients WHERE shop_id = pg_temp.id('loja')) = 12,
    'a migração apagou ou fundiu ficha');
  -- o único antigo por texto saiu junto com a normalização
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clients'::regclass
       AND conname = 'clients_shop_id_phone_key'),
    'a normalização deixou o único antigo por texto');
  -- nenhuma conta ligada ou trocada
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clients
                            WHERE shop_id = pg_temp.id('loja') AND auth_user_id IS NOT NULL) = 2
    AND (SELECT auth_user_id FROM public.clients WHERE id = pg_temp.id('d1')) = pg_temp.id('x'),
    'a migração ligou ou trocou conta');
  -- carimbo só nas normalizadas
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clients
                            WHERE shop_id = pg_temp.id('loja') AND updated_at > now() - interval '1 hour') = 3,
    'updated_at carimbado fora das três normalizadas (d1, e2, s)');
  -- cópia para o rollback: o telefone de antes das três normalizadas, só delas
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_f23_telefone_antes a
                             JOIN public.clients c ON c.id = a.client_id
                            WHERE c.shop_id = pg_temp.id('loja')) = 3
    AND (SELECT phone_antes FROM private.brizu_f23_telefone_antes WHERE client_id = pg_temp.id('d1')) = '+55 (11) 91111-0001'
    AND (SELECT phone_antes FROM private.brizu_f23_telefone_antes WHERE client_id = pg_temp.id('s')) = '+55 11 91111-0003',
    'a cópia do telefone de antes (rollback) não guardou exatamente as normalizadas');
  PERFORM pg_temp.confere(
    NOT has_table_privilege('authenticated', 'private.brizu_f23_telefone_antes', 'SELECT')
    AND NOT has_table_privilege('service_role', 'private.brizu_f23_telefone_antes', 'SELECT'),
    'a cópia dos telefones de antes é legível pela API');
  -- conciliação: um registro por grupo e um por inválida, mesmo rodando duas vezes
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clientes_telefone_conciliacao
                            WHERE shop_id = pg_temp.id('loja') AND motivo = 'duplicada') = 2,
    'grupos duplicados registrados errado (repetir não pode duplicar)');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                            WHERE shop_id = pg_temp.id('loja') AND motivo = 'duplicada'
                              AND titular_id = pg_temp.id('d1')
                              AND client_ids @> ARRAY[pg_temp.id('d1'), pg_temp.id('d2'), pg_temp.id('d3')]
                              AND cardinality(client_ids) = 3),
    'grupo D: titular deveria ser a ficha com conta');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                            WHERE shop_id = pg_temp.id('loja') AND motivo = 'duplicada'
                              AND titular_id = pg_temp.id('e2') AND cardinality(client_ids) = 2),
    'grupo E: titular deveria ser a com mais agendamentos');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clientes_telefone_conciliacao
                            WHERE shop_id = pg_temp.id('loja') AND motivo = 'invalido'
                              AND client_ids = ARRAY[pg_temp.id('i')]) = 1
    AND (SELECT count(*) FROM public.clientes_telefone_conciliacao
          WHERE shop_id = pg_temp.id('loja') AND motivo = 'invalido'
            AND client_ids = ARRAY[pg_temp.id('x0')]) = 1
    AND (SELECT count(*) FROM public.clientes_telefone_conciliacao
          WHERE shop_id = pg_temp.id('loja') AND motivo = 'invalido'
            AND client_ids = ARRAY[pg_temp.id('r7')] AND titular_id IS NULL) = 1
    -- a estrangeira nunca entra em grupo com a brasileira de mesmos dígitos
    AND NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                     WHERE shop_id = pg_temp.id('loja') AND motivo = 'duplicada'
                       AND client_ids && ARRAY[pg_temp.id('r7'), pg_temp.id('b79')]),
    'a ficha fora do padrão não foi listada (ou foi duas vezes)');
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.clients'::regclass
       AND NOT t.tgisinternal AND t.tgenabled <> 'O'),
    'a normalização deixou gatilho de clients desligado');
END $$;

-- a gestão da loja lê a conciliação; outra conta não
DO $$
DECLARE v text;
BEGIN
  v := pg_temp.tenta('dona', format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja')));
  PERFORM pg_temp.confere(v = 'ok:5', 'a dona não lê a conciliação da loja: ' || v);
  v := pg_temp.tenta('y', format('SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja')));
  PERFORM pg_temp.confere(v = 'ok:0', 'outra conta lê a conciliação da loja: ' || v);
  v := pg_temp.tenta('dona', format('DELETE FROM public.clientes_telefone_conciliacao WHERE shop_id = %L', pg_temp.id('loja')));
  PERFORM pg_temp.confere(v LIKE '42501:%', 'a dona apaga a conciliação pela API: ' || v);
END $$;

-- 4. o gatilho pela API (a dona da loja, papel authenticated)
DO $$
DECLARE v text; v_loja uuid := pg_temp.id('loja');
BEGIN
  v := pg_temp.tenta('dona', format(
    'INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, %L, %L)', v_loja, 'Nova', '+55 (11) 91111-0005'));
  PERFORM pg_temp.confere(v = 'ok:1', 'a equipe não criou ficha: ' || v);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja AND name = 'Nova' AND phone = '11911110005'),
    'ficha nova não ficou na forma canônica');

  v := pg_temp.tenta('dona', format(
    'INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, %L, %L)', v_loja, 'Repetida', '5511911110005'));
  PERFORM pg_temp.confere(v LIKE '23505:%', 'o mesmo número em outro formato virou outra ficha: ' || v);

  v := pg_temp.tenta('dona', format(
    'INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, %L, %L)', v_loja, 'Gringa', '+1 415 555 2671'));
  PERFORM pg_temp.confere(v LIKE '22023:telefone_invalido%', 'ficha nova fora do padrão foi aceita: ' || v);
  -- "+" com DDI estrangeiro de 11 dígitos não vira DDD 79
  v := pg_temp.tenta('dona', format(
    'INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, %L, %L)', v_loja, 'Russa', '+7 999 123 4567'));
  PERFORM pg_temp.confere(v LIKE '22023:telefone_invalido%', 'estrangeiro "+7" virou número do Brasil: ' || v);

  v := pg_temp.tenta('dona', format(
    'INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES (%L, %L, %L, true)',
    v_loja, 'Marcada', '11911110009'));
  PERFORM pg_temp.confere(v LIKE '42501:%', 'a API criou ficha marcada para conciliação: ' || v);

  v := pg_temp.tenta('dona', format(
    'UPDATE public.clients SET telefone_em_conciliacao = false WHERE id = %L', pg_temp.id('d2')));
  PERFORM pg_temp.confere(v LIKE '42501:%', 'a API desmarcou a conciliação: ' || v);

  -- o mesmo número em outro formato não é troca (ficha com conta: sem 'exige_codigo')
  v := pg_temp.tenta('dona', format(
    'UPDATE public.clients SET phone = %L WHERE id = %L', '+55 11 91111-0001', pg_temp.id('d1')));
  PERFORM pg_temp.confere(v = 'ok:1', 'reformatar o número da ficha com conta foi recusado: ' || v);
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = pg_temp.id('d1')) = '11911110001',
    'reformatar mudou o que estava gravado');

  -- na ficha marcada, o mesmo número em outro formato também não muda nada
  -- (nem o telefone gravado nem a marca: senão ela bateria no único da titular)
  v := pg_temp.tenta('dona', format(
    'UPDATE public.clients SET phone = %L WHERE id = %L', '+55 11 91111-0001', pg_temp.id('d3')));
  PERFORM pg_temp.confere(v = 'ok:1' AND (SELECT phone = '5511911110001' AND telefone_em_conciliacao
                                            FROM public.clients WHERE id = pg_temp.id('d3')),
    'reformatar o número da ficha marcada mudou o telefone ou a marca: ' || v);
  -- ficha marcada continua editável no nome, com o telefone antigo
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET name = %L WHERE id = %L', 'D3 Renomeada', pg_temp.id('d3')));
  PERFORM pg_temp.confere(v = 'ok:1' AND (SELECT phone FROM public.clients WHERE id = pg_temp.id('d3')) = '5511911110001',
    'ficha marcada não aceitou o nome ou perdeu o telefone: ' || v);
  -- ficha fora do padrão continua editável no nome
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET name = %L WHERE id = %L', 'I Renomeada', pg_temp.id('i')));
  PERFORM pg_temp.confere(v = 'ok:1', 'ficha antiga fora do padrão não aceitou o nome: ' || v);

  -- número NOVO na marcada: forma canônica e sai da conciliação
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '(11) 91111-0006', pg_temp.id('e1')));
  PERFORM pg_temp.confere(v = 'ok:1' AND (SELECT phone = '11911110006' AND NOT telefone_em_conciliacao
                                            FROM public.clients WHERE id = pg_temp.id('e1')),
    'número novo na ficha marcada: ' || v);
  -- número novo que já é de outra ficha: recusado
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '5511911110004', pg_temp.id('e1')));
  PERFORM pg_temp.confere(v LIKE '23505:%', 'número de outra ficha aceito na troca: ' || v);
  -- número novo fora do padrão: recusado
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '011911110004', pg_temp.id('n')));
  PERFORM pg_temp.confere(v LIKE '22023:%', 'troca para número fora do padrão aceita: ' || v);
  -- troca de PAÍS com os mesmos dígitos não é "o mesmo número" (achado MÉDIO do
  -- Codex, rodada 3): estrangeira "+7 991 111 0009" -> "79911110009" vira o
  -- número brasileiro, que já é da b79 (recusado pelo único); brasileira ->
  -- "+7 …" é estrangeiro (recusado pela validação)
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '79911110009', pg_temp.id('r7')));
  PERFORM pg_temp.confere(v LIKE '23505:%', 'estrangeira trocada para o brasileiro de mesmos dígitos não foi conferida: ' || v);
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '+7 991 111 0009', pg_temp.id('b79')));
  PERFORM pg_temp.confere(v LIKE '22023:%' AND (SELECT phone FROM public.clients WHERE id = pg_temp.id('b79')) = '79911110009',
    'brasileira trocada para estrangeiro de mesmos dígitos foi aceita: ' || v);
  -- a estrangeira trocada para um brasileiro LIVRE vira número do Brasil e sai da conciliação
  v := pg_temp.tenta('dona', format('UPDATE public.clients SET phone = %L WHERE id = %L', '79911110019', pg_temp.id('r7')));
  PERFORM pg_temp.confere(v = 'ok:1' AND (SELECT phone = '79911110019' AND NOT telefone_em_conciliacao
                                            FROM public.clients WHERE id = pg_temp.id('r7')),
    'estrangeira corrigida para número do Brasil não ficou valendo: ' || v);
END $$;

-- 5. agendamento: numa loja pronta do banco de teste, no primeiro horário livre
DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int;
  v_ini timestamptz; v_fim timestamptz; v_r record; v_c uuid; v_conv uuid;
  v_x uuid := pg_temp.id('x'); v_y uuid := pg_temp.id('y'); v_z uuid; v_antes bigint;
BEGIN
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes
    INTO v_loja, v_prof, v_serv, v_dur
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id)
   ORDER BY s.created_at
   LIMIT 1;
  PERFORM pg_temp.confere(v_loja IS NOT NULL, 'sem loja pronta para agendar no banco de teste');

  -- fichas antigas, gravadas como antes (sem o gatilho)
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja
     AND private.brizu_cadastro_fone_nacional(phone) IN
         ('11911119001', '11911119002', '11911119003', '11911119005', '11911119006', '11911119007');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'G1 Antiga', '5511911119001') RETURNING id INTO v_c; INSERT INTO ids VALUES ('g1', v_c);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'G2 Normal', '11911119002') RETURNING id INTO v_c; INSERT INTO ids VALUES ('g2', v_c);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'G3 Com Conta', '5511911119003', v_x) RETURNING id INTO v_c; INSERT INTO ids VALUES ('g3', v_c);
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'G7 Com Conta', '+5511911119007', v_y) RETURNING id INTO v_c; INSERT INTO ids VALUES ('g7', v_c);
  SET LOCAL session_replication_role = origin;

  -- G1: ficha "55…" e pedido nacional -> a mesma ficha
  FOR v_ini IN
    SELECT g FROM generate_series(
      date_trunc('day', now() + interval '40 days') + interval '9 hours',
      date_trunc('day', now() + interval '43 days') + interval '17 hours',
      interval '15 minutes') g
  LOOP
    v_fim := v_ini + make_interval(mins => v_dur);
    SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_fim, 'Outro Nome', '11911119001', NULL, NULL,
      'prova-fone-1-' || md5(random()::text), NULL);
    EXIT WHEN v_r.ok;
    PERFORM pg_temp.confere(v_r.error IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar'),
      'G1: erro inesperado ' || v_r.error);
  END LOOP;
  PERFORM pg_temp.confere(coalesce(v_r.ok, false), 'G1: nenhum horário livre');
  PERFORM pg_temp.confere(v_r.client_id = pg_temp.id('g1'), 'G1: ficha "55…" não reconhecida pelo pedido nacional');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G2: ficha nacional e pedido "+55 …" -> a mesma ficha
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Outro Nome', '+55 (11) 91111-9002', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('g2'), 'G2: ficha nacional não reconhecida pelo pedido "+55": ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G3: ficha com conta gravada "55…"; pedido nacional sem login -> ficha a conferir
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Intruso', '11911119003', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT telefone_em_conciliacao AND auth_user_id IS NULL
                                        FROM public.clients WHERE id = v_r.client_id),
    'G3: trocar o formato entregou a ficha com conta: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  -- G3b: o inverso, pedido "+55" com a conta certa logada -> a ficha da conta
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Titular X', '+55 11 91111-9003', NULL, NULL, NULL, v_x);
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('g3'), 'G3b: a conta logada não achou a própria ficha em outro formato: ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G4: fora do padrão -> recusa
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Gringo', '+1 415 555 2671', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'guest_phone_invalid', 'G4: telefone fora do padrão aceito: ' || coalesce(v_r.error, 'ok'));

  -- G5: conta logada (sem telefone provado), número novo -> ficha sem conta e SEM e-mail
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Logado', '(11) 91111-9005', 'logado@teste.invalid', NULL, NULL, v_y);
  PERFORM pg_temp.confere(v_r.ok, 'G5: ' || coalesce(v_r.error, ''));
  PERFORM pg_temp.confere((SELECT phone = '11911119005' AND email IS NULL AND auth_user_id IS NULL
                             FROM public.clients WHERE id = v_r.client_id),
    'G5: ficha nova de conta logada sem prova do telefone ficou com e-mail, conta ou fora da forma canônica');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G6: sem login, número novo -> ficha com o e-mail digitado
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Visitante', '+55 11 91111-9006', 'visitante@teste.invalid', NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT phone = '11911119006' AND email = 'visitante@teste.invalid'
                                        FROM public.clients WHERE id = v_r.client_id),
    'G6: ficha nova sem login perdeu o e-mail ou a forma canônica: ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G7: WhatsApp, conversa do remetente "55…", ficha com conta "+55…", pedido nacional -> a ficha
  DELETE FROM public.whatsapp_conversations WHERE shop_id = v_loja AND phone = '5511911119007';
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '5511911119007') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'prova-fone-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '11911119007', v_conv::text);
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('g7'),
    'G7: a conversa do remetente não achou a ficha em outro formato: ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  -- G7b: conversa de OUTRO número -> ficha a conferir
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '11911119003', v_conv::text);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT telefone_em_conciliacao AND auth_user_id IS NULL
                                        FROM public.clients WHERE id = v_r.client_id),
    'G7b: conversa de outro número agendou na ficha com conta: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  -- G8: remetente ESTRANGEIRO de 11 dígitos com DDI (+7 991 111 9008) não prova a
  -- ficha brasileira DDD 79 de mesmos dígitos (achado ALTO do DeepSeek, rodada 1)
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja AND private.brizu_cadastro_fone_nacional(phone) = '79911119008';
  v_z := gen_random_uuid();
  INSERT INTO auth.users (id, email) VALUES (v_z, 'prova-fone-' || v_z || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'G8 Com Conta DDD 79', '79911119008', v_z);
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.whatsapp_conversations WHERE shop_id = v_loja AND phone = '79911119008';
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '79911119008') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'prova-fone-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Estrangeiro', '79911119008', v_conv::text);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT telefone_em_conciliacao AND auth_user_id IS NULL
                                        FROM public.clients WHERE id = v_r.client_id),
    'G8: remetente estrangeiro provou a ficha brasileira de mesmos dígitos: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  -- G9: ficha ANTIGA estrangeira "+7 991 111 9009" com conta (como a migração a
  -- deixa: marcada) não bloqueia o brasileiro "79911119009" de mesmos dígitos
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja AND private.brizu_cadastro_fone_nacional(phone) = '79911119009';
  v_z := gen_random_uuid();
  INSERT INTO auth.users (id, email) VALUES (v_z, 'prova-fone-' || v_z || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, telefone_em_conciliacao)
  VALUES (v_loja, 'G9 Estrangeira Com Conta', '+7 991 111 9009', v_z, true);
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Brasileiro DDD 79', '79911119009', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT phone = '79911119009' AND auth_user_id IS NULL
                                        FROM public.clients WHERE id = v_r.client_id),
    'G9: a ficha estrangeira bloqueou ou tomou o brasileiro de mesmos dígitos: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- G10: AMBIGUIDADE (decisão do orquestrador): conversa "5579911119010" (55
  -- posto por tamanho na entrada antiga?) e, na loja, a ficha estrangeira
  -- "+7 991 111 9010" ao lado da brasileira com conta "79911119010". Não prova.
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja AND regexp_replace(phone, '[^0-9]', '', 'g') IN ('79911119010', '79911119010');
  v_z := gen_random_uuid();
  INSERT INTO auth.users (id, email) VALUES (v_z, 'prova-fone-' || v_z || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'G10 Brasileira Com Conta', '79911119010', v_z)
  RETURNING id INTO v_c; INSERT INTO ids VALUES ('g10', v_c);
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (v_loja, 'G10 Estrangeira', '+7 991 111 9010', true) RETURNING id INTO v_c; INSERT INTO ids VALUES ('g10e', v_c);
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.whatsapp_conversations WHERE shop_id = v_loja AND phone = '5579911119010';
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '5579911119010') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'prova-fone-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '79911119010', v_conv::text);
  -- na dúvida, falha fechada: recusa própria, nada agendado, conversa para a equipe
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo'
    AND (SELECT human_requested FROM public.whatsapp_conversations WHERE id = v_conv),
    'G10: conversa ambígua com ficha estrangeira não foi recusada para a equipe: ' || coalesce(v_r.error, 'ok'));
  UPDATE public.whatsapp_conversations SET human_requested = false, human_requested_at = NULL WHERE id = v_conv;

  -- G11 e G12 (achado ALTO do Codex, rodada 5): ambíguo com ficha brasileira SEM
  -- conta, e sem ficha brasileira nenhuma: nem agendamento nem ficha criados
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja
     AND regexp_replace(phone, '[^0-9]', '', 'g') IN ('79911119011', '79911119012');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'G11 Brasileira Sem Conta', '79911119011');
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao) VALUES
    (v_loja, 'G11 Estrangeira', '+7 991 111 9011', true),
    (v_loja, 'G12 Estrangeira', '+7 991 111 9012', true);
  SET LOCAL session_replication_role = origin;
  v_antes := (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja);
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '79911119011', v_conv::text);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo'
    AND (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) = v_antes
    AND (SELECT count(*) FROM public.clients WHERE shop_id = v_loja
          AND regexp_replace(phone, '[^0-9]', '', 'g') = '79911119011') = 2,
    'G11: ambíguo com ficha brasileira sem conta agendou ou mexeu em ficha: ' || coalesce(v_r.error, 'ok'));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '79911119012', v_conv::text);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo'
    AND (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) = v_antes
    AND (SELECT count(*) FROM public.clients WHERE shop_id = v_loja
          AND regexp_replace(phone, '[^0-9]', '', 'g') = '79911119012') = 1,
    'G12: ambíguo sem ficha brasileira criou ficha ou agendou: ' || coalesce(v_r.error, 'ok'));
  -- G13 (achado ALTO do DeepSeek, rodada 7): conversa que não existe (ou de
  -- outra loja) não fica marcada; a recusa diz isso, para ninguém prometer a equipe
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '79911119012', gen_random_uuid()::text);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo_sem_conversa'
    AND (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) = v_antes
    AND (SELECT count(*) FROM public.clients WHERE shop_id = v_loja
          AND regexp_replace(phone, '[^0-9]', '', 'g') = '79911119012') = 1,
    'G13: ambíguo com conversa inexistente não foi recusado como sem conversa: ' || coalesce(v_r.error, 'ok'));
  UPDATE public.whatsapp_conversations SET human_requested = false, human_requested_at = NULL WHERE id = v_conv;
  PERFORM pg_temp.confere((SELECT motivo = 'ambiguo_com_ficha_estrangeira' AND client_id IS NULL
                             FROM public.brizu_ficha_pelo_whatsapp(v_loja, '5579911119010')),
    'G10: a regra do app ligou a conversa ambígua a uma ficha');
  -- sem a ficha estrangeira, a mesma conversa prova e liga normalmente
  DELETE FROM public.clients WHERE id = pg_temp.id('g10e');
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', '79911119010', v_conv::text);
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('g10'),
    'G10b: sem a ficha estrangeira, a conversa não provou: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  PERFORM pg_temp.confere((SELECT client_id = pg_temp.id('g10') AND motivo IS NULL AND nacional = '79911119010'
                             FROM public.brizu_ficha_pelo_whatsapp(v_loja, '5579911119010')),
    'G10b: a regra do app não achou a ficha sem ambiguidade');

  -- a regra do app: remetente estrangeiro (sem 55) e número do Brasil sem ficha
  PERFORM pg_temp.confere((SELECT motivo = 'remetente_fora_do_padrao' AND client_id IS NULL AND nacional IS NULL
                             FROM public.brizu_ficha_pelo_whatsapp(v_loja, '79911119010')),
    'regra do app: remetente sem 55 virou ficha');
  PERFORM pg_temp.confere((SELECT motivo = 'sem_ficha' AND client_id IS NULL AND nacional = '11900099887'
                             FROM public.brizu_ficha_pelo_whatsapp(v_loja, '+55 11 90009-9887')),
    'regra do app: número do Brasil sem ficha não devolveu sem_ficha com o nacional');
  PERFORM pg_temp.confere((SELECT client_id = pg_temp.id('g2')
                             FROM public.brizu_ficha_pelo_whatsapp(v_loja, '5511911119002')),
    'regra do app: não achou a ficha gravada na forma canônica');
END $$;

-- 6. a regra do app: só o servidor executa; busca e ambiguidade com índice
DO $$
DECLARE r record; v_plano text := '';
BEGIN
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_ficha_pelo_whatsapp(uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_ficha_pelo_whatsapp(uuid, text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brizu_ficha_pelo_whatsapp(uuid, text)', 'EXECUTE'),
    'brizu_ficha_pelo_whatsapp: só service_role deveria executar');
  -- a API como authenticated é recusada de verdade
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.brizu_ficha_pelo_whatsapp(pg_temp.id('loja'), '5511911110001');
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: authenticated executou brizu_ficha_pelo_whatsapp';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  -- com varredura desligada, as duas consultas da regra têm de achar índice
  SET LOCAL enable_seqscan = off;
  FOR r IN EXECUTE format(
    'EXPLAIN SELECT c.id FROM public.clients c WHERE c.shop_id = %L '
    'AND private.brizu_cadastro_fone_nacional(c.phone) = %L AND NOT c.telefone_em_conciliacao',
    pg_temp.id('loja'), '11911110001')
  LOOP v_plano := v_plano || r."QUERY PLAN" || E'\n'; END LOOP;
  FOR r IN EXECUTE format(
    'EXPLAIN SELECT 1 FROM public.clients c WHERE c.shop_id = %L AND c.telefone_em_conciliacao '
    'AND NOT private.brizu_fone_nacional_valido(c.phone) AND regexp_replace(c.phone, %L, %L, %L) = %L',
    pg_temp.id('loja'), '[^0-9]', '', 'g', '79911110009')
  LOOP v_plano := v_plano || r."QUERY PLAN" || E'\n'; END LOOP;
  RESET enable_seqscan;
  PERFORM pg_temp.confere(v_plano NOT LIKE '%Seq Scan on clients%',
    'a regra do app varre a tabela de fichas: ' || v_plano);
END $$;

DO $$ BEGIN RAISE NOTICE 'ok: telefone canônico — casos iguais ao espelho; único pela forma canônica; migração normaliza sem fundir, sem ligar conta e sem disparar gatilho; API grava a forma canônica e recusa fora do padrão e duplicado; conciliação só pelo servidor; agendamento acha a ficha em qualquer formato, não contorna phone_linked_to_account e não põe e-mail na ficha de número sem prova'; END $$;

ROLLBACK;
