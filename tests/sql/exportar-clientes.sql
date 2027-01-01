-- A dona leva a lista de clientes num arquivo, e a saída fica registrada (20261124003324).
--
-- Como a API vê: session_user = authenticator. Prova:
--   * dona e sócia (papel owner) exportam; admin, gerente, recepção, profissional, dona de OUTRA loja e quem não tem
--     sessão recebem forbidden, sem registro;
--   * 2.500 fichas saem inteiras; ficha anonimizada nunca sai, arquivada só em "todos", e a observação não vai;
--   * cada saída grava um registro sem dado de cliente; se o registro falha, a lista não volta;
--   * o sexto pedido na mesma hora é recusado, e volta a valer quando a hora passa;
--   * login de mais de 15 minutos é recusado, sem registro; a dona é avisada quando a sócia exporta, e só aí (20261124003433);
--   * funciona com o plano vencido; só dona e sócia leem os registros.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'authenticated')
         ELSE json_build_object('sub', _uid, 'role', 'authenticated',
           'amr', json_build_array(json_build_object('method', 'password', 'timestamp',
                    extract(epoch FROM clock_timestamp())::bigint - coalesce(nullif(current_setting('prova.idade_do_login', true), ''), '0')::int))) END::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.exporta(_uid uuid, _loja uuid, _so_ativos boolean) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_exportar_clientes(%L, %L)', _loja, _so_ativos));
$f$;

CREATE FUNCTION pg_temp.registros(_uid uuid, _loja uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format(
    'SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]'') FROM public.brizu_exportacoes_de_clientes(%L) x', _loja));
$f$;

CREATE FUNCTION pg_temp.registro_quebrado() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'registro indisponível';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid;
  v_quem uuid; v_res jsonb; v_linha jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3324-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_dona2]) u;
  INSERT INTO public.profiles (id, full_name) VALUES (v_dona, 'Dona 3324') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  -- plano vencido: exportar não depende de pagar
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3324 A', 'prova-3324-a-' || replace(v_dona::text, '-', ''),
          'active', now() - interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova 3324 B', 'prova-3324-b-' || replace(v_dona2::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.clients (shop_id, name, phone, email, birthday, notes, created_at)
  SELECT v_loja, 'Cliente ' || lpad(n::text, 4, '0'), '119' || lpad(n::text, 8, '0'),
         CASE WHEN n = 1 THEN 'c1@teste.invalid' END, CASE WHEN n = 1 THEN date '1904-02-29' END,
         'observação secreta', '2026-01-02 01:30:00+00'
    FROM generate_series(1, 2500) n;
  -- ficha com conta ligada: aí o aceite de ofertas é conferido de verdade
  UPDATE public.clients SET auth_user_id = v_prof WHERE shop_id = v_loja AND name = 'Cliente 0002';
  INSERT INTO public.clients (shop_id, name, phone, archived_at) VALUES (v_loja, 'Arquivada', '11911111111', now());
  INSERT INTO public.clients (shop_id, name, phone, anonimizada_em) VALUES (v_loja, 'Anonimizada', '', now());
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja2, 'De outra loja', '11922222222');
  SET LOCAL session_replication_role = origin;

  -- quem não pode, e nada fica registrado
  FOREACH v_quem IN ARRAY ARRAY[v_admin, v_gerente, v_recepcao, v_prof, v_dona2, NULL::uuid] LOOP
    v_res := pg_temp.exporta(v_quem, v_loja, true);
    IF v_res ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'recusa esperada, veio %', left(v_res::text, 200); END IF;
    v_res := pg_temp.registros(v_quem, v_loja);
    IF v_res ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'leu os registros sem poder: %', v_res; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE shop_id = v_loja) THEN RAISE EXCEPTION 'pedido recusado deixou registro'; END IF;

  -- login de 16 minutos atrás: nem a dona exporta, e nada fica registrado; quem não pode continua ouvindo só forbidden
  PERFORM set_config('prova.idade_do_login', '960', true);
  IF pg_temp.exporta(v_dona, v_loja, true) ->> 'erro' IS DISTINCT FROM 'LOGIN_RECENTE_NECESSARIO' THEN RAISE EXCEPTION 'exportou com login antigo'; END IF;
  IF pg_temp.exporta(v_gerente, v_loja, true) ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'a gerente soube mais do que devia'; END IF;
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE shop_id = v_loja) THEN RAISE EXCEPTION 'pedido com login antigo deixou registro'; END IF;
  PERFORM set_config('prova.idade_do_login', '840', true);

  -- só ativos: as 2.500, sem corte
  v_res := pg_temp.exporta(v_dona, v_loja, true);
  IF (v_res ->> 'quantidade')::int IS DISTINCT FROM 2500 OR jsonb_array_length(v_res -> 'clientes') <> 2500 THEN
    RAISE EXCEPTION 'esperava 2500 clientes, veio %', left(v_res::text, 200);
  END IF;
  v_linha := v_res -> 'clientes' -> 0;
  IF v_linha IS DISTINCT FROM jsonb_build_object('nome', 'Cliente 0001', 'telefone', '11900000001', 'email', 'c1@teste.invalid',
       'aniversario', '1904-02-29', 'cliente_desde', timestamptz '2026-01-02 01:30:00+00', 'aceita_ofertas', false) THEN
    RAISE EXCEPTION 'primeira linha diferente: %', v_linha;
  END IF;
  IF v_res -> 'clientes' -> 1 -> 'aceita_ofertas' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'conta ligada sem aceite devia sair como false: %', v_res -> 'clientes' -> 1;
  END IF;
  IF v_res::text ~ 'secreta|Anonimizada|Arquivada|De outra loja' THEN RAISE EXCEPTION 'saiu o que devia ficar de fora'; END IF;

  -- todos: entra a arquivada, a anonimizada não
  v_res := pg_temp.exporta(v_socia, v_loja, false);
  IF (v_res ->> 'quantidade')::int IS DISTINCT FROM 2501 OR v_res::text !~ 'Arquivada' OR v_res::text ~ 'Anonimizada' THEN
    RAISE EXCEPTION 'com as arquivadas esperava 2501, veio %', left(v_res::text, 200);
  END IF;

  -- as duas saídas avisam a dona, a da própria conta e a da sócia, sem dado de cliente
  IF (SELECT string_agg(tipo || ' ' || (dados ->> 'quantidade') || ' ' || (dados ->> 'com_arquivados') || ' ' || (dados ->> 'pela_dona')
                        || ' ' || (dados ->> 'estabelecimento'), ', ' ORDER BY (dados ->> 'quantidade')::int)
        FROM private.brizu_avisos_por_email WHERE user_id = v_dona)
       IS DISTINCT FROM 'clientes.exportados 2500 false true Prova 3324 A, clientes.exportados 2501 true false Prova 3324 A'
     OR EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE user_id = v_dona AND dados::text ~ 'Cliente|@|119') THEN
    RAISE EXCEPTION 'aviso à dona errado: %', (SELECT jsonb_agg(dados) FROM private.brizu_avisos_por_email WHERE user_id = v_dona);
  END IF;

  -- os registros: quem, filtro e quantidade, e nada do cliente
  v_res := pg_temp.registros(v_dona, v_loja);
  IF jsonb_array_length(v_res) IS DISTINCT FROM 2
     OR v_res -> 0 ->> 'filtro' <> 'todos' OR (v_res -> 0 ->> 'quantidade')::int <> 2501
     OR v_res -> 1 ->> 'quem' IS DISTINCT FROM 'Dona 3324' OR v_res -> 1 ->> 'filtro' <> 'ativos' THEN
    RAISE EXCEPTION 'registros errados: %', v_res;
  END IF;
  IF (SELECT string_agg(metadata::text, '') FROM public.audit_logs WHERE shop_id = v_loja) ~ 'Cliente|119' THEN
    RAISE EXCEPTION 'o registro guardou dado de cliente';
  END IF;

  -- o registro falhou: a lista não sai
  CREATE TRIGGER quebra_3324 BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.registro_quebrado();
  v_res := pg_temp.exporta(v_dona, v_loja, true);
  IF v_res ->> 'erro' IS DISTINCT FROM 'registro indisponível' THEN RAISE EXCEPTION 'a lista saiu sem registro: %', left(v_res::text, 200); END IF;
  DROP TRIGGER quebra_3324 ON public.audit_logs;

  -- o teto por hora: a dona já fez 1; a sócia tem a conta dela
  FOR i IN 2..5 LOOP
    v_res := pg_temp.exporta(v_dona, v_loja, true);
    IF v_res ? 'erro' THEN RAISE EXCEPTION 'o pedido % devia passar: %', i, v_res; END IF;
  END LOOP;
  v_res := pg_temp.exporta(v_dona, v_loja, true);
  IF v_res ->> 'erro' IS DISTINCT FROM 'LIMITE_DE_EXPORTACOES' THEN RAISE EXCEPTION 'o sexto pedido passou: %', left(v_res::text, 200); END IF;
  IF pg_temp.exporta(v_socia, v_loja, true) ? 'erro' THEN RAISE EXCEPTION 'o teto da dona segurou a sócia'; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.audit_logs SET created_at = created_at - interval '61 minutes' WHERE shop_id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF pg_temp.exporta(v_dona, v_loja, true) ? 'erro' THEN RAISE EXCEPTION 'passada a hora, devia exportar'; END IF;

  -- estabelecimento sem cliente: lista vazia, sem registro
  DELETE FROM public.clients WHERE shop_id = v_loja2;
  v_res := pg_temp.exporta(v_dona2, v_loja2, true);
  IF v_res IS DISTINCT FROM '{"quantidade": 0, "clientes": []}'::jsonb
     OR EXISTS (SELECT 1 FROM public.audit_logs WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'lista vazia errada: %', v_res;
  END IF;

  RAISE NOTICE 'exportar-clientes OK';
END $$;

ROLLBACK;
