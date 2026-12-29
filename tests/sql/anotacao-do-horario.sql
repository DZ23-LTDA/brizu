-- A anotação do horário não sai pela API (20261124003460, e 20261124003514, roteiro item 1.200).
--   1. ATAQUE: ninguém com login lê appointments.notes, nem filtrando ou ordenando por ela, nem com *;
--      (check_in_token também não: tests/sql/codigo-do-checkin.sql, 20261124003580);
--   2. as OUTRAS colunas continuam lendo, uma a uma, para quem a política libera;
--   3. coluna nova sem GRANT é acusada;
--   4. a observação da fila de espera não sai pela tabela, e pela visão fila_de_espera só chega à equipe do estabelecimento
--      (cliente e profissional: nada; suporte: tests/sql/sessao-de-suporte.sql), e a equipe segue gravando (20261124003514);
--   5. o servidor segue lendo a anotação;
--   6. com o Realtime carregado (tests/sql/sessao-revogada-realtime-trava.sh), a mudança do horário chega ao
--      cliente, à equipe e ao profissional, sem a anotação.
-- Roda como supabase_admin numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
SELECT (to_regclass('realtime.subscription') IS NOT NULL) AS com_realtime \gset
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'),
  ('cliente'), ('estranho'), ('dona_de_outro'), ('super_admin'),
  ('loja'), ('outra_loja'), ('prof'), ('servico'), ('ficha'), ('horario'), ('espera');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       nome || '-' || id || '@teste.invalid', now()
  FROM ids WHERE nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho',
                          'dona_de_outro', 'super_admin');
INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, timezone, ramos)
SELECT pg_temp.id(l), pg_temp.id(d), 'Prova anotação', 'prova-anotacao-' || pg_temp.id(l),
       now() + interval '10 days', 'America/Sao_Paulo', ARRAY['barbearia']
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'),
               ('loja', 'gerente', 'manager'), ('loja', 'recepcao', 'reception'),
               ('loja', 'profissional', 'professional'), ('outra_loja', 'dona_de_outro', 'owner')) AS x(l, p, r)
ON CONFLICT DO NOTHING;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super_admin'), 'super_admin') ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, user_id)
VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'Profissional', pg_temp.id('profissional'));
INSERT INTO public.services (id, shop_id, name) VALUES (pg_temp.id('servico'), pg_temp.id('loja'), 'Serviço');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Cliente', '+5511900019998', pg_temp.id('cliente'));
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes,
                                 check_in_token)
VALUES (pg_temp.id('horario'), pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('servico'), pg_temp.id('ficha'),
        now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed', 40, 'ANOTACAO-INTERNA', 'CODIGO-DE-CHEGADA');
INSERT INTO public.barber_waiting_list (id, shop_id, client_id, window_start, window_end, notes)
VALUES (pg_temp.id('espera'), pg_temp.id('loja'), pg_temp.id('ficha'), now(), now() + interval '1 day', 'OBSERVACAO-DA-FILA');
SET LOCAL session_replication_role = origin;

-- roda a consulta como a pessoa: o texto devolvido, 'NADA' sem linha, ou 'SEM PERMISSÃO'
CREATE FUNCTION pg_temp.como(_pessoa text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN _pessoa = 'visitante' THEN '{"role":"anon"}'
    ELSE json_build_object('sub', pg_temp.id(_pessoa), 'role', 'authenticated', 'aal', 'aal1')::text END, true);
  EXECUTE CASE WHEN _pessoa = 'visitante' THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    EXECUTE _sql INTO v;
    v := coalesce(v, 'NADA');
  EXCEPTION WHEN insufficient_privilege THEN
    v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.confere(_o_que text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN
    RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o_que, _quer, _veio;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.colunas_sem_leitura() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(a.attname, ',' ORDER BY a.attnum), '')
    FROM pg_attribute a
   WHERE a.attrelid = 'public.appointments'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
$f$;

DO $$
DECLARE
  p text;
  c text;
  v_horario text := quote_literal(pg_temp.id('horario'));
  v_espera text := quote_literal(pg_temp.id('espera'));
  v_ve boolean;
BEGIN
  FOREACH p IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente',
                           'estranho', 'dona_de_outro', 'super_admin', 'visitante'] LOOP
    -- 1) o ataque, pelos quatro caminhos
    PERFORM pg_temp.confere(p || ' lê a anotação',
      pg_temp.como(p, 'SELECT notes FROM public.appointments WHERE id = ' || v_horario), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' lê a linha inteira',
      pg_temp.como(p, 'SELECT to_jsonb(a)::text FROM public.appointments a WHERE id = ' || v_horario), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' adivinha a anotação pelo filtro',
      pg_temp.como(p, 'SELECT id::text FROM public.appointments WHERE notes LIKE ''ANOTACAO%'''), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' ordena pela anotação',
      pg_temp.como(p, 'SELECT id::text FROM public.appointments ORDER BY notes LIMIT 1'), 'SEM PERMISSÃO');

    -- 2) as outras colunas, uma a uma
    v_ve := p IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'super_admin');
    FOR c IN SELECT a.attname FROM pg_attribute a
              WHERE a.attrelid = 'public.appointments'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND a.attname NOT IN ('notes', 'check_in_token') LOOP
      PERFORM pg_temp.confere(p || ' lê ' || c,
        pg_temp.como(p, format('SELECT count(*)::text FROM (SELECT %I FROM public.appointments WHERE id = %s) x', c, v_horario)),
        CASE WHEN p = 'visitante' THEN 'SEM PERMISSÃO' WHEN v_ve THEN '1' ELSE '0' END);
    END LOOP;

    -- 4) a fila de espera: a tabela não entrega a observação a ninguém; a visão, só à equipe
    v_ve := p IN ('dona', 'socia', 'admin', 'gerente', 'recepcao');
    PERFORM pg_temp.confere(p || ' lê a observação da fila na tabela',
      pg_temp.como(p, 'SELECT notes FROM public.barber_waiting_list WHERE id = ' || v_espera), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' adivinha a observação da fila pelo filtro',
      pg_temp.como(p, 'SELECT id::text FROM public.barber_waiting_list WHERE notes LIKE ''OBS%'''), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' lê a observação da fila na visão',
      pg_temp.como(p, 'SELECT notes FROM public.fila_de_espera WHERE id = ' || v_espera),
      CASE WHEN v_ve THEN 'OBSERVACAO-DA-FILA' WHEN p = 'visitante' THEN 'SEM PERMISSÃO' ELSE 'NADA' END);
    PERFORM pg_temp.confere(p || ' busca pela observação da fila',
      pg_temp.como(p, 'SELECT count(*)::text FROM public.fila_de_espera WHERE notes ILIKE ''%da-fila%'' AND id = ' || v_espera),
      CASE WHEN v_ve THEN '1' WHEN p = 'visitante' THEN 'SEM PERMISSÃO' ELSE '0' END);
    -- a visão roda com os direitos de quem a criou: gravar por ela passaria por cima das políticas
    PERFORM pg_temp.confere(p || ' grava pela visão',
      pg_temp.como(p, 'UPDATE public.fila_de_espera SET status = ''canceled'' WHERE id = ' || v_espera || ' RETURNING status'), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(p || ' grava a observação na tabela',
      pg_temp.como(p, 'UPDATE public.barber_waiting_list SET notes = ''OBSERVACAO-DA-FILA'' WHERE id = ' || v_espera || ' RETURNING id::text'),
      CASE WHEN v_ve THEN pg_temp.id('espera')::text WHEN p = 'visitante' THEN 'SEM PERMISSÃO' ELSE 'NADA' END);
    FOR c IN SELECT a.attname FROM pg_attribute a
              WHERE a.attrelid = 'public.barber_waiting_list'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND a.attname <> 'notes' LOOP
      PERFORM pg_temp.confere(p || ' lê a fila, coluna ' || c,
        pg_temp.como(p, format('SELECT count(*)::text FROM (SELECT %I FROM public.barber_waiting_list WHERE id = %s) x', c, v_espera)),
        CASE WHEN p = 'visitante' THEN 'SEM PERMISSÃO' WHEN v_ve THEN '1' ELSE '0' END);
    END LOOP;
  END LOOP;
  PERFORM pg_temp.confere('a visão tem as colunas da tabela', (
    SELECT coalesce(string_agg(a.attname, ','), '') FROM pg_attribute a
     WHERE a.attrelid = 'public.barber_waiting_list'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT EXISTS (SELECT 1 FROM pg_attribute v WHERE v.attrelid = 'public.fila_de_espera'::regclass AND v.attname = a.attname)), '');

  -- 3) hoje só notes e check_in_token ficam de fora; coluna nova sem GRANT aparece na conferência, e com GRANT some
  PERFORM pg_temp.confere('colunas fora da leitura', pg_temp.colunas_sem_leitura(), 'notes,check_in_token');
  ALTER TABLE public.appointments ADD COLUMN coluna_da_prova text;
  PERFORM pg_temp.confere('coluna nova sem GRANT', pg_temp.colunas_sem_leitura(), 'notes,check_in_token,coluna_da_prova');
  GRANT SELECT (coluna_da_prova) ON public.appointments TO authenticated;
  PERFORM pg_temp.confere('coluna nova com GRANT', pg_temp.colunas_sem_leitura(), 'notes,check_in_token');
  ALTER TABLE public.appointments DROP COLUMN coluna_da_prova;

  -- 5) o servidor
  SET LOCAL ROLE service_role;
  EXECUTE 'SELECT notes FROM public.appointments WHERE id = ' || v_horario INTO c;
  RESET ROLE;
  PERFORM pg_temp.confere('o servidor lê a anotação', c, 'ANOTACAO-INTERNA');
END $$;

\if :com_realtime
-- 6) o tempo real, com as inscrições que as três telas fazem
INSERT INTO realtime.subscription (subscription_id, entity, filters, claims)
SELECT pg_temp.id(x.p), 'public.appointments'::regclass, x.f,
       jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(x.p))
  FROM (VALUES
    ('cliente', '{}'::realtime.user_defined_filter[]),
    ('recepcao', ARRAY[ROW('shop_id', 'eq', pg_temp.id('loja')::text, false)::realtime.user_defined_filter]),
    ('profissional', ARRAY[ROW('shop_id', 'eq', pg_temp.id('loja')::text, false)::realtime.user_defined_filter]),
    ('estranho', '{}'::realtime.user_defined_filter[])) AS x(p, f);

DO $$
DECLARE
  v_wal jsonb;
  v_entrega record;
  v_quem uuid[] := '{}';
BEGIN
  SELECT jsonb_build_object('action', 'I', 'schema', 'public', 'table', 'appointments',
           'columns', jsonb_agg(jsonb_build_object('name', a.attname, 'type', t.typname, 'typeoid', a.atttypid::int,
                                                   'value', linha.j -> a.attname) ORDER BY a.attnum),
           'pk', jsonb_build_array(jsonb_build_object('name', 'id', 'type', 'uuid', 'typeoid', 'uuid'::regtype::oid::int)))
    INTO v_wal
    FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid,
         (SELECT to_jsonb(ap) AS j FROM public.appointments ap WHERE ap.id = pg_temp.id('horario')) linha
   WHERE a.attrelid = 'public.appointments'::regclass AND a.attnum > 0 AND NOT a.attisdropped;
  PERFORM pg_temp.confere('a mudança montada leva a anotação e o código',
    (v_wal::text LIKE '%ANOTACAO-INTERNA%' AND v_wal::text LIKE '%CODIGO-DE-CHEGADA%')::text, 'true');

  FOR v_entrega IN SELECT * FROM realtime.apply_rls(v_wal) LOOP
    IF v_entrega.wal::text LIKE '%ANOTACAO-INTERNA%' OR v_entrega.wal -> 'record' ? 'notes' THEN
      RAISE EXCEPTION 'FALHOU: o tempo real entregou a anotação do horário a %', v_entrega.subscription_ids;
    END IF;
    IF v_entrega.wal::text LIKE '%CODIGO-DE-CHEGADA%' OR v_entrega.wal -> 'record' ? 'check_in_token' THEN
      RAISE EXCEPTION 'FALHOU: o tempo real entregou o código de chegada a %', v_entrega.subscription_ids;
    END IF;
    IF cardinality(v_entrega.subscription_ids) > 0 THEN
      PERFORM pg_temp.confere('erros do tempo real', coalesce(array_to_string(v_entrega.errors, '; '), ''), '');
      PERFORM pg_temp.confere('o horário chega pelo tempo real',
        v_entrega.wal -> 'record' ->> 'id', pg_temp.id('horario')::text);
    END IF;
    v_quem := v_quem || v_entrega.subscription_ids;
  END LOOP;
  IF NOT v_quem @> ARRAY[pg_temp.id('cliente'), pg_temp.id('recepcao'), pg_temp.id('profissional')]
     OR pg_temp.id('estranho') = ANY (v_quem) THEN
    RAISE EXCEPTION 'FALHOU: a mudança do horário deveria chegar ao cliente, à recepção e ao profissional, e só a eles: %', v_quem;
  END IF;
  RAISE NOTICE 'OK: tempo real do horário sem a anotação';
END $$;
\endif

DO $$ BEGIN RAISE NOTICE 'OK: anotação do horário fora da API; as outras colunas e a fila da equipe continuam'; END $$;
ROLLBACK;
