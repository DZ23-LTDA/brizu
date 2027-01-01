-- Horário próprio de cada profissional (migração 20261124003700, R62 B1).
--   1. a tabela de casos passa por todos os caminhos que gravam horário: reserva pela conta e sem conta, equipe (marcar e
--      trocar de profissional), Sofia, remarcação do cliente pela conta e pelo link. O bloco "casos-profissional" é lido
--      também por tests/unit/horario-do-profissional.test.ts, que o confere contra a grade;
--   2. quem lê e quem salva, por papel; a lista de quem fica de fora; a versão; o que não vale como semana;
--   3. o encaixe "atender agora", a conta do atraso e a troca de serviço também seguem o horário da pessoa.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

-- dia ausente: o estabelecimento não abre
CREATE TEMP TABLE semana_da_loja (dow int, abre time, fecha time, pausa_i time, pausa_f time) ON COMMIT DROP;
INSERT INTO semana_da_loja VALUES
-- semana-loja:inicio
  (1, '09:00', '19:00', '12:00', '13:00'),
  (2, '09:00', '19:00', NULL, NULL),
  (3, '09:00', '19:00', NULL, NULL),
  (4, '00:00', '00:00', NULL, NULL),
  (5, '18:00', '02:00', NULL, NULL),
  (6, '09:00', '18:00', NULL, NULL)
-- semana-loja:fim
;
-- dia ausente: o profissional não trabalha
CREATE TEMP TABLE semana_do_profissional (dow int, abre time, fecha time, pausa_i time, pausa_f time) ON COMMIT DROP;
INSERT INTO semana_do_profissional VALUES
-- semana-profissional:inicio
  (0, '09:00', '12:00', NULL, NULL),
  (1, '13:00', '19:00', NULL, NULL),
  (3, '07:00', '11:00', '10:00', '10:30'),
  (4, '22:00', '03:00', NULL, NULL),
  (5, '20:00', '00:00', NULL, NULL),
  (6, '00:00', '12:00', NULL, NULL)
-- semana-profissional:fim
;

CREATE TEMP TABLE casos (dow int, inicio time, cabe boolean) ON COMMIT DROP;
INSERT INTO casos VALUES
-- casos-profissional:inicio
  -- segunda: começa às 13:00
  (1, '09:00', false),
  (1, '12:45', false),
  (1, '13:00', true),
  (1, '18:30', true),
  (1, '18:45', false),
  -- terça: não trabalha
  (2, '10:00', false),
  (2, '15:00', false),
  -- quarta: 07:00 às 11:00 com intervalo; não abre o estabelecimento antes das 09:00
  (3, '08:00', false),
  (3, '08:45', false),
  (3, '09:00', true),
  (3, '09:30', true),
  (3, '09:45', false),
  (3, '10:00', false),
  (3, '10:30', true),
  (3, '10:45', false),
  (3, '15:00', false),
  -- quinta: 22:00 às 03:00, e o estabelecimento fecha à meia-noite
  (4, '10:00', false),
  (4, '21:45', false),
  (4, '22:00', true),
  (4, '23:30', true),
  (4, '23:45', false),
  (5, '00:00', false),
  -- sexta 20:00 à meia-noite e sábado da meia-noite às 12:00: a noite é uma só
  (5, '19:30', false),
  (5, '20:00', true),
  (5, '23:45', true),
  (6, '00:00', true),
  (6, '01:30', true),
  (6, '01:45', false),
  (6, '09:00', true),
  (6, '11:30', true),
  (6, '11:45', false),
  (6, '15:00', false),
  -- domingo: trabalha, mas o estabelecimento não abre
  (0, '10:00', false)
-- casos-profissional:fim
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
  v_loja uuid; v_dona uuid; v_prof uuid; v_prof2 uuid; v_prof3 uuid; v_serv uuid; v_cli uuid; v_ap uuid;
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
    FROM generate_series(0, 6) AS d LEFT JOIN semana_da_loja AS s ON s.dow = d;
  INSERT INTO auth.users (id, email) VALUES (v_u, 'prova-horario-' || v_u || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente da prova', '61977776666', v_u) RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Segundo da prova', true) RETURNING id INTO v_prof2;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Sem horário próprio', true) RETURNING id INTO v_prof3;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_prof2, v_serv), (v_loja, v_prof3, v_serv);
  -- o que troca de profissional vai para o segundo: ele tem o mesmo horário do primeiro
  DELETE FROM public.professional_regular_schedule WHERE shop_id = v_loja;
  INSERT INTO public.professional_regular_schedule
    (shop_id, professional_id, weekday, trabalha, start_time, end_time, pausa_inicio, pausa_fim)
  SELECT v_loja, p, d, s.dow IS NOT NULL, s.abre, s.fecha, s.pausa_i, s.pausa_f
    FROM unnest(ARRAY[v_prof, v_prof2]) AS p CROSS JOIN generate_series(0, 6) AS d
    LEFT JOIN semana_do_profissional AS s ON s.dow = d;
  -- o atendimento que será remarcado: daqui a cinco semanas, para nunca coincidir com um caso
  v_ini := (v_seg + 35 + time '15:00') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '30 minutes', 'confirmed', 50) RETURNING id INTO v_ap;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em) VALUES (decode(repeat('ab', 32), 'hex'), v_ap, now());
  SET LOCAL session_replication_role = origin;

  FOREACH v_tz IN ARRAY ARRAY['America/Sao_Paulo', 'America/Manaus'] LOOP
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET timezone = v_tz WHERE id = v_loja;
    SET LOCAL session_replication_role = origin;
    FOREACH v_via IN ARRAY ARRAY['conta', 'sem_conta', 'equipe', 'trocar', 'sofia', 'remarcar_conta', 'remarcar_link'] LOOP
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
    RAISE EXCEPTION E'FALHOU: % de % respostas diferentes do esperado\n%', cardinality(v_erros), n, array_to_string(v_erros[1:40], E'\n');
  END IF;
  RAISE NOTICE 'OK: % respostas certas, em sete caminhos e dois fusos', n;

  -- contraprova: às 09:00 de segunda, quem não tem horário próprio atende; linha antiga (trabalha nulo) não muda nada
  v_ini := (v_seg + time '09:00') AT TIME ZONE 'America/Manaus';
  IF pg_temp.tenta('sem_conta', v_loja, v_prof3, v_prof2, v_serv, v_cli, v_ap, v_u, v_dona, v_ini) <> 'aceita' THEN
    RAISE EXCEPTION 'FALHOU: quem não tem horário próprio deixou de seguir o estabelecimento';
  END IF;
  INSERT INTO public.professional_regular_schedule (shop_id, professional_id, weekday, start_time, end_time)
  VALUES (v_loja, v_prof3, 1, '15:00', '16:00');
  IF pg_temp.tenta('sem_conta', v_loja, v_prof3, v_prof2, v_serv, v_cli, v_ap, v_u, v_dona, v_ini) <> 'aceita' THEN
    RAISE EXCEPTION 'FALHOU: a linha antiga, sem "trabalha", passou a valer';
  END IF;
END $$;

-- ── quem lê, quem salva e a lista de quem fica de fora ──
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda um SQL que devolve jsonb como a pessoa (ou anônimo); recusa de privilégio vira {"erro": ...}
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := jsonb_build_object('erro', SQLSTATE);
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.salvar(_quem text, _prof text, _dias jsonb, _versao int, _vistos text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_salvar_horario_do_profissional(%L, %L, %L, %L)', pg_temp.id(_prof), _dias, _versao, _vistos))
$f$;
CREATE FUNCTION pg_temp.ler(_quem text, _prof text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_path_query_first(pg_temp.como(_quem, format('SELECT public.brizu_horarios_dos_profissionais(%L)', pg_temp.id('loja'))),
                                '$[*] ? (@.professional_id == $p)', jsonb_build_object('p', pg_temp.id(_prof)))
$f$;
-- a semana inteira igual, com uma troca opcional no domingo
CREATE FUNCTION pg_temp.semana(_inicio text, _fim text, _domingo jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_agg(jsonb_build_object('weekday', d, 'trabalha', true, 'inicio', _inicio, 'fim', _fim, 'pausa_inicio', NULL, 'pausa_fim', NULL)
                   || CASE WHEN d = 0 THEN _domingo ELSE '{}' END ORDER BY d)
    FROM generate_series(0, 6) AS d
$f$;

DO $$
DECLARE
  v_loja uuid; v_loja_b uuid; v_ro uuid; v_x uuid; v_serv uuid; v_cli uuid; q text;
  v_dia constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  c record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'colega', 'dona_b', 'cliente'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-horario-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Horário A', 'prova-horario-a-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Horário B', 'prova-horario-b-' || pg_temp.id('dona_b'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Horário RO', 'prova-horario-ro-' || pg_temp.id('dona'), now() - interval '60 days', 'America/Sao_Paulo')
  RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional'), (v_loja, pg_temp.id('colega'), 'professional'),
    (v_loja_b, pg_temp.id('dona_b'), 'owner'), (v_ro, pg_temp.id('dona'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '09:00', '19:00', false FROM generate_series(0, 6) AS d
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = '09:00', closes_at = '19:00', closed = false, break_start = NULL, break_end = NULL;
  FOR c IN SELECT * FROM (VALUES ('bia', v_loja, 'prof'), ('caio', v_loja, 'colega'), ('de_outra', v_loja_b, NULL), ('do_vencido', v_ro, NULL)) AS t(nome, loja, conta) LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (c.loja, c.nome, pg_temp.id(c.conta), true) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (c.nome, v_x);
  END LOOP;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte') RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Ana', '11933330001', pg_temp.id('cliente')) RETURNING id INTO v_cli;
  FOR c IN SELECT * FROM (VALUES
      ('manha', v_dia + 7, time '10:00', 'confirmed'), ('tarde', v_dia + 7, time '15:00', 'pending'),
      ('encaixe', v_dia + 7, time '22:00', 'confirmed'), ('cancelado', v_dia + 8, time '10:00', 'canceled'),
      ('passado', v_dia - 7, time '10:00', 'confirmed')) AS t(nome, dia, hora, situacao) LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, pg_temp.id('bia'), v_serv, v_cli, (c.dia + c.hora) AT TIME ZONE 'America/Sao_Paulo',
            (c.dia + c.hora + interval '30 minutes') AT TIME ZONE 'America/Sao_Paulo', c.situacao::public.appointment_status, 50)
    RETURNING id INTO v_x;
    INSERT INTO ids VALUES (c.nome, v_x);
  END LOOP;
  SET LOCAL session_replication_role = origin;
END $$;

DO $$
DECLARE p text; q text; r jsonb; s jsonb; v_antes text;
BEGIN
  -- ninguém chega às tabelas pela API
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.confere(NOT has_any_column_privilege(p, 'public.professional_regular_schedule', 'SELECT, INSERT, UPDATE')
      AND NOT has_table_privilege(p, 'public.professional_regular_schedule', 'DELETE'), p || ' chega a professional_regular_schedule');
    PERFORM pg_temp.confere(NOT has_table_privilege(p, 'private.brizu_versao_do_horario', 'SELECT, INSERT, UPDATE, DELETE'), p || ' chega à versão');
  END LOOP;

  -- papéis
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'colega', 'cliente', 'dona_b'] LOOP
    r := pg_temp.salvar(q, 'bia', pg_temp.semana('09:00', '19:00'), 0);
    PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO', q || ' salvou o horário: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.salvar('anonimo', 'bia', NULL, 0) ->> 'erro' = '42501', 'anônimo salvou o horário');
  PERFORM pg_temp.confere(pg_temp.salvar('gerente', 'de_outra', NULL, 0) ->> 'code' = 'SEM_PERMISSAO', 'gerente salvou em outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.salvar('dona', 'do_vencido', NULL, 0) ->> 'code' = 'SOMENTE_LEITURA', 'salvou com o plano vencido');
  FOREACH q IN ARRAY ARRAY['anonimo', 'cliente', 'dona_b'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(q, format('SELECT public.brizu_horarios_dos_profissionais(%L)', pg_temp.id('loja'))) ->> 'erro' = '42501',
      q || ' leu os horários');
  END LOOP;

  -- o que não é uma semana
  FOR s IN SELECT x FROM (VALUES
      ('{}'::jsonb), ('[]'), ('null'), ('[1,2,3,4,5,6,7]'),
      (pg_temp.semana('09:00', '19:00') - 6),
      (pg_temp.semana('09:00', '19:00', '{"weekday":3}')), (pg_temp.semana('09:00', '19:00', '{"weekday":7}')),
      (pg_temp.semana('09:00', '19:00', '{"trabalha":null}')), (pg_temp.semana('09:00', '19:00', '{"trabalha":"true"}')),
      (pg_temp.semana('09:00', '09:00')), (pg_temp.semana('9:00', '19:00')), (pg_temp.semana('09:00', '24:00')), (pg_temp.semana('09:00', NULL)),
      (pg_temp.semana('09:00', '19:00', '{"pausa_inicio":"12:00"}')), (pg_temp.semana('09:00', '19:00', '{"pausa_fim":"12:00"}')),
      (pg_temp.semana('09:00', '19:00', '{"pausa_inicio":"12:00","pausa_fim":"12:00"}')),
      (pg_temp.semana('09:00', '19:00', '{"pausa_inicio":"","pausa_fim":""}'))) AS t(x) LOOP
    r := pg_temp.salvar('gerente', 'bia', s, 0);
    PERFORM pg_temp.confere(r ->> 'code' = 'HORARIO', 'aceitou ' || s::text || ': ' || r::text);
  END LOOP;

  PERFORM pg_temp.confere(pg_temp.ler('gerente', 'bia') = jsonb_build_object('professional_id', pg_temp.id('bia'), 'nome', 'bia', 'ativo', true, 'eu', false, 'proprio', false, 'versao', 0),
    'antes de tudo: ' || (pg_temp.ler('gerente', 'bia'))::text);

  -- das 13:00 às 19:00: só o das 10:00 sai; o encaixe das 22:00, o cancelado e o passado não entram na lista
  SELECT string_agg(a.id || a.starts_at::text || a.status, ',' ORDER BY a.id) INTO v_antes
    FROM public.appointments AS a WHERE a.professional_id = pg_temp.id('bia') AND a.id <> pg_temp.id('manha');
  r := pg_temp.salvar('gerente', 'bia', pg_temp.semana('13:00', '19:00'), 0);
  PERFORM pg_temp.confere(r ->> 'code' = 'FICAM_DE_FORA' AND (r ->> 'total')::int = 1
    AND r #>> '{atendimentos,0,id}' = pg_temp.id('manha')::text AND r #>> '{atendimentos,0,cliente}' = 'Ana'
    AND r #>> '{atendimentos,0,servico}' = 'Corte' AND r #>> '{atendimentos,0,profissional}' = 'bia'
    AND r #>> '{atendimentos,0,starts_at}' IS NOT NULL, 'a lista de quem fica de fora: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.ler('gerente', 'bia') ->> 'versao' = '0', 'a prévia gravou');

  -- o atendimento mudou de hora entre ver e confirmar: a lista volta
  UPDATE public.appointments SET starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' WHERE id = pg_temp.id('manha');
  s := pg_temp.salvar('gerente', 'bia', pg_temp.semana('13:00', '19:00'), 0, r ->> 'conferencia');
  PERFORM pg_temp.confere(s ->> 'code' = 'FICAM_DE_FORA' AND s ->> 'conferencia' <> r ->> 'conferencia', 'gravou com a lista velha: ' || s::text);
  r := pg_temp.salvar('gerente', 'bia', pg_temp.semana('13:00', '19:00', '{"trabalha":false}'), 0, s ->> 'conferencia');
  IF extract(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')) = 0 THEN
    -- hoje é domingo: na folga de domingo o das 15:00 também sai, e a lista é outra
    PERFORM pg_temp.confere((r ->> 'total')::int = 2, 'a folga do dia não entrou na lista: ' || r::text);
    r := pg_temp.salvar('gerente', 'bia', pg_temp.semana('13:00', '19:00', '{"trabalha":false}'), 0, r ->> 'conferencia');
  END IF;
  PERFORM pg_temp.confere(r = '{"ok":true,"versao":1}', 'confirmar a lista: ' || r::text);
  PERFORM pg_temp.confere(v_antes = (SELECT string_agg(a.id || a.starts_at::text || a.status, ',' ORDER BY a.id)
    FROM public.appointments AS a WHERE a.professional_id = pg_temp.id('bia') AND a.id <> pg_temp.id('manha'))
    AND EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = pg_temp.id('manha') AND a.status = 'confirmed'), 'salvar o horário mexeu em atendimento');

  -- outra tela com a versão antiga não grava por cima
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin'] LOOP
    PERFORM pg_temp.confere(pg_temp.salvar(q, 'bia', NULL, 0) ->> 'code' = 'MUDOU', q || ' gravou por cima');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.salvar('dona', 'bia', NULL, NULL) ->> 'code' = 'MUDOU', 'gravou sem dizer a versão');

  -- quem lê o quê
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof'] LOOP
    r := pg_temp.ler(q, 'bia');
    PERFORM pg_temp.confere(r ->> 'proprio' = 'true' AND r ->> 'versao' = '1' AND jsonb_array_length(r -> 'dias') = 7
      AND r #> '{dias,0}' = '{"weekday":0,"trabalha":false,"inicio":null,"fim":null,"pausa_inicio":null,"pausa_fim":null}'
      AND r #> '{dias,1}' = '{"weekday":1,"trabalha":true,"inicio":"13:00","fim":"19:00","pausa_inicio":null,"pausa_fim":null}', q || ' leu: ' || coalesce(r::text, 'nada'));
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.ler('colega', 'bia') IS NULL AND pg_temp.ler('prof', 'caio') IS NULL
    AND pg_temp.ler('colega', 'caio') ->> 'proprio' = 'false' AND pg_temp.ler('colega', 'caio') ->> 'eu' = 'true',
    'o profissional leu o horário do colega, ou não leu o dele');
  PERFORM pg_temp.confere(pg_temp.ler('recepcao', 'caio') ->> 'proprio' = 'false', 'a recepção não leu o de todos');

  -- voltar ao do estabelecimento: ninguém sai, e a versão continua contando
  PERFORM pg_temp.confere(pg_temp.salvar('admin', 'bia', NULL, 1) = '{"ok":true,"versao":2}', 'voltar ao do estabelecimento');
  PERFORM pg_temp.confere(pg_temp.ler('gerente', 'bia') = jsonb_build_object('professional_id', pg_temp.id('bia'), 'nome', 'bia', 'ativo', true, 'eu', false, 'proprio', false, 'versao', 2), 'depois de voltar');
  -- só vira a noite quem trabalha onde o estabelecimento também vira (20261124003704)
  UPDATE public.business_hours SET opens_at = '18:00', closes_at = '02:00', break_start = NULL, break_end = NULL, closed = false WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.confere(pg_temp.salvar('socia', 'caio', pg_temp.semana('18:00', '02:00', '{"pausa_inicio":"23:45","pausa_fim":"00:15"}'), 0) ->> 'ok' = 'true',
    'término no dia seguinte, com intervalo que cruza a meia-noite');
END $$;

-- ── encaixe, atraso e troca de serviço: a Bia não trabalha em dia nenhum; o Caio segue o estabelecimento, aberto direto ──
CREATE FUNCTION pg_temp.tres_caminhos(_quem text, _conta text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_curto uuid; v_longo uuid; v_ap uuid; v_troca jsonb; v_atraso text; v_servico text; v_agora text;
  v_cli constant uuid := (SELECT c.id FROM public.clients AS c WHERE c.shop_id = pg_temp.id('loja') LIMIT 1);
  v_ini constant timestamptz := clock_timestamp() + interval '1 minute';
  v_depois constant timestamptz := ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 20 + time '10:00') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.services (shop_id, name, duration_minutes, price, active) VALUES (pg_temp.id('loja'), 'Curto ' || _quem, 30, 50, true) RETURNING id INTO v_curto;
  INSERT INTO public.services (shop_id, name, duration_minutes, price, active) VALUES (pg_temp.id('loja'), 'Longo ' || _quem, 60, 50, true) RETURNING id INTO v_longo;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (pg_temp.id('loja'), pg_temp.id(_quem), v_curto), (pg_temp.id('loja'), pg_temp.id(_quem), v_longo);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id(_quem), v_curto, v_cli, v_ini, v_ini + interval '30 minutes', 'confirmed', 50) RETURNING id INTO v_ap;
  v_atraso := private.brizu_conta_do_atraso(pg_temp.id(_quem), 10) #>> '{0,impede}';
  UPDATE public.appointments SET starts_at = v_depois, ends_at = v_depois + interval '30 minutes' WHERE id = v_ap;
  SET LOCAL session_replication_role = origin;

  v_troca := pg_temp.como('dona', format('SELECT public.brizu_trocar_servico(%L, %L, %L)', v_ap, v_longo, v_curto)) -> 'troca';
  v_troca := pg_temp.como('dona', format('SELECT public.brizu_trocar_servico(%L, %L, %L, false, false, %L, %L)', v_ap, v_longo, v_curto, 'manter', v_troca));
  v_servico := coalesce(v_troca ->> 'code', 'aceita');
  v_troca := pg_temp.como(_conta, format('SELECT public.brizu_atender_agora(%L, %L, NULL, %L)', pg_temp.id(_quem), v_curto, 'Chegou'));
  v_agora := coalesce(v_troca ->> 'code', 'aceita');
  RETURN concat_ws(', ', 'atraso ' || coalesce(v_atraso, 'aceita'), 'servico ' || v_servico, 'agora ' || v_agora);
END $f$;

DO $$
DECLARE v text;
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET profissional_atende_sem_hora = true WHERE id = pg_temp.id('loja');
  UPDATE public.business_hours SET opens_at = '00:00', closes_at = '00:00', break_start = NULL, break_end = NULL, closed = false WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.professional_regular_schedule WHERE shop_id = pg_temp.id('loja');
  INSERT INTO public.professional_regular_schedule (shop_id, professional_id, weekday, trabalha)
  SELECT pg_temp.id('loja'), pg_temp.id('bia'), d, false FROM generate_series(0, 6) AS d;
  SET LOCAL session_replication_role = origin;
  v := pg_temp.tres_caminhos('bia', 'prof');
  PERFORM pg_temp.confere(v = 'atraso FORA_DO_EXPEDIENTE, servico FORA_DO_EXPEDIENTE, agora FORA_DO_EXPEDIENTE', 'quem não trabalha: ' || v);
  v := pg_temp.tres_caminhos('caio', 'colega');
  PERFORM pg_temp.confere(v = 'atraso aceita, servico aceita, agora aceita', 'quem segue o estabelecimento: ' || v);
END $$;

-- a tela Horário da equipe (20261124003704): o nome na leitura e o que a gravação recusa
DO $$
DECLARE
  c record; r jsonb; v_versao int;
BEGIN
  UPDATE public.business_hours SET opens_at = '09:00', closes_at = '19:00', break_start = NULL, break_end = NULL, closed = false
   WHERE shop_id = pg_temp.id('loja');
  -- no sábado o estabelecimento passa da meia-noite
  UPDATE public.business_hours SET opens_at = '18:00', closes_at = '02:00' WHERE shop_id = pg_temp.id('loja') AND weekday = 6;
  r := pg_temp.ler('recepcao', 'bia');
  PERFORM pg_temp.confere(r ->> 'nome' = (SELECT p.name FROM public.professionals AS p WHERE p.id = pg_temp.id('bia'))
                          AND r -> 'ativo' = 'true'::jsonb AND NOT r ? 'commission_pct', 'a leitura da recepção: ' || r::text);
  v_versao := (r ->> 'versao')::int;
  FOR c IN SELECT * FROM (VALUES
      (0, '18:00', '09:00', NULL, NULL, 'FIM_ANTES_DO_INICIO'),
      (0, '13:00', '19:00', '12:00', '14:00', 'INTERVALO_FORA'),
      (0, '13:00', '19:00', '15:00', '14:00', 'INTERVALO_FORA'),
      (0, '13:00', '19:00', '18:00', '20:00', 'INTERVALO_FORA'),
      (6, '20:00', '02:00', '03:00', '04:00', 'INTERVALO_FORA'),
      (0, '07:00', '22:00', '12:00', '13:00', NULL),
      (0, '13:00', '00:00', NULL, NULL, NULL),
      (6, '20:00', '02:00', '23:30', '00:30', NULL)) AS t(dia, inicio, fim, pausa, volta, certo) LOOP
    r := pg_temp.salvar('gerente', 'bia', (
      SELECT jsonb_agg(CASE WHEN d = c.dia
               THEN jsonb_build_object('weekday', d, 'trabalha', true, 'inicio', c.inicio, 'fim', c.fim, 'pausa_inicio', c.pausa, 'pausa_fim', c.volta)
               ELSE jsonb_build_object('weekday', d, 'trabalha', false) END)
        FROM generate_series(0, 6) AS d), v_versao);
    IF c.certo IS NULL THEN
      -- a lista de quem fica de fora também é aceite do horário: nada foi recusado pelo turno
      PERFORM pg_temp.confere((r ->> 'ok')::boolean OR r ->> 'code' = 'FICAM_DE_FORA', format('%s às %s recusado: %s', c.inicio, c.fim, r));
      v_versao := coalesce((r ->> 'versao')::int, v_versao);
    ELSE
      PERFORM pg_temp.confere(r ->> 'code' = c.certo AND (r ->> 'weekday')::int = c.dia,
                              format('%s às %s, intervalo %s a %s: esperado %s, veio %s', c.inicio, c.fim, c.pausa, c.volta, c.certo, r));
    END IF;
  END LOOP;
END $$;

ROLLBACK;
