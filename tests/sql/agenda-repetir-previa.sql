-- Tela "Repetir" da Agenda (migração 20261124002470): a prévia e a criação da
-- série, com o papel e o JWT de cada pessoa (como o navegador chama):
--   * permissões: a prévia segue as da criação (dona e recepção sim; dona de
--     outra loja e usuário sem vínculo recebem NAO_ENCONTRADO);
--   * limite de 1 a 52 datas recusado no banco, na prévia e na criação;
--   * cada situação de data decidida pelo banco: livre, feriado (motivo próprio),
--     conflito com o Google e fora do expediente (avisos confirmáveis, os dois
--     juntos quando for o caso), ocupado e bloqueio (não se criam);
--   * a prévia NÃO deixa rastro: atendimentos, eventos, outbox, histórico e
--     bloqueios com a mesma contagem antes e depois;
--   * a criação revalida no banco: só passa o aviso confirmado naquela data, e
--     uma data livre na prévia que foi tomada antes do clique volta como ocupada;
--   * mensal = mesmo dia do mês; 31 vira o último dia do mês, marcado;
--   * avisos: a série grava UM push (APPOINTMENT_SERIES_CREATED) e nenhum por
--     repetição; realtime e google_sync de cada repetição ficam; o agendamento
--     avulso continua com os três canais; a marca não fica ligada depois.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

-- a situação da data de ordem N numa prévia: 'livre', 'recusa:<motivo>' ou os avisos
CREATE FUNCTION pg_temp.situacao(_previa jsonb, _ordem int) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE
    WHEN d ->> 'recusa' IS NOT NULL THEN 'recusa:' || (d ->> 'recusa')
    WHEN jsonb_array_length(d -> 'avisos') = 0 THEN 'livre'
    ELSE (SELECT string_agg(a, '+' ORDER BY a) FROM jsonb_array_elements_text(d -> 'avisos') a)
  END
  FROM jsonb_array_elements(_previa -> 'datas') d WHERE (d ->> 'ordem')::int = _ordem;
$f$;

CREATE FUNCTION pg_temp.rastro() RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT count(*) FROM public.appointments) || '/' ||
         (SELECT count(*) FROM public.domain_events) || '/' ||
         (SELECT count(*) FROM public.outbox_events) || '/' ||
         (SELECT count(*) FROM public.appointment_status_history) || '/' ||
         (SELECT count(*) FROM public.barber_schedule_blocks);
$f$;

DO $$
DECLARE
  v_tz constant text := 'America/Sao_Paulo';
  v_dona constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_fora constant uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_prof uuid; v_serv uuid; v_cli uuid; v_cli2 uuid;
  v_dia date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 3;
  v_ini timestamptz;
  v_pai uuid; v_noite uuid; v_reval uuid; v_mensal uuid;
  v_ano int := extract(year FROM now())::int + 1;
  v_r jsonb;
  v_avulso record;
  v_antes text;
  v_n int;
BEGIN
  v_ini := (v_dia + time '10:00') AT TIME ZONE v_tz;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-repetir-a-' || v_dona || '@teste.invalid'),
    (v_recepcao, 'prova-repetir-rec-' || v_recepcao || '@teste.invalid'),
    (v_dona_b, 'prova-repetir-b-' || v_dona_b || '@teste.invalid'),
    (v_fora, 'prova-repetir-fora-' || v_fora || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova repetir A', 'prova-repetir-a-' || replace(v_dona::text, '-', ''), now() + interval '400 days', v_tz)
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova repetir B', 'prova-repetir-b-' || replace(v_dona_b::text, '-', ''), now() + interval '400 days', v_tz)
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception'), (v_loja_b, v_dona_b, 'owner')
  ON CONFLICT DO NOTHING;
  -- expediente das 08:00 às 20:00, todos os dias
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '08:00', '20:00', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Ana', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900002471') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente B', '11900002472') RETURNING id INTO v_cli2;
  -- o atendimento da série principal (10:00) e os conflitos de cada semana:
  --   +7 livre; +14 feriado (loja inteira); +21 Google; +28 ocupado; +35 folga
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '1 hour', 'confirmed', 80) RETURNING id INTO v_pai;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
  VALUES (v_loja, NULL, (v_dia + 14)::timestamp AT TIME ZONE v_tz, (v_dia + 15)::timestamp AT TIME ZONE v_tz,
          'feriado_nacional:' || (v_dia + 14)::text);
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
  VALUES (v_prof, v_ini + interval '21 days', v_ini + interval '21 days 1 hour');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli2, v_ini + interval '28 days', v_ini + interval '28 days 1 hour', 'confirmed', 80);
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
  VALUES (v_loja, v_prof, v_ini + interval '35 days', v_ini + interval '35 days 1 hour', 'folga');
  -- às 21:00 (fora do expediente), com Google na semana seguinte também
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, ((v_dia + 1) + time '21:00') AT TIME ZONE v_tz,
          ((v_dia + 1) + time '22:00') AT TIME ZONE v_tz, 'confirmed', 80) RETURNING id INTO v_noite;
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
  VALUES (v_prof, ((v_dia + 8) + time '21:00') AT TIME ZONE v_tz, ((v_dia + 8) + time '22:00') AT TIME ZONE v_tz);
  -- revalidação: um atendimento às 15:00 (a semana seguinte será tomada no meio)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, ((v_dia + 2) + time '15:00') AT TIME ZONE v_tz,
          ((v_dia + 2) + time '16:00') AT TIME ZONE v_tz, 'confirmed', 80) RETURNING id INTO v_reval;
  -- mensal a partir de 31 de janeiro do ano que vem, às 13:00. A hora é só dele:
  -- as datas acima andam com o dia de hoje (10:00, 15:00 e 21:00) e, em 24/12 e
  -- 31/12, a 5ª e a 4ª semanas da série principal caem em 31/01; na mesma hora,
  -- este atendimento tomaria a data da folga ou dobraria o da 4ª semana
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, (make_date(v_ano, 1, 31) + time '13:00') AT TIME ZONE v_tz,
          (make_date(v_ano, 1, 31) + time '14:00') AT TIME ZONE v_tz, 'confirmed', 80) RETURNING id INTO v_mensal;
  SET LOCAL session_replication_role = origin;

  -- 1) permissões: outra loja e sem vínculo recebem NAO_ENCONTRADO na prévia e na criação
  PERFORM pg_temp.como(v_dona_b);
  v_r := public.brizu_prever_recorrencia(v_pai, 'WEEKLY', 5);
  IF v_r ->> 'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN
    RAISE EXCEPTION 'dona de outra loja deveria receber NAO_ENCONTRADO na prévia, veio %', v_r;
  END IF;
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 5);
  IF v_r ->> 'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN
    RAISE EXCEPTION 'dona de outra loja deveria receber NAO_ENCONTRADO na criação, veio %', v_r;
  END IF;
  RESET ROLE;
  PERFORM pg_temp.como(v_fora);
  v_r := public.brizu_prever_recorrencia(v_pai, 'WEEKLY', 5);
  RESET ROLE;
  IF v_r ->> 'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN
    RAISE EXCEPTION 'usuário sem vínculo deveria receber NAO_ENCONTRADO na prévia, veio %', v_r;
  END IF;

  -- 2) limite: 53 datas recusadas na prévia e na criação; listas de confirmação grandes também
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_prever_recorrencia(v_pai, 'WEEKLY', 53);
  IF v_r ->> 'code' IS DISTINCT FROM 'DADOS_INVALIDOS' THEN
    RAISE EXCEPTION 'prévia de 53 datas deveria ser recusada, veio %', v_r;
  END IF;
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 53);
  IF v_r ->> 'code' IS DISTINCT FROM 'DADOS_INVALIDOS' THEN
    RAISE EXCEPTION 'criação de 53 datas deveria ser recusada, veio %', v_r;
  END IF;
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 2,
    ARRAY(SELECT v_ini + make_interval(days => k) FROM generate_series(1, 53) k), '{}');
  IF v_r ->> 'code' IS DISTINCT FROM 'DADOS_INVALIDOS' THEN
    RAISE EXCEPTION 'lista de confirmação com 53 datas deveria ser recusada, veio %', v_r;
  END IF;
  RESET ROLE;

  -- 3) a prévia, pela recepção (mesmas permissões da criação), sem deixar rastro
  v_antes := pg_temp.rastro();
  PERFORM pg_temp.como(v_recepcao);
  v_r := public.brizu_prever_recorrencia(v_pai, 'WEEKLY', 5);
  RESET ROLE;
  IF pg_temp.rastro() IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'a prévia deixou rastro: antes % depois % (atendimentos/eventos/outbox/histórico/bloqueios)',
      v_antes, pg_temp.rastro();
  END IF;
  IF (v_r ->> 'ok')::boolean IS NOT TRUE OR jsonb_array_length(v_r -> 'datas') <> 5 THEN
    RAISE EXCEPTION 'a recepção deveria ver a prévia das 5 datas, veio %', v_r;
  END IF;
  IF pg_temp.situacao(v_r, 1) IS DISTINCT FROM 'livre'
     OR pg_temp.situacao(v_r, 2) IS DISTINCT FROM 'recusa:feriado'
     OR pg_temp.situacao(v_r, 3) IS DISTINCT FROM 'conflito_google'
     OR pg_temp.situacao(v_r, 4) IS DISTINCT FROM 'recusa:ocupado'
     OR pg_temp.situacao(v_r, 5) IS DISTINCT FROM 'recusa:bloqueio' THEN
    RAISE EXCEPTION 'situações da prévia erradas: % / % / % / % / %',
      pg_temp.situacao(v_r, 1), pg_temp.situacao(v_r, 2), pg_temp.situacao(v_r, 3),
      pg_temp.situacao(v_r, 4), pg_temp.situacao(v_r, 5);
  END IF;
  IF (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai) IS NOT NULL THEN
    RAISE EXCEPTION 'a prévia não pode marcar o pai';
  END IF;

  -- 4) fora do expediente: os dois avisos juntos na prévia; a criação só passa
  --    com as DUAS confirmações naquela data
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_prever_recorrencia(v_noite, 'WEEKLY', 1);
  IF pg_temp.situacao(v_r, 1) IS DISTINCT FROM 'conflito_google+fora_do_expediente' THEN
    RAISE EXCEPTION 'às 21:00 com Google a prévia deveria mostrar os dois avisos, veio %', pg_temp.situacao(v_r, 1);
  END IF;
  v_r := public.brizu_criar_recorrencia(v_noite, 'WEEKLY', 1);
  IF (v_r ->> 'created')::int <> 0 OR v_r -> 'skipped' -> 0 ->> 'reason' IS DISTINCT FROM 'fora_do_expediente' THEN
    RAISE EXCEPTION 'sem confirmação, a data fora do expediente não pode ser criada, veio %', v_r;
  END IF;
  v_r := public.brizu_criar_recorrencia(v_noite, 'WEEKLY', 1,
    ARRAY[((v_dia + 8) + time '21:00') AT TIME ZONE v_tz], '{}');
  IF (v_r ->> 'created')::int <> 0 OR v_r -> 'skipped' -> 0 ->> 'reason' IS DISTINCT FROM 'conflito_google' THEN
    RAISE EXCEPTION 'só com o expediente confirmado, o Google ainda barra, veio %', v_r;
  END IF;
  -- confirmação de OUTRA data não vale para esta
  v_r := public.brizu_criar_recorrencia(v_noite, 'WEEKLY', 1,
    ARRAY[((v_dia + 9) + time '21:00') AT TIME ZONE v_tz], ARRAY[((v_dia + 9) + time '21:00') AT TIME ZONE v_tz]);
  IF (v_r ->> 'created')::int <> 0 THEN
    RAISE EXCEPTION 'confirmação de outra data não pode valer para esta, veio %', v_r;
  END IF;
  v_r := public.brizu_criar_recorrencia(v_noite, 'WEEKLY', 1,
    ARRAY[((v_dia + 8) + time '21:00') AT TIME ZONE v_tz], ARRAY[((v_dia + 8) + time '21:00') AT TIME ZONE v_tz]);
  IF (v_r ->> 'created')::int <> 1 THEN
    RAISE EXCEPTION 'com as duas confirmações a data entra, veio %', v_r;
  END IF;

  -- 5) a série principal: só o Google da 3ª semana confirmado
  v_r := public.brizu_criar_recorrencia(v_pai, 'WEEKLY', 5, '{}', ARRAY[v_ini + interval '21 days']);
  RESET ROLE;
  IF (v_r ->> 'created')::int <> 2 THEN
    RAISE EXCEPTION 'deveriam ser criadas a 1ª e a 3ª semanas, veio %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments
   WHERE recurrence_parent_id = v_pai AND starts_at IN (v_ini + interval '7 days', v_ini + interval '21 days');
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'as repetições criadas não são a 1ª e a 3ª semanas (% conferem)', v_n;
  END IF;
  IF (SELECT string_agg(s ->> 'reason', ',' ORDER BY (s ->> 'starts_at')::timestamptz)
        FROM jsonb_array_elements(v_r -> 'skipped') s) IS DISTINCT FROM 'feriado,ocupado,bloqueio' THEN
    RAISE EXCEPTION 'os motivos dos pulos deveriam ser feriado, ocupado e bloqueio, veio %', v_r -> 'skipped';
  END IF;
  IF jsonb_array_length(v_r -> 'criadas') <> 2 THEN
    RAISE EXCEPTION 'a criação deveria listar as 2 datas criadas, veio %', v_r -> 'criadas';
  END IF;
  IF (SELECT recurrence_rule FROM public.appointments WHERE id = v_pai) IS DISTINCT FROM 'FREQ=WEEKLY;COUNT=5' THEN
    RAISE EXCEPTION 'o pai deveria ficar FREQ=WEEKLY;COUNT=5';
  END IF;

  -- 5b) avisos da série: cada repetição grava realtime e google_sync, mas NENHUM
  --     push; a série grava UM push (APPOINTMENT_SERIES_CREATED) no atendimento
  --     de origem; a marca termina desligada
  IF (SELECT count(*) FROM public.outbox_events o
        JOIN public.appointments f ON f.id = o.aggregate_id
       WHERE f.recurrence_parent_id = v_pai AND o.channel = 'push') <> 0 THEN
    RAISE EXCEPTION 'as repetições não podem gravar push uma a uma';
  END IF;
  IF (SELECT count(*) FROM public.outbox_events o
        JOIN public.appointments f ON f.id = o.aggregate_id
       WHERE f.recurrence_parent_id = v_pai AND o.channel IN ('realtime', 'google_sync')) <> 4 THEN
    RAISE EXCEPTION 'cada repetição deveria manter realtime e google_sync (4 linhas para 2 repetições)';
  END IF;
  IF (SELECT count(*) FROM public.outbox_events o
       WHERE o.aggregate_id = v_pai AND o.channel = 'push'
         AND o.event_type = 'APPOINTMENT_SERIES_CREATED'
         AND o.payload ->> 'criadas' = '2') <> 1 THEN
    RAISE EXCEPTION 'a série deveria gravar exatamente UM push, no atendimento de origem';
  END IF;
  IF (SELECT count(*) FROM public.domain_events e
       WHERE e.aggregate_id = v_pai AND e.event_type = 'APPOINTMENT_SERIES_CREATED') <> 1 THEN
    RAISE EXCEPTION 'a série deveria gravar UM evento APPOINTMENT_SERIES_CREATED';
  END IF;
  IF coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') <> 'off' THEN
    RAISE EXCEPTION 'a marca da série ficou ligada depois da criação';
  END IF;
  -- o agendamento avulso, na MESMA transação, continua com os três canais (pela
  -- função da reserva da equipe, com a identidade da dona; ela só é executada
  -- pelas funções do banco, então a chamada vem do dono das funções)
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
  SELECT * INTO v_avulso FROM public.book_appointment_admin(
    v_loja, v_prof, v_serv, v_cli2, v_ini + interval '3 days', v_ini + interval '3 days 1 hour', 80, NULL);
  IF v_avulso.ok IS NOT TRUE THEN
    RAISE EXCEPTION 'o agendamento avulso de prova deveria entrar, veio %', v_avulso.error;
  END IF;
  IF (SELECT string_agg(o.channel, ',' ORDER BY o.channel) FROM public.outbox_events o
       WHERE o.aggregate_id = v_avulso.appointment_id) IS DISTINCT FROM 'google_sync,push,realtime' THEN
    RAISE EXCEPTION 'o avulso deveria gravar push, realtime e google_sync, gravou %',
      (SELECT string_agg(o.channel, ',' ORDER BY o.channel) FROM public.outbox_events o
        WHERE o.aggregate_id = v_avulso.appointment_id);
  END IF;

  -- 6) revalidação: livre na prévia, tomada antes do clique, volta ocupada
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_prever_recorrencia(v_reval, 'WEEKLY', 1);
  RESET ROLE;
  IF pg_temp.situacao(v_r, 1) IS DISTINCT FROM 'livre' THEN
    RAISE EXCEPTION 'a semana seguinte das 15:00 deveria estar livre na prévia, veio %', pg_temp.situacao(v_r, 1);
  END IF;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli2, ((v_dia + 9) + time '15:00') AT TIME ZONE v_tz,
          ((v_dia + 9) + time '16:00') AT TIME ZONE v_tz, 'confirmed', 80);
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_criar_recorrencia(v_reval, 'WEEKLY', 1);
  RESET ROLE;
  IF (v_r ->> 'created')::int <> 0 OR v_r -> 'skipped' -> 0 ->> 'reason' IS DISTINCT FROM 'ocupado' THEN
    RAISE EXCEPTION 'a data tomada depois da prévia deveria voltar ocupada, veio %', v_r;
  END IF;
  IF (SELECT recurrence_rule FROM public.appointments WHERE id = v_reval) IS NOT NULL THEN
    RAISE EXCEPTION 'sem nada criado, o pai não pode ficar marcado';
  END IF;

  -- 7) mensal: mesmo dia do mês; 31 vira o último dia, marcado
  PERFORM pg_temp.como(v_dona);
  v_r := public.brizu_prever_recorrencia(v_mensal, 'MONTHLY', 3);
  RESET ROLE;
  IF (SELECT string_agg(((d ->> 'starts_at')::timestamptz AT TIME ZONE v_tz)::date::text || ':' || (d ->> 'ultimo_dia_do_mes'),
                        ',' ORDER BY (d ->> 'ordem')::int)
        FROM jsonb_array_elements(v_r -> 'datas') d)
     IS DISTINCT FROM (make_date(v_ano, 3, 1) - 1)::text || ':true,' || make_date(v_ano, 3, 31)::text || ':false,'
                      || make_date(v_ano, 4, 30)::text || ':true' THEN
    RAISE EXCEPTION 'datas do mensal erradas: %', v_r -> 'datas';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v_r -> 'datas') d
       WHERE ((d ->> 'starts_at')::timestamptz AT TIME ZONE v_tz)::time <> time '13:00') <> 0 THEN
    RAISE EXCEPTION 'o mensal deveria manter as 13:00 no fuso da loja';
  END IF;

  RAISE NOTICE 'tela Repetir (prévia e criação por data) OK';
END $$;

ROLLBACK;
