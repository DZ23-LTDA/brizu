-- R64, A2 (migração 20261124003332): ninguém da equipe lê nem escreve pela API na fila de eventos e nas duas cópias
-- dela. Cada pedido roda como a API roda (sessão authenticator, papel e JWT da pessoa), por isso o arquivo vai como
-- supabase_admin (ver scripts/test-db-local.mjs). Os pedidos não têm WHERE: ele exige SELECT, e a falta dele
-- esconderia um UPDATE ou DELETE aberto. No fim, a contraprova: com o acesso de volta, o ataque passa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.tenta(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n int; v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    v_ret := 'ok:' || n;
  EXCEPTION WHEN OTHERS THEN
    v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid()
  FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional', 'cliente', 'loja', 'evento']) AS n;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'prova-3332-' || id || '@teste.invalid', now(), now(), now()
    FROM ids WHERE nome NOT IN ('loja', 'evento');
  SET LOCAL session_replication_role = origin;
END $$;
INSERT INTO public.shops (ramos, id, owner_id, name, slug)
SELECT ARRAY['barbearia'], l.id, d.id, 'Prova 3332', 'prova-3332-' || replace(l.id::text, '-', '')
  FROM ids l, ids d WHERE l.nome = 'loja' AND d.nome = 'owner';
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT l.id, p.id, p.nome::public.member_role FROM ids l, ids p WHERE l.nome = 'loja' AND p.nome NOT IN ('loja', 'evento', 'cliente')
ON CONFLICT DO NOTHING;

-- o servidor grava as três, com o telefone e o texto que ninguém pode ler pela API
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
GRANT SELECT ON ids TO PUBLIC;
SET LOCAL ROLE service_role;
INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
SELECT e.id, l.id, 'whatsapp_message', e.id, 'WHATSAPP_REPLY_REQUESTED', '{"to":"5511977770001","text":"sigilo"}'
  FROM ids e, ids l WHERE e.nome = 'evento' AND l.nome = 'loja';
INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, payload)
SELECT l.id, e.id, 'WHATSAPP_REPLY_REQUESTED', e.id, 'whatsapp', '{"to":"5511977770001","text":"sigilo"}'
  FROM ids e, ids l WHERE e.nome = 'evento' AND l.nome = 'loja';
RESET ROLE;

CREATE FUNCTION pg_temp.ataque(_loja uuid, _evento uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT format($q$INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, payload,
                                                    created_at)
                   VALUES (%L, %L, 'WHATSAPP_REPLY_REQUESTED', gen_random_uuid(), 'google',
                           '{"to":"5511977770002","text":"golpe"}', '2020-01-01')$q$, _loja, _evento)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(text, text, text), pg_temp.tenta(text, uuid, text), pg_temp.ataque(uuid, uuid)
  TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
  v_loja constant uuid := (SELECT id FROM ids WHERE nome = 'loja');
  v_evento constant uuid := (SELECT id FROM ids WHERE nome = 'evento');
  v_quem record;
  v_tabela text;
  v_sql text;
BEGIN
  FOR v_quem IN SELECT nome, id, 'authenticated' AS papel FROM ids WHERE nome NOT IN ('loja', 'evento')
                UNION ALL SELECT 'visitante', NULL, 'anon' LOOP
    PERFORM pg_temp.confere(v_quem.nome || ' põe mensagem na fila',
      pg_temp.tenta(v_quem.papel, v_quem.id, pg_temp.ataque(v_loja, v_evento)), 'erro:42501');
    FOREACH v_tabela IN ARRAY ARRAY['outbox_events', 'domain_events', 'dead_letter_events'] LOOP
      FOREACH v_sql IN ARRAY ARRAY['SELECT 1 FROM public.%I', 'INSERT INTO public.%I DEFAULT VALUES',
                                   'UPDATE public.%I SET payload = DEFAULT', 'DELETE FROM public.%I'] LOOP
        PERFORM pg_temp.confere(v_quem.nome || ': ' || format(v_sql, v_tabela),
          pg_temp.tenta(v_quem.papel, v_quem.id, format(v_sql, v_tabela)), 'erro:42501');
      END LOOP;
    END LOOP;
    -- quem fez cada mudança (1.273) também não sai, nem pedindo só a coluna
    PERFORM pg_temp.confere(v_quem.nome || ' lê o autor',
      pg_temp.tenta(v_quem.papel, v_quem.id, 'SELECT autor FROM public.domain_events'), 'erro:42501');
    -- as funções internas que gravam na fila também não são da API
    PERFORM pg_temp.confere(v_quem.nome || ' chama emit_domain_event', pg_temp.tenta(v_quem.papel, v_quem.id, format(
      $q$SELECT public.emit_domain_event(%L, 'x', gen_random_uuid(), 'WHATSAPP_REPLY_REQUESTED', 'x', NULL, NULL, 'x',
                                         '{}'::jsonb)$q$, v_loja)), 'erro:42501');
  END LOOP;
END $$;

RESET SESSION AUTHORIZATION;

-- contraprova: com o GRANT e uma política de membro de volta, o profissional lê o telefone e põe a mensagem na fila
GRANT SELECT, INSERT ON public.outbox_events TO authenticated;
CREATE POLICY prova_3332 ON public.outbox_events TO authenticated
  USING (public.is_shop_member(tenant_id, auth.uid())) WITH CHECK (public.is_shop_member(tenant_id, auth.uid()));
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('contraprova: leitura', pg_temp.tenta('authenticated', p.id,
         $q$SELECT 1 FROM public.outbox_events WHERE payload->>'text' = 'sigilo'$q$), 'ok:1'),
       pg_temp.confere('contraprova: escrita', pg_temp.tenta('authenticated', p.id, pg_temp.ataque(l.id, e.id)), 'ok:1')
  FROM ids p, ids l, ids e WHERE p.nome = 'professional' AND l.nome = 'loja' AND e.nome = 'evento';
RESET SESSION AUTHORIZATION;

ROLLBACK;
