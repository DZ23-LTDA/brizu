-- 3482 (item 1.223): o profissional só conclui no dia do atendimento ou depois; quem opera a agenda pode adiantar; a dona vê
-- quem concluiu. Todos os papéis, via authenticator (npm run test:db-local). Roda numa transação e DESFAZ tudo.
-- Contraprova: sem a migração, "profissional, amanhã" passa e o teste reprova.
BEGIN;
-- há estabelecimento em fuso de fora do Brasil, para o dia de lá ser outro: a lista (shops_fuso_chk, 003548) sai só dentro desta
-- transação, que termina em ROLLBACK
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
CREATE TEMP TABLE p (k text PRIMARY KEY, v uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE plpgsql STABLE AS $f$
DECLARE r uuid;
BEGIN
  SELECT v INTO r FROM p WHERE k = _k;
  -- nome errado não pode virar nulo: nulo é um caso da prova
  IF r IS NULL THEN RAISE EXCEPTION 'prova: % não existe', _k; END IF;
  RETURN r;
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', CASE WHEN _quem = 'servidor' THEN json_build_object('role', 'service_role')
    ELSE json_build_object('sub', pg_temp.v(_quem), 'role', 'authenticated') END::text, true);
  EXECUTE 'SET LOCAL ROLE ' || CASE WHEN _quem = 'servidor' THEN 'service_role' ELSE 'authenticated' END;
END $f$;

INSERT INTO p (k) SELECT unnest(ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'barbeiro', 'colega', 'cliente', 'estranho', 'ex',
  'sem_nome', 'loja', 'loja_toquio', 'loja_kiritimati', 'loja_pago', 'prof', 'prof_colega', 'prof_dona', 'prof_toquio', 'prof_kiritimati',
  'prof_pago', 'serv', 'serv_toquio', 'serv_kiritimati', 'serv_pago', 'ficha', 'produto', 'amanha', 'hoje', 'ontem', 'da_dona', 'vira_noite',
  'chegou', 'sem_registro', 'toquio_hoje', 'toquio_amanha', 'kiritimati_hoje', 'kiritimati_amanha', 'pago_hoje', 'pago_amanha']);

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) SELECT v, k || '-3482-' || v || '@teste.invalid' FROM p
 WHERE k IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'barbeiro', 'colega', 'cliente', 'estranho', 'ex', 'sem_nome');
INSERT INTO public.profiles (id, full_name)
SELECT v, CASE k WHEN 'barbeiro' THEN 'Beto' WHEN 'recepcao' THEN 'Rita' WHEN 'dona' THEN 'Dora' ELSE '  ' END FROM p
 WHERE k IN ('dona', 'recepcao', 'barbeiro', 'sem_nome')
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
SELECT pg_temp.v(l.k), ARRAY['barbearia'], pg_temp.v('dona'), 'Prova 3482', 'prova-3482-' || pg_temp.v(l.k), 'pro', 'active',
       now() + interval '10 days', now() + interval '10 days', l.fuso
  FROM (VALUES ('loja', 'America/Sao_Paulo'), ('loja_toquio', 'Asia/Tokyo'), ('loja_kiritimati', 'Pacific/Kiritimati'),
               ('loja_pago', 'Pacific/Pago_Pago')) l(k, fuso);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.v('loja'), pg_temp.v(m.k), m.papel::public.member_role
  FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('admin', 'admin'), ('gerente', 'manager'), ('recepcao', 'reception'),
               ('sem_nome', 'manager'), ('barbeiro', 'professional'), ('colega', 'professional')) m(k, papel);
-- comissão de 40%; a dona também atende
INSERT INTO public.professionals (id, shop_id, name, active, user_id, commission_pct)
VALUES (pg_temp.v('prof'), pg_temp.v('loja'), 'Beto', true, pg_temp.v('barbeiro'), 40),
       (pg_temp.v('prof_colega'), pg_temp.v('loja'), 'Caio', true, pg_temp.v('colega'), 40),
       (pg_temp.v('prof_dona'), pg_temp.v('loja'), 'Dora', true, pg_temp.v('dona'), 40),
       (pg_temp.v('prof_toquio'), pg_temp.v('loja_toquio'), 'T', true, NULL, 40),
       (pg_temp.v('prof_kiritimati'), pg_temp.v('loja_kiritimati'), 'K', true, NULL, 40),
       (pg_temp.v('prof_pago'), pg_temp.v('loja_pago'), 'P', true, NULL, 40);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes)
SELECT pg_temp.v('serv' || s), pg_temp.v('loja' || s), 'Serviço', 50, 30 FROM unnest(ARRAY['', '_toquio', '_kiritimati', '_pago']) s;
INSERT INTO public.clients (id, shop_id, name, phone, user_id)
VALUES (pg_temp.v('ficha'), pg_temp.v('loja'), 'Cliente', '5561990003482', pg_temp.v('cliente'));
INSERT INTO public.products (id, shop_id, name, stock_qty) VALUES (pg_temp.v('produto'), pg_temp.v('loja'), 'Gel', 50);
INSERT INTO public.service_consumption_templates (shop_id, service_id, product_id, expected_quantity)
VALUES (pg_temp.v('loja'), pg_temp.v('serv'), pg_temp.v('produto'), 1);
-- os horários saem do dia do estabelecimento, não do dia UTC; vira_noite começa às 23h30 e termina à 0h30
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, checked_in_at)
SELECT pg_temp.v(a.k), s.id, pg_temp.v(a.prof), pg_temp.v('serv' || a.sufixo), CASE WHEN a.sufixo = '' THEN pg_temp.v('ficha') END,
       i.ini, i.ini + a.dura, 'confirmed', 50, CASE WHEN a.k = 'chegou' THEN now() END
  FROM (VALUES ('amanha', 'prof', '', 1, time '00:35', interval '30 min'), ('hoje', 'prof', '', 0, time '18:00', interval '30 min'),
               ('ontem', 'prof', '', -1, time '10:00', interval '30 min'), ('da_dona', 'prof_dona', '', 1, time '10:00', interval '30 min'),
               ('vira_noite', 'prof', '', 0, time '23:30', interval '60 min'), ('chegou', 'prof', '', -1, time '12:00', interval '30 min'),
               ('sem_registro', 'prof', '', -1, time '14:00', interval '30 min'),
               ('toquio_hoje', 'prof_toquio', '_toquio', 0, time '23:00', interval '30 min'),
               ('toquio_amanha', 'prof_toquio', '_toquio', 1, time '00:05', interval '30 min'),
               ('kiritimati_hoje', 'prof_kiritimati', '_kiritimati', 0, time '23:00', interval '30 min'),
               ('kiritimati_amanha', 'prof_kiritimati', '_kiritimati', 1, time '00:05', interval '30 min'),
               ('pago_hoje', 'prof_pago', '_pago', 0, time '23:00', interval '30 min'),
               ('pago_amanha', 'prof_pago', '_pago', 1, time '00:05', interval '30 min')) a(k, prof, sufixo, dias, hora, dura)
  JOIN public.shops s ON s.id = pg_temp.v('loja' || a.sufixo)
 CROSS JOIN LATERAL (SELECT ((now() AT TIME ZONE s.timezone)::date + a.dias + a.hora) AT TIME ZONE s.timezone AS ini) i;
SET LOCAL session_replication_role = origin;

-- o que uma conclusão lança, contado por fora da função
CREATE FUNCTION pg_temp.efeitos(_apt uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $f$
  SELECT format('comissao=%s receita=%s execucao=%s consumo=%s estoque=%s situacao=%s',
    (SELECT count(*) FROM public.commissions WHERE appointment_id = _apt),
    (SELECT count(*) FROM public.finance_entries WHERE appointment_id = _apt),
    (SELECT count(*) FROM public.appointment_consumption_runs WHERE appointment_id = _apt),
    (SELECT count(*) FROM public.actual_consumptions WHERE appointment_id = _apt),
    (SELECT count(*) FROM public.stock_movements WHERE idempotency_key LIKE 'appt_' || replace(_apt::text, '-', '') || '%'),
    (SELECT status::text FROM public.appointments WHERE id = _apt))
$f$;
-- conclui como o servidor faz, em nome de _quem, e desfaz: cada caso começa do zero
CREATE FUNCTION pg_temp.tenta(_apt text, _quem uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM pg_temp.como('servidor');
  BEGIN
    PERFORM public.complete_appointment_with_consumption(pg_temp.v(_apt), _quem);
    RESET ROLE;
    r := pg_temp.efeitos(pg_temp.v(_apt));
    RAISE EXCEPTION USING ERRCODE = 'ZZ999', MESSAGE = r;
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN r := SQLERRM; WHEN OTHERS THEN r := SQLERRM;
  END;
  RESET ROLE;
  RETURN r;
END $f$;

-- criadas como dono: o authenticator não tem o esquema public, e o corpo SQL é conferido na criação
CREATE FUNCTION pg_temp.quem_concluiu(_apt text) RETURNS text LANGUAGE sql AS $f$
  SELECT count(*) || ':' || coalesce(max(h.quem), 'sistema') || ':' || coalesce(bool_or(h.quem_e_cliente)::text, '-')
    FROM public.brizu_historico_do_atendimento(pg_temp.v(_apt)) h WHERE h.para = 'completed' AND h.evento = 'status'
$f$;
CREATE FUNCTION pg_temp.item(_lista jsonb, _apt text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT i FROM jsonb_array_elements(_lista -> 'itens') i WHERE i ->> 'atendimento' = pg_temp.v(_apt)::text
$f$;
CREATE FUNCTION pg_temp.todos_que_concluiram(_apt text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(coalesce(h.quem, 'sistema'), ',' ORDER BY h.criado_em)
    FROM public.brizu_historico_do_atendimento(pg_temp.v(_apt)) h WHERE h.para = 'completed' AND h.evento = 'status'
$f$;
CREATE FUNCTION pg_temp.linha(_de text, _para text, _depois interval, _quem_concluiu text DEFAULT NULL) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, feito_por, origem, criado_em, detalhes)
  VALUES (pg_temp.v('amanha'), pg_temp.v('loja'), 'status', _de::public.appointment_status, _para::public.appointment_status,
          CASE WHEN _para <> 'completed' THEN pg_temp.v('dona') END, CASE WHEN _para = 'completed' THEN 'servidor' ELSE 'desfazer_conclusao' END,
          clock_timestamp() + _depois, CASE WHEN _quem_concluiu IS NOT NULL THEN jsonb_build_object('concluido_por', pg_temp.v(_quem_concluiu)) END)
$f$;
SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  c_feito constant text := 'comissao=1 receita=1 execucao=1 consumo=1 estoque=1 situacao=completed';
  c_cedo constant text := 'appointment_day_not_reached';
  c_nada constant text := 'comissao=0 receita=0 execucao=0 consumo=0 estoque=0 situacao=confirmed';
  q text; r text; l text;
BEGIN
  -- 1. antes do dia: quem opera a agenda adianta
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    r := pg_temp.tenta('amanha', pg_temp.v(q));
    PERFORM pg_temp.confere(r = c_feito, q || ' deveria adiantar, veio: ' || r);
  END LOOP;
  -- a dona que atende vale como quem opera
  r := pg_temp.tenta('da_dona', pg_temp.v('dona'));
  PERFORM pg_temp.confere(r = c_feito, 'a dona no próprio atendimento, veio: ' || r);
  -- 2. antes do dia: ninguém mais, nem sem dizer quem é
  FOREACH q IN ARRAY ARRAY['barbeiro', 'colega', 'cliente', 'estranho', 'ex'] LOOP
    r := pg_temp.tenta('amanha', pg_temp.v(q));
    PERFORM pg_temp.confere(r = c_cedo, q || ' antes do dia deveria ser recusado, veio: ' || r);
  END LOOP;
  r := pg_temp.tenta('amanha', NULL);
  PERFORM pg_temp.confere(r = c_cedo, 'sem dizer quem conclui, antes do dia, veio: ' || r);
  RESET ROLE;
  PERFORM pg_temp.confere(pg_temp.efeitos(pg_temp.v('amanha')) = c_nada, 'a recusa não lança nada');
  -- 3. no dia (mesmo antes da hora) e depois: o profissional conclui
  FOREACH q IN ARRAY ARRAY['hoje', 'vira_noite', 'ontem'] LOOP
    r := pg_temp.tenta(q, pg_temp.v('barbeiro'));
    PERFORM pg_temp.confere(r = c_feito, 'profissional, atendimento ' || q || ', veio: ' || r);
  END LOOP;
  -- 4. o dia é o do estabelecimento: nos três fusos, 23h de hoje passa e 0h05 de amanhã não. A qualquer hora do relógio, em pelo
  --    menos um deles o dia UTC daria a resposta errada
  FOREACH l IN ARRAY ARRAY['toquio', 'kiritimati', 'pago'] LOOP
    r := pg_temp.tenta(l || '_hoje', pg_temp.v('barbeiro'));
    PERFORM pg_temp.confere(r LIKE '%situacao=completed', l || ', hoje às 23h, veio: ' || r);
    r := pg_temp.tenta(l || '_amanha', pg_temp.v('barbeiro'));
    PERFORM pg_temp.confere(r = c_cedo, l || ', amanhã à 0h05, veio: ' || r);
  END LOOP;
  -- 5. ninguém da API chama a função direto
  PERFORM pg_temp.como('barbeiro');
  BEGIN
    PERFORM public.complete_appointment_with_consumption(pg_temp.v('ontem'), pg_temp.v('dona'));
    r := 'passou';
  EXCEPTION WHEN insufficient_privilege THEN r := 'sem permissão';
  END;
  PERFORM pg_temp.confere(r = 'sem permissão', 'o profissional não conclui em nome da dona pela API');
  RESET ROLE;
END $$;

-- 6. agora de verdade: a recepção adianta o de amanhã, o profissional conclui os dele
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como('servidor');
  PERFORM public.complete_appointment_with_consumption(pg_temp.v('amanha'), pg_temp.v('recepcao'));
  PERFORM public.complete_appointment_with_consumption(pg_temp.v('chegou'), pg_temp.v('barbeiro'));
  PERFORM public.complete_appointment_with_consumption(pg_temp.v('ontem'), pg_temp.v('sem_nome'));
  PERFORM public.complete_appointment_with_consumption(pg_temp.v('sem_registro'), NULL);
  -- repetir continua respondendo "já estava", mesmo para quem não poderia adiantar
  SELECT * INTO r FROM public.complete_appointment_with_consumption(pg_temp.v('amanha'), pg_temp.v('barbeiro'));
  PERFORM pg_temp.confere(r.idempotent_hit, 'repetir a conclusão responde que já estava concluído');
  RESET ROLE;
END $$;

-- 7. o histórico diz quem concluiu; sem registro, continua sem nome
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'barbeiro'] LOOP
    PERFORM pg_temp.como(q);
    r := concat_ws(' ', pg_temp.quem_concluiu('amanha'), pg_temp.quem_concluiu('chegou'), pg_temp.quem_concluiu('ontem'),
                   pg_temp.quem_concluiu('sem_registro'));
    PERFORM pg_temp.confere(r = '1:Rita:false 1:Beto:false 1:Equipe:false 1:sistema:false', q || ' no histórico, veio: ' || r);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['colega', 'cliente', 'estranho', 'ex'] LOOP
    PERFORM pg_temp.como(q);
    r := pg_temp.quem_concluiu('amanha');
    PERFORM pg_temp.confere(r = '0:sistema:-', q || ' não lê o histórico, veio: ' || r);
  END LOOP;
  RESET ROLE;
END $$;

-- 8. a conferência da comissão: só a dona e a sócia recebem quem concluiu
DO $$
DECLARE q text; v jsonb; r text; v_agora text;
BEGIN
  v_agora := to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI');
  FOREACH q IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.como(q);
    v := public.brizu_comissoes_lista(pg_temp.v('loja'), pg_temp.v('prof'));
    PERFORM pg_temp.confere(jsonb_array_length(v -> 'itens') = 4, q || ': as quatro comissões, uma vez cada');
    PERFORM pg_temp.confere(pg_temp.item(v, 'amanha') @> jsonb_build_object('concluido_por', 'Rita', 'concluido_em', v_agora, 'sem_chegada', true),
      q || ' vê a recepção, veio: ' || coalesce(pg_temp.item(v, 'amanha')::text, 'nada'));
    PERFORM pg_temp.confere(pg_temp.item(v, 'chegou') @> '{"concluido_por": "Beto", "sem_chegada": false}', q || ' vê o profissional e a chegada');
    PERFORM pg_temp.confere(pg_temp.item(v, 'ontem') ->> 'concluido_por' = 'Equipe', q || ': quem não tem nome vira Equipe');
    PERFORM pg_temp.confere(pg_temp.item(v, 'sem_registro') -> 'concluido_por' = 'null'::jsonb, q || ': sem registro, nenhum nome');
  END LOOP;
  -- o profissional lê a própria lista, sem esses campos
  PERFORM pg_temp.como('barbeiro');
  v := public.brizu_comissoes_lista(pg_temp.v('loja'));
  PERFORM pg_temp.confere(jsonb_array_length(v -> 'itens') = 4, 'o profissional lê as próprias comissões');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v -> 'itens') i
    WHERE i ?| ARRAY['concluido_por', 'concluido_em', 'sem_chegada']), 'o profissional não recebe quem concluiu');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'barbeiro', 'colega', 'cliente', 'estranho', 'ex'] LOOP
    PERFORM pg_temp.como(q);
    BEGIN
      PERFORM public.brizu_comissoes_lista(pg_temp.v('loja'), pg_temp.v('prof'));
      r := 'leu';
    EXCEPTION WHEN insufficient_privilege THEN r := 'recusado';
    END;
    PERFORM pg_temp.confere(r = 'recusado', q || ' não lê a comissão de outra pessoa');
  END LOOP;
  RESET ROLE;
END $$;

-- 9. conclusão desfeita: cada linha "Concluído" mantém quem a fez. A 20261124003540 apaga o registro e guarda a pessoa na linha
--    que desfaz; aqui isso é escrito à mão, para a prova valer também sem ela
RESET SESSION AUTHORIZATION;
DELETE FROM public.appointment_consumption_runs WHERE appointment_id = pg_temp.v('amanha');
SELECT pg_temp.linha('completed', 'confirmed', '1 minute', 'recepcao');
SET SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.como('dona');
  PERFORM pg_temp.confere(pg_temp.todos_que_concluiram('amanha') = 'Rita', 'desfeita, a linha mantém quem concluiu, veio: ' || pg_temp.todos_que_concluiram('amanha'));
  RESET ROLE;
END $$;
RESET SESSION AUTHORIZATION;
-- outra pessoa conclui de novo, e essa conclusão também é desfeita; uma terceira, sem registro, fica sem nome
SELECT pg_temp.linha('confirmed', 'completed', '2 minutes');
SELECT pg_temp.linha('completed', 'confirmed', '3 minutes', 'barbeiro');
SELECT pg_temp.linha('confirmed', 'completed', '4 minutes');
SET SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.como('dona');
  PERFORM pg_temp.confere(pg_temp.todos_que_concluiram('amanha') = 'Rita,Beto,sistema', 'uma pessoa não toma a linha da outra, veio: ' || pg_temp.todos_que_concluiram('amanha'));
  RESET ROLE;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
