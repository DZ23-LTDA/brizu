-- Cartão do cliente e quem arquivou a ficha fora da leitura pela API (migração
-- 20261124003582), pela API de verdade: sessão authenticator com o papel e o JWT
-- de cada pessoa (por isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   ataque: ler, filtrar, ordenar, pedir a linha inteira ou de volta (RETURNING)
--     as três colunas falha para toda a equipe, para o próprio cliente e anônimo;
--   o que as telas fazem com a ficha continua: ler, criar, salvar o nome;
--   o servidor continua lendo;
--   a lista de faltas abre para as mesmas pessoas de antes (dona, sócia e o suporte na conta da dona) e segue fechada
--     para as outras; o app novo funciona com o banco antigo e com o novo, o app antigo só com o antigo;
--   contraprova: com o privilégio de antes, o mesmo ataque passa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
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
-- roda um SQL que devolve um texto como a pessoa; a recusa vira o código e o motivo
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _quem IN ('anon', 'service_role') THEN
    PERFORM set_config('request.jwt.claims', json_build_object('role', _quem)::text, true);
    EXECUTE format('SET LOCAL ROLE %I', _quem);
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims', CASE WHEN _quem = 'suporte'
      THEN json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated', 'session_id', pg_temp.id('suporte'))
      ELSE json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated') END::text, true);
    -- cada chamada é um pedido novo: sem a marca que o gancho deixa no pedido
    PERFORM set_config('brizu.sem_suporte', '', true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text) TO PUBLIC;

DO $$
DECLARE v_loja uuid; v_ficha uuid; q text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'equipe'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
  SELECT i.id, 'prova-cartao-' || i.id || '@teste.invalid', now(), now() FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Cartao', 'prova-cartao-' || pg_temp.id('dona'), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, stripe_customer_id, default_payment_method_id, archived_by)
  VALUES (v_loja, 'Ficha Prova', '+5511900000181', pg_temp.id('cliente'), 'cus_prova', 'pm_prova', pg_temp.id('dona'))
  RETURNING id INTO v_ficha;
  INSERT INTO ids VALUES ('loja', v_loja), ('ficha', v_ficha), ('equipe_s', gen_random_uuid()), ('suporte', gen_random_uuid());
  INSERT INTO public.barber_no_show_events (shop_id, appointment_id, client_id, scheduled_at, charge_status)
  VALUES (v_loja, gen_random_uuid(), v_ficha, now(), 'failed');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
  SET LOCAL session_replication_role = origin;
END $$;

-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('suporte'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte')) IS NOT NULL AS ligado FROM aberta;

-- a leitura de listNoShowEvents, a de antes e a de agora (src/lib/financeiro/revenue-charges.functions.ts)
CREATE FUNCTION pg_temp.faltas(_versao text) RETURNS text LANGUAGE sql AS $f$
  SELECT format('SELECT string_agg(f.charge_status || '':'' || f.name, '','') FROM (SELECT e.id, e.scheduled_at, e.charge_amount,
    e.charge_status, e.stripe_error, e.charged_at, c.name%s FROM public.barber_no_show_events e
    LEFT JOIN public.clients c ON c.id = e.client_id WHERE e.shop_id = %L) f',
    CASE _versao WHEN 'antiga' THEN ', c.phone, c.stripe_customer_id, c.default_payment_method_id' ELSE '' END, pg_temp.id('loja'))
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.faltas(text) TO PUBLIC;
-- exigirDonaDaLoja: a resposta que o app espera antes de ler
CREATE FUNCTION pg_temp.passa(_quem text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_dona_da_loja(%L, auth.uid())::text', pg_temp.id('loja'))) = 'true'
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.passa(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere(pg_temp.como('suporte', 'SELECT public.brizu_estado_da_sessao()') = 'suporte', 'a sessão não é de suporte');

-- 1. a linha está ao alcance de quem lê fichas: abaixo, o "não" é da coluna, não da RLS
DO $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'cliente', 'suporte'] LOOP
    PERFORM pg_temp.confere(
      pg_temp.como(q, format('SELECT name FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) = 'Ficha Prova',
      q || ' deixou de ler a ficha');
  END LOOP;
END $$;

-- 2. o ataque, por todos os caminhos
DO $$
DECLARE q text; col text; ataque text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'suporte', 'anon'] LOOP
    FOREACH col IN ARRAY ARRAY['stripe_customer_id', 'default_payment_method_id', 'archived_by',
      'phone', 'email', 'birthday', 'telefone_em_conciliacao', 'email_informado_pelo_cliente'] LOOP
      FOREACH ataque IN ARRAY ARRAY[
        'SELECT %1$I::text FROM public.clients WHERE id = %2$L',
        'SELECT count(*)::text FROM public.clients WHERE id = %2$L AND %1$I IS NOT NULL',
        'SELECT name FROM public.clients WHERE id = %2$L ORDER BY %1$I',
        'UPDATE public.clients SET name = name WHERE id = %2$L RETURNING %1$I::text',
        'SELECT to_jsonb(c) ->> %1$L FROM public.clients c WHERE id = %2$L'
      ] LOOP
        r := pg_temp.como(q, format(ataque, col, pg_temp.id('ficha')));
        PERFORM pg_temp.confere(r LIKE '42501:permission denied%', format('%s, %s: %s devolveu %s', q, col, ataque, r));
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- 3. o que as telas fazem com a ficha continua
SELECT pg_temp.confere(pg_temp.como('recepcao', format(
  $q$INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, 'Ficha Nova', '+5511900000182') RETURNING name$q$,
  pg_temp.id('loja'))) = 'Ficha Nova', 'a recepção deixou de criar ficha');
SELECT pg_temp.confere(pg_temp.como('cliente', format(
  $q$UPDATE public.clients SET name = 'Ficha Salva' WHERE id = %L RETURNING name$q$, pg_temp.id('ficha'))) = 'Ficha Salva',
  'o cliente deixou de salvar o próprio nome');

-- 4. o servidor continua lendo
SELECT pg_temp.confere(pg_temp.como('service_role', format(
  'SELECT stripe_customer_id || default_payment_method_id FROM public.clients WHERE id = %L', pg_temp.id('ficha')))
  = 'cus_provapm_prova', 'o servidor deixou de ler o cartão');

-- a lista de faltas com o banco novo: o app novo abre para quem abria, e só; o antigo pararia
DO $$
DECLARE q text; abre boolean; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'suporte'] LOOP
    abre := q IN ('dona', 'socia', 'suporte');
    PERFORM pg_temp.confere(pg_temp.passa(q) = abre, q || ': exigirDonaDaLoja respondeu diferente do combinado');
    r := pg_temp.como(q, pg_temp.faltas('nova'));
    PERFORM pg_temp.confere(r IS NOT DISTINCT FROM CASE WHEN abre THEN 'failed:Ficha Salva' END, q || ', app novo com banco novo, leu ' || coalesce(r, 'nada'));
    PERFORM pg_temp.confere(pg_temp.como(q, pg_temp.faltas('antiga')) LIKE '42501:permission denied%', q || ': o app antigo leu com o banco novo');
  END LOOP;
END $$;

RESET SESSION AUTHORIZATION;

-- 5. coluna nova: alguém decide se a API lê. Lê: GRANT SELECT (coluna) na migração dela. Não lê: entra na lista abaixo.
CREATE FUNCTION pg_temp.sem_decisao() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(a.attname, ', ' ORDER BY a.attnum)
    FROM pg_attribute a
   WHERE a.attrelid = 'public.clients'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
         IS DISTINCT FROM (a.attname NOT IN ('stripe_customer_id', 'default_payment_method_id', 'archived_by',
           -- contato fechado à leitura crua pela 20261124003661: só por função com teto e registro (lista de clientes)
           'phone', 'email', 'birthday', 'telefone_em_conciliacao', 'email_informado_pelo_cliente'))
$f$;
SELECT pg_temp.confere(pg_temp.sem_decisao() IS NULL,
  'coluna de clients sem decisão de leitura pela API: ' || coalesce(pg_temp.sem_decisao(), ''));
-- a prova enxerga: a coluna criada depois nasce fechada e é cobrada; com o GRANT dela, passa
ALTER TABLE public.clients ADD COLUMN prova_coluna_nova text;
SELECT pg_temp.confere(pg_temp.sem_decisao() = 'prova_coluna_nova', 'a coluna nova não foi cobrada');
GRANT SELECT (prova_coluna_nova) ON public.clients TO authenticated;
SELECT pg_temp.confere(pg_temp.sem_decisao() IS NULL, 'a coluna nova com GRANT continuou cobrada');

-- 6. nenhuma saída indireta: visão que a API lê e usa uma das colunas (a visão roda
--    como o dono, se não for security_invoker), rotina que devolve a ficha inteira nem
--    rotina que cite uma das colunas, seja qual for o tipo da resposta
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(DISTINCT r.ev_class::regclass::text, ', ') INTO v
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
   WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'public.clients'::regclass
     AND a.attname IN ('stripe_customer_id', 'default_payment_method_id', 'archived_by')
     AND (has_any_column_privilege('authenticated', r.ev_class, 'SELECT') OR has_any_column_privilege('anon', r.ev_class, 'SELECT'));
  PERFORM pg_temp.confere(v IS NULL, 'visão que a API lê usa coluna fechada de clients: ' || coalesce(v, ''));
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.prorettype = 'public.clients'::regtype
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'));
  PERFORM pg_temp.confere(v IS NULL, 'rotina que a API chama devolve a ficha inteira: ' || coalesce(v, ''));
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace <> pg_my_temp_schema() AND p.prosrc ~ '(stripe_customer_id|default_payment_method_id|archived_by)'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'));
  PERFORM pg_temp.confere(v IS NULL, 'rotina que a API chama cita coluna fechada de clients: ' || coalesce(v, ''));
END $$;

-- 7. contraprova: com o privilégio de antes, a recepção lê o cartão
GRANT SELECT ON public.clients TO authenticated;
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere(pg_temp.como('recepcao', format(
  'SELECT stripe_customer_id FROM public.clients WHERE id = %L', pg_temp.id('ficha'))) = 'cus_prova',
  'a contraprova não leu o cartão: o ataque não prova nada');
-- com o banco antigo, a lista de faltas abria para as mesmas pessoas, e o app novo já funciona nele
DO $$
DECLARE q text; versao text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'suporte'] LOOP
    FOREACH versao IN ARRAY ARRAY['antiga', 'nova'] LOOP
      r := pg_temp.como(q, pg_temp.faltas(versao));
      PERFORM pg_temp.confere(r IS NOT DISTINCT FROM CASE WHEN q IN ('dona', 'socia', 'suporte') THEN 'failed:Ficha Salva' END,
        format('%s, leitura %s com banco antigo, leu %s', q, versao, coalesce(r, 'nada')));
    END LOOP;
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;

SELECT 'cartão do cliente fora da API: OK' AS resultado;
ROLLBACK;
