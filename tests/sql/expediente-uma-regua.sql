-- E1 (migração 20261124003256): UMA régua para "cabe no expediente". A mesma tabela de casos, nos dois lados da
-- meia-noite, passa por todos os caminhos que gravam horário: reserva pela conta e sem conta, equipe (marcar e trocar de
-- profissional), Sofia, remarcação do cliente pela conta e pelo link. O bloco "casos-regua" é lido também por
-- tests/unit/expediente-uma-regua.test.ts, que o confere contra a grade: o que ela oferece a reserva aceita, e o que ela
-- não oferece a reserva recusa.
-- Roda em São Paulo e em Manaus (a trava do fuso único sai só dentro desta transação) e DESFAZ tudo.
-- Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE TEMP TABLE semana (dow int, abre time, fecha time, pausa_i time, pausa_f time) ON COMMIT DROP;
INSERT INTO semana VALUES
-- semana-regua:inicio
  (1, '20:00', '04:00', '23:45', '00:30'),
  (2, '20:00', '03:00', '00:30', '01:00'),
  (4, '00:00', '00:00', NULL, NULL),
  (5, '18:00', '02:00', NULL, NULL),
  (6, '09:00', '18:00', '08:30', '09:30')
-- semana-regua:fim
;

CREATE TEMP TABLE casos (dow int, inicio time, cabe boolean) ON COMMIT DROP;
INSERT INTO casos VALUES
-- casos-regua:inicio
  -- sexta 18:00 às 02:00
  (5, '17:30', false),
  (5, '18:00', true),
  (5, '23:30', true),
  (5, '23:45', true),
  (6, '00:00', true),
  (6, '00:30', true),
  (6, '01:30', true),
  (6, '01:45', false),
  (6, '02:00', false),
  -- sábado 09:00 às 18:00, intervalo que começa antes de abrir (08:30 às 09:30)
  (6, '09:00', false),
  (6, '09:30', true),
  (6, '17:30', true),
  (6, '17:45', false),
  -- domingo fechado, dos dois lados
  (6, '23:45', false),
  (0, '00:00', false),
  (0, '10:00', false),
  (1, '00:00', false),
  -- segunda 20:00 às 04:00, intervalo que cruza a meia-noite (23:45 às 00:30)
  (1, '23:15', true),
  (1, '23:30', false),
  (2, '00:00', false),
  (2, '00:15', false),
  (2, '00:30', true),
  (2, '03:30', true),
  (2, '03:45', false),
  -- terça 20:00 às 03:00, intervalo todo depois da meia-noite (00:30 às 01:00)
  (2, '23:45', true),
  (3, '00:00', true),
  (3, '00:15', false),
  (3, '01:00', true),
  (3, '02:30', true),
  (3, '02:45', false),
  -- quarta fechada; quinta 24 horas; sexta de madrugada fechada
  (3, '12:00', false),
  (3, '23:45', false),
  (4, '00:00', true),
  (4, '23:30', true),
  (4, '23:45', false),
  (5, '00:00', false)
-- casos-regua:fim
;

-- a resposta de um caminho para um horário; a gravação é sempre desfeita
CREATE FUNCTION pg_temp.tenta(_via text, _loja uuid, _prof uuid, _prof2 uuid, _serv uuid, _cli uuid, _ap uuid,
                              _u uuid, _dona uuid, _ini timestamptz) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_fim timestamptz := _ini + interval '30 minutes';
  v_erro text;
  v_ok boolean;
  j jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', (CASE
      WHEN _via IN ('conta', 'remarcar_conta') THEN jsonb_build_object('sub', _u, 'role', 'authenticated')
      WHEN _via IN ('equipe', 'trocar') THEN jsonb_build_object('sub', _dona, 'role', 'authenticated')
      ELSE jsonb_build_object('role', 'service_role') END)::text, true);
    CASE _via
      WHEN 'regua' THEN v_ok := private.brizu_no_expediente(_loja, _ini, v_fim); v_erro := 'fora_do_expediente';
      WHEN 'conta' THEN SELECT r.ok, r.error INTO v_ok, v_erro
        FROM public.book_appointment_customer(_loja, _prof, _serv, _cli, _ini, v_fim) AS r;
      WHEN 'sem_conta' THEN SELECT r.ok, r.error INTO v_ok, v_erro
        FROM public.book_appointment_guest(_loja, _prof, _serv, _ini, v_fim, 'Pessoa da prova', '61988887777') AS r;
      WHEN 'equipe' THEN SELECT r.ok, r.error INTO v_ok, v_erro
        FROM public.book_appointment_admin(_loja, _prof, _serv, _cli, _ini, v_fim, 50) AS r;
      WHEN 'trocar' THEN j := public.brizu_mover_atendimento(_ap, _prof2, _ini);
        v_ok := (j ->> 'ok')::boolean; v_erro := j ->> 'code';
      WHEN 'sofia' THEN SELECT r.ok, r.error INTO v_ok, v_erro
        FROM public.reschedule_appointment_safe(_ap, _prof, _ini, v_fim) AS r;
      WHEN 'remarcar_conta' THEN SELECT r.ok, r.error INTO v_ok, v_erro
        FROM public.reschedule_appointment_authorized(_ap, _ini) AS r;
      WHEN 'remarcar_link' THEN v_erro := public.brizu_link_remarcar(repeat('ab', 32), _ini); v_ok := v_erro = 'remarcado';
    END CASE;
    RAISE EXCEPTION USING ERRCODE = 'ZR001', MESSAGE = 'desfaz';
  EXCEPTION WHEN SQLSTATE 'ZR001' THEN NULL;
  END;
  RETURN CASE WHEN v_ok THEN 'aceita'
              WHEN lower(v_erro) IN ('outside_business_hours', 'fora_do_expediente') THEN 'fora'
              ELSE coalesce(v_erro, 'sem resposta') END;
END $f$;

DO $$
DECLARE
  v_loja uuid; v_dona uuid; v_prof uuid; v_prof2 uuid; v_serv uuid; v_cli uuid; v_ap uuid;
  v_u constant uuid := gen_random_uuid();
  v_tz text;
  v_via text;
  v_seg date;
  v_ini timestamptz;
  v_veio text;
  v_erros text[] := '{}';
  n int := 0;
  c record;
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dona FROM public.shops AS s WHERE s.slug = 'ci-semente-loja-a';
  IF v_loja IS NULL THEN RAISE EXCEPTION 'FALHOU: a semente do CI (ci-semente-loja-a) não está no banco'; END IF;
  SELECT ps.professional_id, ps.service_id INTO v_prof, v_serv FROM public.professional_services AS ps WHERE ps.shop_id = v_loja LIMIT 1;
  -- a segunda-feira da semana dos casos: de 14 a 20 dias à frente (a reserva pública vai até 90)
  v_seg := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 14;
  v_seg := v_seg + ((8 - extract(dow FROM v_seg)::int) % 7);

  ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = v_loja;
  DELETE FROM public.business_hours WHERE shop_id = v_loja;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, break_start, break_end, closed)
  SELECT v_loja, d, s.abre, s.fecha, s.pausa_i, s.pausa_f, s.dow IS NULL
    FROM generate_series(0, 6) AS d LEFT JOIN semana AS s ON s.dow = d;
  INSERT INTO auth.users (id, email) VALUES (v_u, 'prova-regua-' || v_u || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente da prova', '61977776666', v_u) RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Segundo da prova', true) RETURNING id INTO v_prof2;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_prof2, v_serv);
  -- o atendimento que será remarcado: daqui a cinco semanas, para nunca coincidir com um caso
  v_ini := (v_seg + 35 + time '12:00') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '30 minutes', 'confirmed', 50) RETURNING id INTO v_ap;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em) VALUES (decode(repeat('ab', 32), 'hex'), v_ap, now());
  SET LOCAL session_replication_role = origin;

  FOREACH v_tz IN ARRAY ARRAY['America/Sao_Paulo', 'America/Manaus'] LOOP
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET timezone = v_tz WHERE id = v_loja;
    SET LOCAL session_replication_role = origin;
    FOREACH v_via IN ARRAY ARRAY['regua', 'conta', 'sem_conta', 'equipe', 'trocar', 'sofia', 'remarcar_conta', 'remarcar_link'] LOOP
      FOR c IN SELECT * FROM casos LOOP
        v_ini := (v_seg + ((c.dow + 6) % 7) + c.inicio) AT TIME ZONE v_tz;
        v_veio := pg_temp.tenta(v_via, v_loja, v_prof, v_prof2, v_serv, v_cli, v_ap, v_u, v_dona, v_ini);
        n := n + 1;
        IF v_veio IS DISTINCT FROM (CASE WHEN c.cabe THEN 'aceita' ELSE 'fora' END) THEN
          v_erros := v_erros || format('%s, %s, dia %s às %s: esperado %s, veio %s', v_tz, v_via, c.dow, c.inicio,
                                       CASE WHEN c.cabe THEN 'aceita' ELSE 'fora' END, v_veio);
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF cardinality(v_erros) > 0 THEN
    RAISE EXCEPTION E'FALHOU: % de % respostas fora da régua\n%', cardinality(v_erros), n, array_to_string(v_erros[1:40], E'\n');
  END IF;
  RAISE NOTICE 'OK: % respostas iguais à régua, em oito caminhos e dois fusos', n;

  -- as janelas em si: o intervalo divide o dia, e fuso vazio é erro, nunca Brasília
  IF (SELECT count(*) FROM private.brizu_janelas_do_dia(v_loja, v_seg)) <> 2
     OR (SELECT count(*) FROM private.brizu_janelas_do_dia(v_loja, v_seg + 4)) <> 1
     OR EXISTS (SELECT 1 FROM private.brizu_janelas_do_dia(v_loja, v_seg + 6)) THEN
    RAISE EXCEPTION 'FALHOU: janelas do dia (segunda 2, sexta 1, domingo nenhuma)';
  END IF;
  IF (SELECT inicio FROM private.brizu_janelas_do_dia(v_loja, v_seg + 4)) IS DISTINCT FROM (v_seg + 4 + time '18:00') AT TIME ZONE 'America/Manaus' THEN
    RAISE EXCEPTION 'FALHOU: a janela de sexta deveria abrir às 18:00 de Manaus';
  END IF;
  ALTER TABLE public.shops ALTER COLUMN timezone DROP NOT NULL;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = NULL WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  BEGIN
    PERFORM * FROM private.brizu_janelas_do_dia(v_loja, v_seg);
    RAISE EXCEPTION 'FALHOU: sem fuso, as janelas deveriam dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF private.brizu_no_expediente(v_loja, v_ini, v_ini + interval '30 minutes') IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: sem fuso, nada cabe no expediente';
  END IF;

  -- só o dono do banco chama a régua: nem o navegador nem o servidor do app
  IF has_function_privilege('anon', 'private.brizu_janelas_do_dia(uuid,date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_janelas_do_dia(uuid,date)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_janelas_do_dia(uuid,date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: private.brizu_janelas_do_dia está exposta';
  END IF;
END $$;

ROLLBACK;
