-- Trocar o profissional do atendimento (A1b, migração 20261124003025), por papel, pela API de verdade.
--   brizu_mover_atendimento: o destino precisa ATENDER o serviço (professional_services, a regra das reservas);
--     código PROFISSIONAL_NAO_ATENDE; destino inativo ou de outra loja: PROFISSIONAL_INVALIDO; conflito de horário
--     do destino: HORARIO_OCUPADO; o profissional (dono ou colega) não troca; loja sem NENHUM vínculo cadastrado não atende nada (mesma regra das reservas); mesmo
--     profissional e mesmo horário segue idempotente;
--   brizu_historico_do_atendimento: o evento de horário traz os NOMES do profissional de antes e de depois e se o
--     horário também mudou.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid(); v_beto_u uuid := gen_random_uuid();
  v_colega_u uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid(); v_dona_s uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_s uuid;
  v_beto uuid; v_colega uuid; v_cris uuid; v_dani uuid; v_eli uuid; v_fabi uuid; v_gui uuid; v_hugo uuid;
  v_corte uuid; v_barba uuid; v_corte_s uuid; v_cli uuid; v_cli_s uuid; v_amanha timestamptz;
  v_id uuid; x record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-troca-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_recep, v_beto_u, v_colega_u, v_dona_b, v_dona_s]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova troca A', 'prova-troca-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova troca B', 'prova-troca-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- loja S: nenhum vínculo profissional-serviço cadastrado
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_s, 'Prova troca S', 'prova-troca-s-' || replace(v_dona_s::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_s;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_beto_u, 'professional'),
    (v_loja, v_colega_u, 'professional'), (v_loja_b, v_dona_b, 'owner'), (v_loja_s, v_dona_s, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Beto', v_beto_u, true) RETURNING id INTO v_beto;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Colega', v_colega_u, true) RETURNING id INTO v_colega;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Cris', true) RETURNING id INTO v_cris;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Dani', true) RETURNING id INTO v_dani;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Eli', false) RETURNING id INTO v_eli;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_b, 'Fabi', true) RETURNING id INTO v_fabi;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_s, 'Gui', true) RETURNING id INTO v_gui;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_s, 'Hugo', true) RETURNING id INTO v_hugo;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Barba', 40, 30) RETURNING id INTO v_barba;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_s, 'Corte', 80, 60) RETURNING id INTO v_corte_s;
  -- quem faz o Corte: Beto, Colega, Cris, Eli (inativo). Dani faz só Barba.
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT v_loja, p, v_corte FROM unnest(ARRAY[v_beto, v_colega, v_cris, v_eli]) AS p;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_dani, v_barba);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000501') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_s, 'Cliente S', '11900000502') RETURNING id INTO v_cli_s;
  v_amanha := date_trunc('day', now()) + interval '1 day 13 hours';
  -- atendimentos de teste (todos amanhã; um por horário; do Beto, salvo indicação)
  FOR x IN SELECT * FROM (VALUES
    ('T1', 0, 'corte'), ('T2', 2, 'corte'), ('T3', 4, 'corte'), ('T4', 6, 'corte'), ('T5', 8, 'corte'),
    ('T6', 10, 'corte'), ('T7', 12, 'corte')
  ) AS t(n, h, serv) LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_beto, v_corte, v_cli,
            v_amanha + x.h * interval '1 hour', v_amanha + x.h * interval '1 hour' + interval '1 hour', 'confirmed', 80)
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES (x.n, v_id);
  END LOOP;
  -- a Cris já está ocupada às 15h (+2h do T... = horário de T4+0): conflito
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_cris, v_corte, v_cli, v_amanha + interval '6 hours', v_amanha + interval '7 hours', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('CRIS_OCUPADA', v_id);
  -- loja S: um atendimento do Gui, que o Hugo "faria" se houvesse vínculo (não há nenhum)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_s, v_gui, v_corte_s, v_cli_s, v_amanha, v_amanha + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('S1', v_id);
  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('beto_u', v_beto_u), ('colega_u', v_colega_u),
    ('dona_b', v_dona_b), ('dona_s', v_dona_s), ('beto', v_beto), ('cris', v_cris), ('dani', v_dani), ('eli', v_eli),
    ('fabi', v_fabi), ('hugo', v_hugo), ('colega', v_colega);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.inicio(_n text) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT starts_at FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n) $f$;
CREATE FUNCTION pg_temp.quem(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT p.name FROM public.appointments a JOIN public.professionals p ON p.id = a.professional_id
   WHERE a.id = (SELECT id FROM ids WHERE nome = _n) $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.inicio(text), pg_temp.quem(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== a dona e a recepção trocam; o destino atende o serviço
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T1'), pg_temp.id('cris'), pg_temp.inicio('T1'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT (r ->> 'idempotente')::boolean, 'a dona deveria trocar T1 para a Cris, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('T1') = 'Cris', 'T1 deveria ficar com a Cris');
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mover_atendimento(pg_temp.id('T2'), pg_temp.id('colega'), pg_temp.inicio('T2'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.quem('T2') = 'Colega', 'a recepção deveria trocar T2 para o Colega, veio ' || r::text);
END $$;

-- ===== o destino NÃO atende o serviço, está inativo ou é de outra loja
DO $$
DECLARE r jsonb; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('dani', 'PROFISSIONAL_NAO_ATENDE', 'a Dani (só faz Barba)'),
    ('eli', 'PROFISSIONAL_INVALIDO', 'a Eli, inativa'),
    ('fabi', 'PROFISSIONAL_INVALIDO', 'a Fabi, de outra loja')
  ) AS t(prof, codigo, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    r := public.brizu_mover_atendimento(pg_temp.id('T3'), pg_temp.id(c.prof), pg_temp.inicio('T3'), true, true);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = c.codigo, c.descricao || ' deveria dar ' || c.codigo || ', veio ' || r::text);
    PERFORM pg_temp.confere(pg_temp.quem('T3') = 'Beto', 'T3 não pode mudar de profissional por ' || c.descricao);
  END LOOP;
END $$;

-- ===== conflito de horário do destino, e idempotência com o mesmo profissional
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T4'), pg_temp.id('cris'), pg_temp.inicio('T4'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'HORARIO_OCUPADO', 'a Cris está ocupada neste horário, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('T4') = 'Beto', 'T4 não muda no conflito');
  -- mesmo profissional e mesmo horário: idempotente, sem conferir vínculo
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T4'), pg_temp.id('beto'), pg_temp.inicio('T4'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'idempotente')::boolean, 'mesmo profissional e horário é idempotente, veio ' || r::text);
END $$;

-- ===== o profissional (dono ou colega) não troca; quem é de outra loja não vê
DO $$
DECLARE r jsonb; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES ('beto_u', 'o profissional dono do atendimento'), ('colega_u', 'o colega'), ('dona_b', 'a dona de outra loja')) AS t(quem, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id(c.quem));
    r := public.brizu_mover_atendimento(pg_temp.id('T5'), pg_temp.id('cris'), pg_temp.inicio('T5'), true, true);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', c.descricao || ' não troca (NAO_ENCONTRADO), veio ' || r::text);
    PERFORM pg_temp.confere(pg_temp.quem('T5') = 'Beto', 'T5 não muda por ' || c.descricao);
  END LOOP;
END $$;

-- ===== trocar o profissional E o horário
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T6'), pg_temp.id('cris'), pg_temp.inicio('T6') + interval '30 minutes', true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.quem('T6') = 'Cris', 'troca de profissional e horário, veio ' || r::text);
END $$;

-- ===== loja SEM nenhum vínculo cadastrado: ninguém atende (a regra das reservas)
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona_s'));
  r := public.brizu_mover_atendimento(pg_temp.id('S1'), pg_temp.id('hugo'), pg_temp.inicio('S1'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'PROFISSIONAL_NAO_ATENDE', 'loja sem vínculos: o Hugo não atende, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('S1') = 'Gui', 'S1 não muda');
END $$;

-- ===== o histórico diz de quem para quem
DO $$
DECLARE r record; n int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T1')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional = 'Beto' AND r.para_profissional = 'Cris' AND r.mudou_horario IS FALSE,
    'T1: histórico deveria dizer Beto -> Cris sem mudar o horário, veio ' || coalesce(row_to_json(r)::text, 'nada'));
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T6')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional = 'Beto' AND r.para_profissional = 'Cris' AND r.mudou_horario IS TRUE,
    'T6: troca e horário, veio ' || coalesce(row_to_json(r)::text, 'nada'));
  -- o quem fez é o nome (a dona não tem profile aqui: "Equipe"), nunca o uuid
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(pg_temp.id('T1')) h WHERE h.quem IS NOT NULL AND h.quem ~* '^[0-9a-f-]{36}$';
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'o histórico nunca devolve uuid no lugar do nome');
  -- movimento só de horário (mesmo profissional): sem nomes
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.brizu_mover_atendimento(pg_temp.id('T7'), pg_temp.id('beto'), pg_temp.inicio('T7') + interval '15 minutes', true, true);
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T7')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional IS NULL AND r.para_profissional IS NULL AND r.mudou_horario IS TRUE,
    'T7: só o horário mudou, sem nomes de profissional, veio ' || coalesce(row_to_json(r)::text, 'nada'));
END $$;

-- ===== o que o aviso à equipe lê (src/lib/infra/push-da-equipe.server.ts): cada mudança grava um evento com o
-- estado inteiro, quem fez e uma versão maior, e a linha da fila aponta para ele
DO $$
DECLARE r jsonb; e record; antes record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mover_atendimento(pg_temp.id('T6'), pg_temp.id('colega'), pg_temp.inicio('T6'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'segunda troca de T6, veio ' || r::text);
  RESET SESSION AUTHORIZATION;
  SELECT * INTO e FROM public.domain_events WHERE aggregate_id = pg_temp.id('T6') ORDER BY version DESC LIMIT 1;
  SELECT * INTO antes FROM public.domain_events WHERE aggregate_id = pg_temp.id('T6') AND version < e.version ORDER BY version DESC LIMIT 1;
  PERFORM pg_temp.confere(e.event_type = 'APPOINTMENT_UPDATED' AND e.payload ->> 'professional_id' = pg_temp.id('colega')::text,
    'o evento traz o profissional novo');
  PERFORM pg_temp.confere(antes.payload ->> 'professional_id' = pg_temp.id('cris')::text, 'o evento anterior traz quem perdeu o horário');
  PERFORM pg_temp.confere(e.payload ?& ARRAY['service_id', 'client_id', 'starts_at', 'ends_at', 'status'], 'o evento traz o estado inteiro');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events o
    WHERE o.event_id = e.id AND o.channel = 'push' AND o.payload ->> 'appointment_id' = pg_temp.id('T6')::text) = 1,
    'um push na fila, ligado ao evento');
  PERFORM pg_temp.confere(e.autor = pg_temp.id('recep'), 'o evento diz quem fez');
END $$;

-- ===== o preço combinado não muda sozinho (20261124003443)
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_loja uuid; v_corte uuid; v_mechas uuid; v_iva uuid; v_id uuid; x record;
BEGIN
  SELECT shop_id, service_id INTO v_loja, v_corte FROM public.appointments WHERE id = pg_temp.id('T7');
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Iva', true) RETURNING id INTO v_iva;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, preco_tipo)
  VALUES (v_loja, 'Mechas', 200, 60, 'a_partir_de') RETURNING id INTO v_mechas;
  -- a Iva cobra 120 e leva 90 minutos no Corte; nas Mechas, a partir de 250, no mesmo tempo
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
  VALUES (v_loja, v_iva, v_corte, 120, 90), (v_loja, v_iva, v_mechas, 250, NULL), (v_loja, pg_temp.id('beto'), v_mechas, NULL, NULL);
  INSERT INTO ids VALUES ('iva', v_iva);
  UPDATE public.professionals SET commission_pct = 10 WHERE id = v_iva;
  SET LOCAL session_replication_role = replica;
  FOR x IN SELECT * FROM (VALUES ('V1', 0, false, 70), ('V2', 3, false, 80), ('V3', 6, true, 200), ('V4', 9, false, 80), ('V5', 12, false, 80), ('V6', 15, false, 80),
    ('V7', 18, false, 60), ('V8', 21, false, 70), ('V9', 24, false, 80), ('V10', 27, false, 80)) AS t(n, h, mechas, preco) LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, preco_a_confirmar)
    SELECT v_loja, pg_temp.id('beto'), CASE WHEN x.mechas THEN v_mechas ELSE v_corte END, a.client_id,
           date_trunc('day', now()) + interval '3 days' + x.h * interval '1 hour', date_trunc('day', now()) + interval '3 days' + (x.h + 1) * interval '1 hour',
           'confirmed', x.preco, x.mechas
      FROM public.appointments a WHERE a.id = pg_temp.id('T7')
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES (x.n, v_id);
  END LOOP;
  -- a Iva ocupada 75 minutos depois do começo de V4: cabe em 60, não em 90
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT a.shop_id, v_iva, a.service_id, a.client_id, a.starts_at + interval '75 minutes', a.starts_at + interval '2 hours', 'confirmed', 80
    FROM public.appointments a WHERE a.id = pg_temp.id('V4');
  -- V5 pago online: 100, com 0 devolvido. V6 com comanda aberta
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, status, provider)
  VALUES (v_loja, pg_temp.id('V5'), 10000, 'PIX', 'PAID', 'WOOVI');
  INSERT INTO public.comandas (shop_id, appointment_id) VALUES (v_loja, pg_temp.id('V6'));
  SET LOCAL session_replication_role = origin;
END $$;
CREATE FUNCTION pg_temp.troca(_n text, _valor text DEFAULT NULL, _visto jsonb DEFAULT NULL, _prof text DEFAULT 'iva') RETURNS jsonb
LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id(_n), pg_temp.id(_prof), pg_temp.inicio(_n), true, true, _valor, _visto);
  RESET ROLE;
  RETURN r;
END $f$;
-- quem atende, valor, marca e minutos gravados
CREATE FUNCTION pg_temp.como_ficou(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT p.name || ':' || trim_scale(a.price) || ':' || a.preco_a_confirmar || ':' || round(extract(epoch FROM a.ends_at - a.starts_at) / 60)
    FROM public.appointments a JOIN public.professionals p ON p.id = a.professional_id WHERE a.id = (SELECT id FROM ids WHERE nome = _n) $f$;
CREATE FUNCTION pg_temp.motivo(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT motivo FROM public.appointment_status_history WHERE appointment_id = (SELECT id FROM ids WHERE nome = _n) AND evento = 'horario' $f$;
GRANT EXECUTE ON FUNCTION pg_temp.troca(text, text, jsonb, text), pg_temp.como_ficou(text), pg_temp.motivo(text) TO PUBLIC;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r jsonb; t jsonb; c text;
BEGIN
  -- pergunta e não grava
  r := pg_temp.troca('V1');
  PERFORM pg_temp.confere(r ->> 'code' = 'VALOR_DIFERENTE'
    AND (r -> 'troca') @> '{"valor_atual":70,"valor_novo":120,"tipo_novo":"fixo","muda_valor":true,"minutos_atual":60,"minutos_novo":90,"muda_minutos":true,"pago":0}',
    'V1 devia perguntar com os dois valores, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.como_ficou('V1') = 'Beto:70:false:60', 'V1 mudou sem escolha: ' || pg_temp.como_ficou('V1'));
  -- a escolha só vale para o que a tela mostrou: qualquer um dos números que mudou pergunta de novo
  t := r -> 'troca';
  FOREACH c IN ARRAY ARRAY['valor_atual', 'valor_novo', 'minutos_novo', 'pago'] LOOP
    PERFORM pg_temp.confere(pg_temp.troca('V1', 'manter', t || jsonb_build_object(c, 1)) ->> 'code' = 'VALOR_DIFERENTE', c || ' visto antigo devia perguntar de novo');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.troca('V1', 'usar') ->> 'code' = 'VALOR_DIFERENTE', 'escolha sem o que foi visto devia perguntar de novo');
  PERFORM pg_temp.confere(pg_temp.troca('V1', 'outro', t) ->> 'code' = 'DADOS_INVALIDOS', 'escolha que não existe');
  -- manter: o combinado fica, a duração é a da Iva, e o histórico conta
  r := pg_temp.troca('V1', 'manter', t);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V1') = 'Iva:70:false:90', 'manter: ' || r::text || ' ' || pg_temp.como_ficou('V1'));
  PERFORM pg_temp.confere(pg_temp.motivo('V1') = 'valor mantido em R$ 70,00; o do novo profissional seria R$ 120,00', 'histórico do manter: ' || coalesce(pg_temp.motivo('V1'), 'nada'));
  -- repetir o mesmo pedido não é erro; quem queria o outro valor fica sabendo que a troca já foi feita sem ele
  PERFORM pg_temp.confere((pg_temp.troca('V1', 'manter', t) ->> 'idempotente')::boolean, 'repetir o manter');
  PERFORM pg_temp.confere(pg_temp.troca('V1', 'usar', t) ->> 'code' = 'JA_TROCADO', 'outra pessoa já trocou mantendo o valor');
  -- usar
  r := pg_temp.troca('V2', 'usar', pg_temp.troca('V2') -> 'troca');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V2') = 'Iva:120:false:90', 'usar: ' || r::text || ' ' || pg_temp.como_ficou('V2'));
  PERFORM pg_temp.confere(pg_temp.motivo('V2') = 'valor trocado de R$ 80,00 para R$ 120,00', 'histórico do usar: ' || coalesce(pg_temp.motivo('V2'), 'nada'));
  -- a partir de, ainda por confirmar: usar troca o mínimo e continua por confirmar
  r := pg_temp.troca('V3');
  PERFORM pg_temp.confere(r ->> 'code' = 'VALOR_DIFERENTE' AND NOT (r -> 'troca' ->> 'muda_minutos')::boolean, 'V3 devia perguntar só o valor, veio ' || r::text);
  r := pg_temp.troca('V3', 'usar', r -> 'troca');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V3') = 'Iva:250:true:60', 'a partir de: ' || r::text || ' ' || pg_temp.como_ficou('V3'));
  -- o conflito é conferido com a duração nova, antes de perguntar
  r := pg_temp.troca('V4');
  PERFORM pg_temp.confere(r ->> 'code' = 'HORARIO_OCUPADO' AND r ->> 'minutos' = '90', 'V4 não cabe em 90 minutos, veio ' || r::text);
  -- pago online aparece, e nada é devolvido
  r := pg_temp.troca('V5');
  PERFORM pg_temp.confere((r -> 'troca' ->> 'pago')::numeric = 100, 'V5 devia mostrar o pago, veio ' || r::text);
  -- com comanda, o preço não está em jogo: pergunta só a duração, e "usar" não passa
  r := pg_temp.troca('V6');
  PERFORM pg_temp.confere(r ->> 'code' = 'VALOR_DIFERENTE' AND NOT (r -> 'troca' ->> 'muda_valor')::boolean, 'V6 com comanda, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.troca('V6', 'usar', r -> 'troca') ->> 'code' = 'VALOR_DIFERENTE', 'V6: usar com comanda aberta');
  r := pg_temp.troca('V6', 'manter', r -> 'troca');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V6') = 'Iva:80:false:90' AND pg_temp.motivo('V6') IS NULL, 'V6 manter: ' || pg_temp.como_ficou('V6'));
  -- desconto combinado e cadastro igual nos dois: troca sem perguntar, e o desconto fica
  r := pg_temp.troca('V7', _prof => 'colega');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V7') = 'Colega:60:false:60' AND pg_temp.motivo('V7') IS NULL, 'desconto com cadastro igual: ' || r::text || ' ' || pg_temp.como_ficou('V7'));
  -- desfazer depois do manter: pergunta de novo (70 combinado, 80 no cadastro do Beto), e o combinado volta com a duração dele
  r := pg_temp.troca('V8', 'manter', pg_temp.troca('V8') -> 'troca');
  PERFORM pg_temp.confere(pg_temp.como_ficou('V8') = 'Iva:70:false:90', 'V8 com a Iva: ' || pg_temp.como_ficou('V8'));
  r := pg_temp.troca('V8', _prof => 'beto');
  PERFORM pg_temp.confere((r -> 'troca') @> '{"valor_atual":70,"valor_novo":80,"minutos_atual":90,"minutos_novo":60}', 'V8 desfeito devia perguntar, veio ' || r::text);
  r := pg_temp.troca('V8', 'manter', r -> 'troca', 'beto');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V8') = 'Beto:70:false:60', 'V8 desfeito: ' || r::text || ' ' || pg_temp.como_ficou('V8'));
  -- desfazer depois do usar: o valor de antes volta só com "usar"
  r := pg_temp.troca('V9', 'usar', pg_temp.troca('V9') -> 'troca');
  -- outra pessoa, com a pergunta ainda aberta, escolheu manter 80 e levar para outro horário: não pode dizer que deu certo
  t := '{"valor_atual":80,"atual_a_confirmar":false,"valor_novo":120,"tipo_novo":"fixo"}';
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('V9'), pg_temp.id('iva'), pg_temp.inicio('V9') + interval '30 minutes', true, true, 'manter', t);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'JA_TROCADO' AND pg_temp.como_ficou('V9') = 'Iva:120:false:90', 'V9 já trocado por outra pessoa, veio ' || r::text);
  -- se as duas escolheram o mesmo valor, só falta mudar o horário
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('V9'), pg_temp.id('iva'), pg_temp.inicio('V9') + interval '30 minutes', true, true, 'usar', t);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V9') = 'Iva:120:false:90', 'V9 com a mesma escolha, veio ' || r::text);
  r := pg_temp.troca('V9', _prof => 'beto');
  PERFORM pg_temp.confere((r -> 'troca') @> '{"valor_atual":120,"valor_novo":80}', 'V9 desfeito devia perguntar, veio ' || r::text);
  r := pg_temp.troca('V9', 'usar', r -> 'troca', 'beto');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.como_ficou('V9') = 'Beto:80:false:60', 'V9 desfeito: ' || r::text || ' ' || pg_temp.como_ficou('V9'));
END $$;

-- ===== duas pessoas no mesmo atendimento: quem repete um pedido antigo não desfaz o que a outra fez
RESET SESSION AUTHORIZATION;
CREATE FUNCTION pg_temp.gravado(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT pg_temp.como_ficou(_n) || ' ' || a.starts_at || ' ' || (SELECT count(*) FROM public.appointment_status_history h WHERE h.appointment_id = a.id)
         || ' ' || (SELECT count(*) FROM public.domain_events e WHERE e.aggregate_id = a.id)
    FROM public.appointments a WHERE a.id = (SELECT id FROM ids WHERE nome = _n) $f$;
-- o Beto atende às _em; a pessoa viu isso e pede outro profissional e outro começo
CREATE FUNCTION pg_temp.pede(_quem text, _prof text, _inicio timestamptz, _viu_prof text, _viu_inicio timestamptz) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  r := public.brizu_mover_atendimento(_appointment_id => pg_temp.id('V7'), _professional_id => pg_temp.id(_prof), _starts_at => _inicio,
    _confirmar_google => true, _confirmar_expediente => true, _profissional_visto => pg_temp.id(_viu_prof), _inicio_visto => _viu_inicio);
  RESET ROLE;
  RETURN coalesce(r ->> 'code', CASE WHEN (r ->> 'idempotente')::boolean THEN 'já estava' ELSE 'ok' END);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.gravado(text), pg_temp.pede(text, text, timestamptz, text, timestamptz) TO PUBLIC;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE h timestamptz := pg_temp.inicio('V7'); meia interval := interval '30 minutes'; antes text; v text;
BEGIN
  -- o V7 está com a Colega. A recepção troca para o Beto, meia hora depois, e a resposta se perde
  v := pg_temp.pede('recep', 'beto', h + meia, 'colega', h);
  PERFORM pg_temp.confere(v = 'ok', 'a primeira troca: ' || v);
  antes := pg_temp.gravado('V7');
  v := pg_temp.pede('recep', 'beto', h + meia, 'colega', h);
  PERFORM pg_temp.confere(v = 'já estava' AND pg_temp.gravado('V7') = antes, 'repetir sem ninguém no meio não grava nem avisa: ' || v);
  -- a dona, que viu o Beto, leva para outro horário: repetir não traz de volta
  v := pg_temp.pede('dona', 'beto', h + meia * 2, 'beto', h + meia);
  PERFORM pg_temp.confere(v = 'ok', 'a dona muda o horário: ' || v);
  antes := pg_temp.gravado('V7');
  v := pg_temp.pede('recep', 'beto', h + meia, 'colega', h);
  PERFORM pg_temp.confere(v = 'OUTRA_PESSOA_MUDOU' AND pg_temp.gravado('V7') = antes, 'repetir desfez o horário da dona: ' || v);
  -- a dona devolve para a Colega em outro horário: repetir não troca o profissional de novo
  v := pg_temp.pede('dona', 'colega', h + meia * 2, 'beto', h + meia * 2);
  PERFORM pg_temp.confere(v = 'ok', 'a dona troca o profissional: ' || v);
  antes := pg_temp.gravado('V7');
  v := pg_temp.pede('recep', 'beto', h + meia * 2, 'beto', h + meia);
  PERFORM pg_temp.confere(v = 'OUTRA_PESSOA_MUDOU' AND pg_temp.gravado('V7') = antes, 'repetir desfez o profissional da dona: ' || v);
  -- depois de conferir como ficou, a troca vale
  v := pg_temp.pede('recep', 'beto', h + meia * 2, 'colega', h + meia * 2);
  PERFORM pg_temp.confere(v = 'ok', 'depois de conferir: ' || v);
END $$;

-- ===== quem vê os dois valores e troca, papel por papel
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_loja uuid; v_loja_b uuid; n text;
BEGIN
  SELECT shop_id INTO v_loja FROM public.appointments WHERE id = pg_temp.id('V10');
  SELECT id INTO v_loja_b FROM public.shops WHERE owner_id = pg_temp.id('dona_b');
  FOREACH n IN ARRAY ARRAY['socia', 'admin', 'gerente', 'cliente', 'estranho', 'ex_recep', 'recep_b'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(n), 'prova-troca-' || pg_temp.id(n) || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('ex_recep'), 'reception'), (v_loja_b, pg_temp.id('recep_b'), 'reception');
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex_recep');
  -- o atendimento é do próprio cliente
  INSERT INTO ids SELECT 'ficha', client_id FROM public.appointments WHERE id = pg_temp.id('V10');
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET auth_user_id = pg_temp.id('cliente') WHERE id = pg_temp.id('ficha');
  SET LOCAL session_replication_role = origin;
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r jsonb; t jsonb; q text; ficou text;
BEGIN
  t := pg_temp.troca('V10') -> 'troca';
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recep'] LOOP
    PERFORM pg_temp.como(pg_temp.id(q));
    r := public.brizu_mover_atendimento(pg_temp.id('V10'), pg_temp.id('iva'), pg_temp.inicio('V10'), true, true);
    PERFORM pg_temp.confere(r ->> 'code' = 'VALOR_DIFERENTE', q || ' devia ver os dois valores, veio ' || r::text);
    -- troca de verdade, desfeita para a próxima pessoa
    BEGIN
      r := public.brizu_mover_atendimento(pg_temp.id('V10'), pg_temp.id('iva'), pg_temp.inicio('V10'), true, true, 'usar', t);
      ficou := pg_temp.como_ficou('V10');
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
    RESET ROLE;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND ficou = 'Iva:120:false:90', q || ' devia trocar, veio ' || r::text || ' ' || ficou);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['beto_u', 'colega_u', 'cliente', 'estranho', 'ex_recep', 'dona_b', 'recep_b'] LOOP
    PERFORM pg_temp.como(pg_temp.id(q));
    r := public.brizu_mover_atendimento(pg_temp.id('V10'), pg_temp.id('iva'), pg_temp.inicio('V10'), true, true);
    PERFORM pg_temp.confere(r = '{"ok":false,"code":"NAO_ENCONTRADO"}', q || ' não vê valor nenhum, veio ' || r::text);
    r := public.brizu_mover_atendimento(pg_temp.id('V10'), pg_temp.id('iva'), pg_temp.inicio('V10'), true, true, 'usar', t);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO' AND pg_temp.como_ficou('V10') = 'Beto:80:false:60', q || ' não troca, veio ' || r::text);
  END LOOP;
END $$;

-- a comissão é de quem atendeu, sobre o valor escolhido
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v text;
BEGIN
  -- quem conclui é o servidor
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.appointments SET status = 'completed' WHERE id IN (pg_temp.id('V1'), pg_temp.id('V2'));
  SELECT string_agg(i.nome || ':' || p.name || ':' || trim_scale(c.amount), ' ' ORDER BY i.nome) INTO v
    FROM public.commissions c JOIN ids i ON i.id = c.appointment_id JOIN public.professionals p ON p.id = c.professional_id;
  PERFORM pg_temp.confere(v = 'V1:Iva:7 V2:Iva:12', 'comissão depois da troca (manter 70, usar 120): ' || coalesce(v, 'nenhuma'));
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;

-- detalhes corrompido (id com 36 caracteres de hex e hífen fora do formato de uuid): o histórico segue sem erro e sem nomes
RESET SESSION AUTHORIZATION;
DO $$
DECLARE r record; v_loja uuid;
BEGIN
  SELECT shop_id INTO v_loja FROM public.appointments WHERE id = pg_temp.id('T7');
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (pg_temp.id('T7'), v_loja, 'horario', 'confirmed', 'confirmed', 'painel',
          jsonb_build_object('de', jsonb_build_object('professional_id', repeat('-', 36)),
                             'para', jsonb_build_object('professional_id', repeat('a', 36))));
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(pg_temp.id('T7')) h
   WHERE h.de_profissional IS NOT NULL OR h.para_profissional IS NOT NULL;
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'id corrompido no detalhes não vira nome nem erro');
END $$;

RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean, text, jsonb, uuid, timestamptz, boolean)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean, text, jsonb, uuid, timestamptz, boolean)', 'EXECUTE'),
    'só authenticated executa brizu_mover_atendimento');
  RAISE NOTICE 'OK: trocar o profissional';
END $$;

ROLLBACK;
