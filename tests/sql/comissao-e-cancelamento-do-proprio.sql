-- V26 da auditoria de 25/12 (migração 20261124003373): o profissional vê só a própria comissão e cancela só o próprio
-- atendimento. Os ataques: ler, filtrar, ordenar e converter em JSON a comissão dos colegas; cancelar o atendimento de
-- um colega e ver a multa dele. Cobre também o atendimento que passa de mão e a ficha em outro estabelecimento.
-- Roda como supabase_admin (SET SESSION AUTHORIZATION, ver scripts/test-db-local.mjs). Transação desfeita no fim.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda como a pessoa, com o papel e o JWT da API, e devolve o texto (ou o SQLSTATE)
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := '42501';
  END;
  RESET ROLE;
  RETURN v;
END $f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_recep uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid(); v_bia uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_ficha_ana uuid; v_ficha_bia uuid; v_ficha_ana_b uuid; v_srv uuid; v_cli uuid; v_ag uuid; v_ini timestamptz;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT u, 'prova-3373-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recep, v_ana, v_bia]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3373', 'prova-3373-' || left(v_dona::text, 8), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_admin, 'Prova 3373 B', 'prova-3373-b-' || left(v_dona::text, 8), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'), (v_loja, v_recep, 'reception'),
    (v_loja, v_ana, 'professional'), (v_loja, v_bia, 'professional'), (v_loja_b, v_ana, 'professional');
  INSERT INTO public.professionals (shop_id, name, user_id, commission_pct) VALUES (v_loja, 'Ana', v_ana, 40) RETURNING id INTO v_ficha_ana;
  INSERT INTO public.professionals (shop_id, name, user_id, commission_pct) VALUES (v_loja, 'Bia', v_bia, 55) RETURNING id INTO v_ficha_bia;
  INSERT INTO public.professionals (shop_id, name, user_id, commission_pct) VALUES (v_loja_b, 'Ana B', v_ana, 70) RETURNING id INTO v_ficha_ana_b;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Serviço') RETURNING id INTO v_srv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '+5511900003373') RETURNING id INTO v_cli;
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, free_window_hours, partial_window_hours, partial_percent, no_show_percent)
  VALUES (v_loja, true, 2, 1, 50, 100);
  v_ini := date_trunc('day', now()) + interval '5 days 13 hours';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha_bia, v_srv, v_cli, v_ini, v_ini + interval '1 hour', 'confirmed', 100) RETURNING id INTO v_ag;
  INSERT INTO ids VALUES ('dona', v_dona), ('admin', v_admin), ('gerente', v_gerente), ('recepcao', v_recep), ('ana', v_ana), ('bia', v_bia),
    ('loja', v_loja), ('loja_b', v_loja_b), ('ficha_ana', v_ficha_ana), ('ficha_bia', v_ficha_bia), ('ag', v_ag);
  SET LOCAL session_replication_role = origin;
END $$;

SET SESSION AUTHORIZATION authenticator;

-- 1) a coluna não sai pela tabela, de jeito nenhum, para ninguém; o resto da ficha continua saindo
SELECT pg_temp.confere(pg_temp.como(q.quem, c.sql) = '42501', q.quem || ' leu a comissão: ' || c.sql)
  FROM (VALUES ('dona'), ('admin'), ('gerente'), ('recepcao'), ('ana')) AS q(quem)
 CROSS JOIN (VALUES
    ('SELECT max(commission_pct)::text FROM public.professionals'),
    ('SELECT count(*)::text FROM public.professionals WHERE commission_pct > 50'),
    ('SELECT name FROM public.professionals ORDER BY commission_pct DESC LIMIT 1'),
    ('SELECT to_jsonb(p)::text FROM public.professionals p LIMIT 1'),
    ('SELECT p::text FROM public.professionals p LIMIT 1')) AS c(sql);
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT count(name)::text FROM public.professionals WHERE shop_id = %L', pg_temp.id('loja'))) = '2',
  'a equipe perdeu a leitura do nome dos profissionais');

-- 2) a rotina: todas para dona e administração, só a própria para o profissional, nada para gerência e recepção
SELECT pg_temp.confere(coalesce(pg_temp.como(t.quem, format(
         'SELECT string_agg(commission_pct::text, '','' ORDER BY commission_pct) FROM public.brizu_comissao_dos_profissionais(%L)', pg_temp.id('loja'))), '') = t.certo,
       t.quem || ' recebeu da rotina de comissão algo diferente de "' || t.certo || '"')
  FROM (VALUES ('dona', '40,55'), ('admin', '40,55'), ('gerente', ''), ('recepcao', ''), ('ana', '40'), ('bia', '55')) AS t(quem, certo);

-- cada estabelecimento é uma conta à parte: a ficha da ana no outro não vaza para cá, nem a de cá para lá
SELECT pg_temp.confere(coalesce(pg_temp.como(t.quem, format(
         'SELECT string_agg(commission_pct::text, '','') FROM public.brizu_comissao_dos_profissionais(%L)', pg_temp.id('loja_b'))), '') = t.certo,
       t.quem || ' recebeu do outro estabelecimento algo diferente de "' || t.certo || '"')
  FROM (VALUES ('ana', '70'), ('dona', ''), ('bia', '')) AS t(quem, certo);

-- 3) a colega não vê a multa nem cancela; o atendimento segue de pé
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT count(*)::text FROM public.politica_de_cancelamento_do_agendamento(%L)', pg_temp.id('ag'))) = '0',
  'a colega viu a multa do atendimento de outra');
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT error FROM public.cancel_appointment(%L)', pg_temp.id('ag'))) = 'forbidden',
  'a colega cancelou o atendimento de outra');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere((SELECT status::text FROM public.appointments WHERE id = pg_temp.id('ag')) = 'confirmed', 'o atendimento mudou de situação');

-- 4) o atendimento passa para a ana: agora é ela quem vê e cancela, e a bia não
SELECT set_config('request.jwt.claims', '', true);
UPDATE public.appointments SET professional_id = pg_temp.id('ficha_ana') WHERE id = pg_temp.id('ag');
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere(pg_temp.como('bia', format('SELECT error FROM public.cancel_appointment(%L)', pg_temp.id('ag'))) = 'forbidden',
  'quem deixou de atender ainda cancela');
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT count(*)::text FROM public.politica_de_cancelamento_do_agendamento(%L)', pg_temp.id('ag'))) = '1',
  'a profissional não vê a multa do próprio atendimento');
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT ok::text FROM public.cancel_appointment(%L)', pg_temp.id('ag'))) = 'true',
  'a profissional não cancelou o próprio atendimento');
RESET SESSION AUTHORIZATION;

-- 5) gestão e recepção cancelam o de qualquer um
DO $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'admin', 'gerente', 'recepcao'] LOOP
    SET LOCAL session_replication_role = replica;
    UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('ag');
    SET LOCAL session_replication_role = origin;
    SET LOCAL SESSION AUTHORIZATION authenticator;
    PERFORM pg_temp.confere(pg_temp.como(q, format('SELECT ok::text FROM public.cancel_appointment(%L)', pg_temp.id('ag'))) = 'true', q || ' não cancelou');
    RESET SESSION AUTHORIZATION;
  END LOOP;
END $$;

-- 6) quem saiu da equipe perde os dois, mesmo com a ficha ainda ligada à conta
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('ana');
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere(coalesce(pg_temp.como('ana', format('SELECT count(*)::text FROM public.brizu_comissao_dos_profissionais(%L)', pg_temp.id('loja'))), '') = '0',
  'quem saiu da equipe ainda vê a comissão');
SELECT pg_temp.confere(pg_temp.como('ana', format('SELECT error FROM public.cancel_appointment(%L)', pg_temp.id('ag'))) = 'forbidden',
  'quem saiu da equipe ainda cancela');
RESET SESSION AUTHORIZATION;

ROLLBACK;
