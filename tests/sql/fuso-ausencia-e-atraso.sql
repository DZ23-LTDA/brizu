-- Prova da 20261124003581 (item 1.309): a troca de fuso leva a ausência do profissional e o atraso.
--   T1 troca ANTES de usar o atraso; T2 troca DEPOIS: a hora combinada anda junto e os 30 minutos continuam contados dela;
--   T3 o aviso que já saiu não sai de novo, e o que esperava na fila sai com a hora nova;
--   T4 ausência pedida, aprovada e a de hoje (já começada): mesma hora do relógio, igual ao bloqueio; o resto fica parado;
--   T5 fora da transação da troca o atraso não anda: outra mudança de hora o encerra, como antes;
--   T6 a guarda da ausência só recusa (40P01, fuso_mudou): não converte nada.
-- Sem a 3581, T2 reprova (a linha do atraso é apagada) e T4 reprova (a ausência fica no fuso antigo).
-- A prova inteira é UMA transação, e depois de uma troca o banco ainda acha que está trocando. Por isso cada troca apaga a
-- própria trilha (pg_temp.trocar_para): na vida real, a pergunta seguinte chega em outra transação.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('bia'), ('caio'), ('cliente'), ('dona2'), ('loja'), ('outra'), ('prof'), ('prof2'),
  ('prof_b'), ('serv'), ('ficha'), ('a0'), ('a30'), ('recusada'), ('alheia');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.sou(_n text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_n), 'role', 'authenticated')::text, true) $f$;
CREATE FUNCTION pg_temp.previa(_fuso text) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sou('dona');
  RETURN public.brizu_previa_da_troca_de_fuso(pg_temp.id('loja'), _fuso);
END $f$;
CREATE FUNCTION pg_temp.trocar_para(_fuso text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  r := public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), _fuso, pg_temp.previa(_fuso) ->> 'versao');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a troca para ' || _fuso || ' não saiu: ' || r::text);
  DELETE FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('loja');
END $f$;
-- a hora do relógio do estabelecimento, no fuso que ele tem agora
CREATE FUNCTION pg_temp.relogio(_quando timestamptz) RETURNS timestamp LANGUAGE sql STABLE AS $f$
  SELECT _quando AT TIME ZONE (SELECT timezone FROM public.shops WHERE id = pg_temp.id('loja')) $f$;
CREATE FUNCTION pg_temp.atrasar(_min integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_previa jsonb; r jsonb;
BEGIN
  PERFORM pg_temp.sou('bia');
  v_previa := public.brizu_previa_do_atraso(pg_temp.id('prof'), _min);
  r := public.brizu_avisar_atraso(pg_temp.id('prof'), _min, coalesce(v_previa -> 'lista', '[]'::jsonb));
  RETURN coalesce(r ->> 'code', 'ok');
END $f$;
CREATE FUNCTION pg_temp.combinado() RETURNS timestamp LANGUAGE sql STABLE AS $f$
  SELECT pg_temp.relogio(inicio_original) FROM private.brizu_atrasos_do_horario WHERE appointment_id = pg_temp.id('a0') $f$;
CREATE FUNCTION pg_temp.avisado() RETURNS timestamp LANGUAGE sql STABLE AS $f$
  SELECT pg_temp.relogio(inicio_avisado) FROM private.brizu_atrasos_do_horario WHERE appointment_id = pg_temp.id('a0') $f$;

DO $$
DECLARE
  v_loja uuid; v_dona uuid; q text;
  -- o expediente abre uma hora antes de agora e fecha 23 h depois: "hoje" não depende da hora em que a prova roda
  v_abre time := make_time(mod(extract(hour FROM now() AT TIME ZONE 'America/Sao_Paulo')::integer + 23, 24), 0, 0);
  v_base timestamptz := date_trunc('hour', now()) + interval '3 hours';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3581-' || nome || '-' || id || '@teste.invalid', now()
    FROM ids WHERE nome IN ('dona', 'bia', 'caio', 'cliente', 'dona2');
  FOR v_loja, v_dona IN SELECT pg_temp.id('loja'), pg_temp.id('dona') UNION ALL SELECT pg_temp.id('outra'), pg_temp.id('dona2') LOOP
    INSERT INTO public.shops (id, owner_id, name, slug, plan, plan_status, timezone, trial_ends_at, plan_expires_at, ramos)
    VALUES (v_loja, v_dona, 'Teste 3581', 'teste-3581-' || v_loja, 'pro', 'active', 'America/Sao_Paulo',
            now() + interval '20 days', now() + interval '20 days', ARRAY['barbearia']);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja, d, v_abre, v_abre - interval '1 hour', false FROM generate_series(0, 6) d;
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('bia'), 'professional'), (pg_temp.id('loja'), pg_temp.id('caio'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active)
  VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'Bia', pg_temp.id('bia'), true),
         (pg_temp.id('prof2'), pg_temp.id('loja'), 'Caio', pg_temp.id('caio'), true),
         (pg_temp.id('prof_b'), pg_temp.id('outra'), 'Outro', NULL, true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (pg_temp.id('serv'), pg_temp.id('loja'), 'Corte', 80, 30, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT pg_temp.id('loja'), pg_temp.id(p), pg_temp.id('serv') FROM unnest(ARRAY['prof', 'prof2']) p;
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id)
  VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Ana', '11955553581', pg_temp.id('cliente'), pg_temp.id('cliente'));
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('a0'), pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'),
          v_base, v_base + interval '30 minutes', 'confirmed', 80),
         (pg_temp.id('a30'), pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'),
          v_base + interval '30 minutes', v_base + interval '60 minutes', 'confirmed', 80);
  -- ausência recusada e ausência de outro estabelecimento: paradas
  INSERT INTO private.brizu_ausencias (id, shop_id, professional_id, tipo, inicio, fim, situacao)
  VALUES (pg_temp.id('recusada'), pg_temp.id('loja'), pg_temp.id('prof2'), 'folga', now() + interval '9 days',
          now() + interval '10 days', 'recusada'),
         (pg_temp.id('alheia'), pg_temp.id('outra'), pg_temp.id('prof_b'), 'folga', now() + interval '9 days',
          now() + interval '10 days', 'pedida');
  SET LOCAL session_replication_role = origin;
END $$;

-- T1 e T2
DO $$
DECLARE
  v_combinado timestamp;
  v_avisado timestamp;
  v_fila jsonb;
  v_quantos integer;
BEGIN
  v_combinado := (SELECT pg_temp.relogio(starts_at) FROM public.appointments WHERE id = pg_temp.id('a0'));
  -- troca antes de o atraso ser usado
  PERFORM pg_temp.trocar_para('America/Manaus');
  PERFORM pg_temp.confere(pg_temp.atrasar(15) = 'ok', 'T1: o atraso não saiu depois da troca');
  PERFORM pg_temp.confere(pg_temp.combinado() = v_combinado, 'T1: a hora combinada não é a do relógio de antes da troca');

  -- o aviso saiu
  SELECT o.payload -> 'horarios' INTO v_fila FROM public.outbox_events o
   WHERE o.tenant_id = pg_temp.id('loja') AND o.channel = 'atraso';
  PERFORM public.brizu_anotar_aviso_do_atraso(v_fila, 'enviado');
  UPDATE public.outbox_events SET status = 'DELIVERED' WHERE tenant_id = pg_temp.id('loja') AND channel = 'atraso';
  v_avisado := pg_temp.avisado();
  PERFORM pg_temp.confere(v_avisado = v_combinado + interval '15 minutes', 'T3: a hora avisada não ficou');

  -- troca depois de o atraso ser usado
  PERFORM pg_temp.trocar_para('America/Sao_Paulo');
  PERFORM pg_temp.confere(pg_temp.combinado() = v_combinado, 'T2: a hora combinada se perdeu ou não andou');
  PERFORM pg_temp.confere(pg_temp.avisado() = v_avisado, 'T2: a hora que o cliente soube não andou');
  SELECT count(*) INTO v_quantos FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'atraso';
  PERFORM pg_temp.confere(v_quantos = 1, 'T3: a troca criou ou apagou aviso de atraso: ' || v_quantos);
  PERFORM pg_temp.confere((SELECT payload -> 'horarios' = v_fila FROM public.outbox_events
     WHERE tenant_id = pg_temp.id('loja') AND channel = 'atraso'), 'T3: o aviso já entregue foi reescrito');
  -- os 30 minutos: mais 15 cabem, mais 10 não
  PERFORM pg_temp.confere(pg_temp.atrasar(15) = 'ok', 'T2: os segundos 15 minutos não couberam');
  PERFORM pg_temp.confere(pg_temp.atrasar(10) = 'NAO_CABE', 'T2: passou dos 30 minutos contados da hora combinada');

  -- T3: o segundo aviso ainda espera na fila quando o fuso muda. A troca não reescreve o que nasceu na própria transação
  -- (já nasceu na hora nova), e aqui tudo é uma transação só: o aviso tem de parecer de antes
  UPDATE public.outbox_events SET created_at = now() - interval '1 minute'
   WHERE tenant_id = pg_temp.id('loja') AND channel = 'atraso';
  PERFORM pg_temp.trocar_para('America/Manaus');
  SELECT o.payload -> 'horarios' INTO v_fila FROM public.outbox_events o
   WHERE o.tenant_id = pg_temp.id('loja') AND o.channel = 'atraso' AND o.status = 'PENDING';
  PERFORM pg_temp.confere(public.brizu_aviso_do_atraso(v_fila) IS NOT NULL, 'T3: o aviso na fila perdeu o horário');
  PERFORM pg_temp.confere((SELECT pg_temp.relogio((h ->> 'para')::timestamptz) = v_combinado + interval '30 minutes'
     FROM jsonb_array_elements(v_fila) h WHERE h ->> 'id' = pg_temp.id('a0')::text), 'T3: a hora na fila não é a do relógio');
  PERFORM pg_temp.confere(pg_temp.combinado() = v_combinado, 'T2: a hora combinada se perdeu na terceira troca');
  PERFORM pg_temp.trocar_para('America/Sao_Paulo');
END $$;

-- T5: a trilha de uma troca de OUTRA transação não faz a linha do atraso andar. Uma hora atrás, para a guarda das reservas
-- não recusar a mudança
DO $$
BEGIN
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_atrasos_do_horario WHERE appointment_id = pg_temp.id('a0')),
    'T5: não há atraso para provar');
  INSERT INTO private.brizu_troca_de_fuso (shop_id, de, para, feita_em, transacao)
  VALUES (pg_temp.id('loja'), 'America/Manaus', 'America/Sao_Paulo', now() - interval '1 hour', '1'::xid8);
  UPDATE public.appointments SET starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day'
   WHERE id = pg_temp.id('a0');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_atrasos_do_horario WHERE appointment_id = pg_temp.id('a0')),
    'T5: depois da troca, outra mudança de hora ainda moveu o atraso em vez de encerrá-lo');
  DELETE FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('loja');
END $$;

-- T4
DO $$
DECLARE
  r jsonb;
  v_antes text;
  v_instantes text;
  v_hoje_inicio timestamptz;
  v_paradas text;
  v_depois text;
  v_fim_de_hoje text;
  v_retrato text := $q$
    SELECT string_agg(u.tipo || ' ' || u.situacao || ' ' || pg_temp.relogio(u.inicio)::text || ' ' || pg_temp.relogio(u.fim)::text,
                      '; ' ORDER BY u.id)
      FROM private.brizu_ausencias u
     WHERE u.shop_id = pg_temp.id('loja') AND u.situacao IN ('pedida', 'ativa') AND u.tipo <> 'hoje'$q$;
BEGIN
  PERFORM pg_temp.sou('dona');
  r := public.brizu_pedir_folga(pg_temp.id('prof'), now() + interval '3 days', now() + interval '3 days 9 hours');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T4: folga não saiu: ' || r::text);
  r := public.brizu_decidir_folga((r ->> 'id')::uuid, true);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T4: folga não foi aprovada: ' || r::text);
  r := public.brizu_pedir_folga(pg_temp.id('prof'), now() + interval '5 days', now() + interval '6 days');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T4: o pedido de folga não saiu: ' || r::text);
  r := public.brizu_nao_vou_hoje(pg_temp.id('prof2'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T4: a ausência de hoje não saiu: ' || r::text);

  EXECUTE v_retrato INTO v_antes;
  SELECT inicio INTO v_hoje_inicio FROM private.brizu_ausencias WHERE professional_id = pg_temp.id('prof2') AND tipo = 'hoje';
  SELECT string_agg(inicio::text || fim::text, ';' ORDER BY id) INTO v_instantes FROM private.brizu_ausencias
   WHERE shop_id = pg_temp.id('loja') AND situacao IN ('pedida', 'ativa');
  SELECT string_agg(inicio::text || fim::text, ';' ORDER BY id) INTO v_paradas FROM private.brizu_ausencias
   WHERE id IN (pg_temp.id('recusada'), pg_temp.id('alheia'));
  PERFORM pg_temp.confere((pg_temp.previa('America/Manaus') ->> 'ausencias')::integer = 3, 'T4: a prévia não conta 3 ausências');

  SELECT pg_temp.relogio(fim)::text INTO v_fim_de_hoje FROM private.brizu_ausencias
   WHERE professional_id = pg_temp.id('prof2') AND tipo = 'hoje';

  PERFORM pg_temp.trocar_para('America/Manaus');
  EXECUTE v_retrato INTO v_depois;
  PERFORM pg_temp.confere(v_depois = v_antes, 'T4: a ausência mudou de hora: ' || v_antes || ' virou ' || v_depois);
  PERFORM pg_temp.confere((SELECT inicio = v_hoje_inicio AND pg_temp.relogio(fim)::text = v_fim_de_hoje
     FROM private.brizu_ausencias WHERE professional_id = pg_temp.id('prof2') AND tipo = 'hoje'),
    'T4: na ausência já começada só o fim anda');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(u.fim = b.ends_at AND (u.tipo = 'hoje' OR u.inicio = b.starts_at))
     FROM private.brizu_ausencias u JOIN public.barber_schedule_blocks b ON b.id = u.bloqueio_id
    WHERE u.shop_id = pg_temp.id('loja') AND u.situacao = 'ativa'), 'T4: ausência e bloqueio se separaram');
  PERFORM pg_temp.confere((SELECT string_agg(inicio::text || fim::text, ';' ORDER BY id) = v_paradas
     FROM private.brizu_ausencias WHERE id IN (pg_temp.id('recusada'), pg_temp.id('alheia'))),
    'T4: ausência recusada ou de outro estabelecimento andou');

  -- na volta, os mesmos instantes
  PERFORM pg_temp.trocar_para('America/Sao_Paulo');
  PERFORM pg_temp.confere((SELECT string_agg(inicio::text || fim::text, ';' ORDER BY id) = v_instantes
     FROM private.brizu_ausencias WHERE shop_id = pg_temp.id('loja') AND situacao IN ('pedida', 'ativa')),
    'T4: a volta não devolveu os instantes');
END $$;

-- T6: quem grava uma ausência logo depois de uma troca feita por outra transação é recusado, e nada muda
DO $$
DECLARE
  v_antes timestamptz;
  v_erro text := 'passou';
BEGIN
  SELECT inicio INTO v_antes FROM private.brizu_ausencias WHERE shop_id = pg_temp.id('loja') AND situacao = 'pedida';
  INSERT INTO private.brizu_troca_de_fuso (shop_id, de, para, transacao)
  VALUES (pg_temp.id('loja'), 'America/Manaus', 'America/Sao_Paulo', '1'::xid8);
  BEGIN
    UPDATE private.brizu_ausencias SET inicio = inicio + interval '1 hour'
     WHERE shop_id = pg_temp.id('loja') AND situacao = 'pedida';
  EXCEPTION WHEN deadlock_detected THEN v_erro := SQLERRM;
  END;
  PERFORM pg_temp.confere(v_erro = 'fuso_mudou', 'T6: a ausência lida com o fuso antigo foi gravada: ' || v_erro);
  PERFORM pg_temp.confere((SELECT inicio = v_antes FROM private.brizu_ausencias
     WHERE shop_id = pg_temp.id('loja') AND situacao = 'pedida'), 'T6: a guarda mexeu na hora');
END $$;
ROLLBACK;
