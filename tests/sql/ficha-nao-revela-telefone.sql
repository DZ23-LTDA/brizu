-- Ninguém descobre pela API se um telefone é cliente de uma loja (20261124003404, R64). Sessão authenticator, com
-- o papel e o JWT de cada pessoa (roda como supabase_admin; ver scripts/test-db-local.mjs).
--   conta sem vínculo: criar ficha com telefone já cadastrado e com telefone novo dá a MESMA resposta;
--   o cliente que troca o telefone da própria ficha: também a mesma;
--   sem o gatilho e sem a trava da 20261124002250, criar ficha continua recusado e igual;
--   a equipe continua criando ficha;
--   newsletter: e-mail repetido e e-mail novo dão a mesma resposta.
-- Roda numa transação e DESFAZ tudo (ROLLBACK).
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
-- a resposta inteira que a API daria: linhas gravadas, ou código, mensagem, detalhe e dica
CREATE FUNCTION pg_temp.resposta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int; d text; h text; r text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    r := 'ok:' || v;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL, h = PG_EXCEPTION_HINT;
    r := concat_ws('|', SQLSTATE, SQLERRM, d, h);
  END;
  RESET ROLE;
  RETURN r;
END $f$;
-- a pergunta do ataque: o mesmo pedido com o telefone de um cliente e com um que ninguém usa
CREATE FUNCTION pg_temp.iguais(_quem text, _sql text, _caso text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE a text := pg_temp.resposta(_quem, format(_sql, '11911114041'));
        b text := pg_temp.resposta(_quem, format(_sql, '11911114049'));
BEGIN
  PERFORM pg_temp.confere(a LIKE '42501|%', _caso || ': não foi recusado: ' || a);
  PERFORM pg_temp.confere(a = b, _caso || ': a resposta revela o telefone: [' || a || '] x [' || b || ']');
END $f$;
CREATE FUNCTION pg_temp.tenta_criar(_quem text, _momento text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['auth_user_id', 'user_id'] LOOP
    PERFORM pg_temp.iguais(_quem, format('INSERT INTO public.clients (shop_id, name, phone, %I) VALUES (%L, ''.'', %%L, %L)',
      c, pg_temp.id('loja'), pg_temp.id(_quem)), 'criar com ' || c || _momento);
    PERFORM pg_temp.iguais(_quem, format('INSERT INTO public.clients (shop_id, name, phone, %I) VALUES (%L, ''.'', %%L, %L) ON CONFLICT DO NOTHING',
      c, pg_temp.id('loja'), pg_temp.id(_quem)), 'criar ignorando repetido, com ' || c || _momento);
  END LOOP;
  PERFORM pg_temp.iguais(_quem, format('INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, ''.'', %%L)',
    pg_temp.id('loja')), 'criar sem conta' || _momento);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.resposta(text, text),
  pg_temp.iguais(text, text, text), pg_temp.tenta_criar(text, text) TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_curiosa uuid := gen_random_uuid(); v_cliente uuid := gen_random_uuid();
  v_loja uuid; v_ficha uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-3404-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_curiosa, v_cliente]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, marketplace_visible, plan_status, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3404', 'prova-3404-' || replace(v_dona::text, '-', ''), now() + interval '10 days', true, 'active', true)
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente de verdade', '11911114041');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Com conta', '11911114042', v_cliente)
  RETURNING id INTO v_ficha;
  INSERT INTO public.newsletter_subscribers (email) VALUES ('prova-3404@teste.invalid');
  INSERT INTO ids VALUES ('dona', v_dona), ('curiosa', v_curiosa), ('cliente', v_cliente), ('loja', v_loja), ('ficha', v_ficha);
  SET LOCAL session_replication_role = origin;
END $$;
-- sem isto o ataque nem chegaria à regra que interessa
SELECT pg_temp.confere(private.shop_is_bookable(pg_temp.id('loja')), 'a loja da prova não aceita agendamento');

SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.tenta_criar('curiosa', '');
SELECT pg_temp.tenta_criar('cliente', ' (já é cliente)');
SELECT pg_temp.iguais('cliente', format('UPDATE public.clients SET phone = %%L WHERE id = %L', pg_temp.id('ficha')),
  'trocar o telefone da própria ficha');
DO $$
DECLARE a text; b text; r text;
BEGIN
  a := pg_temp.resposta('curiosa', $q$INSERT INTO public.newsletter_subscribers (email) VALUES ('prova-3404@teste.invalid')$q$);
  b := pg_temp.resposta('curiosa', $q$INSERT INTO public.newsletter_subscribers (email) VALUES ('prova-3404-b@teste.invalid')$q$);
  PERFORM pg_temp.confere(a LIKE '42501|%' AND a = b, 'newsletter revela o e-mail: [' || a || '] x [' || b || ']');
  r := pg_temp.resposta('dona', format('INSERT INTO public.clients (shop_id, name, phone) VALUES (%L, ''Nova'', ''11911114043'')', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = 'ok:1', 'a equipe deixou de criar ficha: ' || r);
END $$;
RESET SESSION AUTHORIZATION;

-- a porta fica fechada mesmo sem as duas defesas que hoje chegam antes
ALTER TABLE public.clients DISABLE TRIGGER a0_brizu_ficha_telefone_e_conta;
DROP POLICY dz23_write_gate_insert ON public.clients;
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.tenta_criar('curiosa', ', sem o gatilho e sem a trava');
RESET SESSION AUTHORIZATION;

ROLLBACK;
