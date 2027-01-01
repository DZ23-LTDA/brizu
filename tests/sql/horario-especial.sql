-- Horário especial de uma data (migração 20261124003701, R62 B3, item 1.701).
--   1. quem lê e quem salva, pelos seis papéis, o estranho e o anônimo, inclusive por chamada direta ao banco;
--      o motivo nunca chega ao visitante nem a quem não é da equipe;
--   2. a lista de quem fica de fora, a versão, o dia passado e o dia fechado;
--   3. a regra vale na régua e nos sete caminhos que gravam horário: reserva pela conta e sem conta, equipe (marcar e
--      trocar de profissional), Sofia, remarcação do cliente pela conta e pelo link.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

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
CREATE FUNCTION pg_temp.salvar(_quem text, _dia date, _horario jsonb, _versao int, _vistos text DEFAULT NULL,
                              _loja text DEFAULT 'loja') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_salvar_dia_especial(%L, %L, %L, %L, %L)',
                                    pg_temp.id(_loja), _dia, _horario, _versao, _vistos))
$f$;
CREATE FUNCTION pg_temp.equipe(_quem text, _dia date) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_dias_especiais(%L, %L, %L)', pg_temp.id('loja'), _dia, _dia))
$f$;
CREATE FUNCTION pg_temp.visitante(_quem text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_dias_especiais_publicos(%L)', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.hora(_dia date, _h text) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT (_dia + _h::time) AT TIME ZONE 'America/Sao_Paulo'
$f$;
CREATE FUNCTION pg_temp.cabe(_dia date, _h text) RETURNS boolean LANGUAGE sql AS $f$
  SELECT private.brizu_no_expediente(pg_temp.id('loja'), pg_temp.hora(_dia, _h), pg_temp.hora(_dia, _h) + interval '30 minutes')
$f$;

DO $$
DECLARE
  v_loja uuid; v_loja_b uuid; v_ro uuid; v_x uuid; v_serv uuid; v_cli uuid; q text;
  v_dia constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  c record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'dona_b', 'cliente', 'estranho'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-especial-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Especial A', 'prova-especial-a-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Especial B', 'prova-especial-b-' || pg_temp.id('dona_b'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Especial RO', 'prova-especial-ro-' || pg_temp.id('dona'), now() - interval '60 days', 'America/Sao_Paulo')
  RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional'),
    (v_loja_b, pg_temp.id('dona_b'), 'owner'), (v_ro, pg_temp.id('dona'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('loja', v_loja), ('vencido', v_ro), ('loja_b', v_loja_b);
  -- a semana: aberta das 09:00 às 19:00, fechada no dia da semana de "daqui a oito dias"
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '09:00', '19:00', d = extract(dow FROM v_dia + 8)::int FROM generate_series(0, 6) AS d
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = '09:00', closes_at = '19:00', closed = excluded.closed, break_start = NULL, break_end = NULL;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Bia', pg_temp.id('prof'), true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('bia', v_x);
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte') RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Ana', '11933330002', pg_temp.id('cliente')) RETURNING id INTO v_cli;
  FOR c IN SELECT * FROM (VALUES
      ('manha', v_dia + 7, time '10:00'), ('tarde', v_dia + 7, time '16:00'), ('outro_dia', v_dia + 9, time '16:00')) AS t(nome, dia, hora) LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, pg_temp.id('bia'), v_serv, v_cli, (c.dia + c.hora) AT TIME ZONE 'America/Sao_Paulo',
            (c.dia + c.hora + interval '30 minutes') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50)
    RETURNING id INTO v_x;
    INSERT INTO ids VALUES (c.nome, v_x);
  END LOOP;
  SET LOCAL session_replication_role = origin;
END $$;

DO $$
DECLARE
  q text; p text; r jsonb; s jsonb;
  v_dia constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_vespera constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7;
  v_fechado constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 8;
  c_horario constant jsonb := '{"abre":"09:00","fecha":"14:00","motivo":"véspera: segredo da equipe"}';
BEGIN
  -- ninguém chega às tabelas pela API; o servidor só lê
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.confere(NOT has_any_column_privilege(p, 'public.brizu_horarios_especiais', 'SELECT, INSERT, UPDATE')
      AND NOT has_table_privilege(p, 'public.brizu_horarios_especiais', 'DELETE'), p || ' chega à tabela');
    PERFORM pg_temp.confere(NOT has_table_privilege(p, 'private.brizu_versao_do_dia_especial', 'SELECT, INSERT, UPDATE, DELETE'), p || ' chega à versão');
  END LOOP;
  PERFORM pg_temp.confere(has_table_privilege('service_role', 'public.brizu_horarios_especiais', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.brizu_horarios_especiais', 'INSERT, UPDATE, DELETE'), 'o servidor grava na tabela ou não lê');

  -- papéis que não salvam
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'cliente', 'dona_b', 'estranho'] LOOP
    r := pg_temp.salvar(q, v_vespera, c_horario, 0);
    PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO', q || ' salvou o dia especial: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.salvar('anonimo', v_vespera, c_horario, 0) ->> 'erro' = '42501', 'anônimo salvou');
  PERFORM pg_temp.confere(pg_temp.salvar('gerente', v_vespera, c_horario, 0, NULL, 'loja_b') ->> 'code' = 'SEM_PERMISSAO', 'gerente salvou em outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_vespera, c_horario, 0, NULL, 'vencido') ->> 'code' = 'SOMENTE_LEITURA', 'salvou com o plano vencido');
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_dia - 1, c_horario, 0) ->> 'code' = 'DIA_PASSADO', 'criou um dia passado');
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_dia - 1, NULL, 0) ->> 'code' = 'DIA_PASSADO', 'removeu um dia passado');

  -- o que não é um horário
  FOR s IN SELECT x FROM (VALUES
      ('{}'::jsonb), ('[]'), ('{"abre":"9:00","fecha":"14:00"}'), ('{"abre":"09:00","fecha":"24:00"}'), ('{"abre":"09:00"}'),
      ('{"abre":"09:00","fecha":"09:00"}'), ('{"abre":"09:00","fecha":"14:00","pausa_inicio":"12:00"}'),
      ('{"abre":"09:00","fecha":"14:00","pausa_inicio":"12:00","pausa_fim":"12:00"}'),
      (jsonb_build_object('abre', '09:00', 'fecha', '14:00', 'motivo', repeat('x', 121)))) AS t(x) LOOP
    r := pg_temp.salvar('gerente', v_vespera, s, 0);
    PERFORM pg_temp.confere(r ->> 'code' = 'HORARIO', 'aceitou ' || s::text || ': ' || r::text);
  END LOOP;

  -- intervalo que não deixa nenhuma hora (20261124003705); sobrando uma ponta, serve
  FOR s IN SELECT x FROM (VALUES
      ('{"abre":"09:00","fecha":"14:00","pausa_inicio":"09:00","pausa_fim":"14:00"}'::jsonb),
      ('{"abre":"09:00","fecha":"14:00","pausa_inicio":"08:00","pausa_fim":"15:00"}'),
      ('{"abre":"20:00","fecha":"02:00","pausa_inicio":"20:00","pausa_fim":"02:00"}')) AS t(x) LOOP
    r := pg_temp.salvar('gerente', v_dia + 50, s, 0);
    PERFORM pg_temp.confere(r ->> 'code' = 'PAUSA_TODA', 'aceitou o intervalo do dia todo ' || s::text || ': ' || r::text);
  END LOOP;
  r := pg_temp.salvar('gerente', v_dia + 50, '{"abre":"09:00","fecha":"14:00","pausa_inicio":"09:00","pausa_fim":"13:00"}', 0);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true', 'recusou o intervalo que deixa uma hora: ' || r::text);

  -- a lista de quem fica de fora: só o das 16h da data; o das 10h cabe e o de outro dia não conta
  PERFORM pg_temp.confere(pg_temp.cabe(v_vespera, '16:00'), 'pré-condição: 16h cabe antes');
  r := pg_temp.salvar('gerente', v_vespera, c_horario, 0);
  PERFORM pg_temp.confere(r ->> 'code' = 'FICAM_DE_FORA' AND (r ->> 'total')::int = 1
    AND r #>> '{atendimentos,0,id}' = pg_temp.id('tarde')::text AND r #>> '{atendimentos,0,cliente}' = 'Ana', 'a lista: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.cabe(v_vespera, '16:00') AND pg_temp.equipe('gerente', v_vespera) = '[]', 'a prévia gravou');
  s := pg_temp.salvar('gerente', v_vespera, c_horario, 0, 'conferencia-velha');
  PERFORM pg_temp.confere(s ->> 'code' = 'FICAM_DE_FORA', 'gravou com a lista errada: ' || s::text);
  s := pg_temp.salvar('gerente', v_vespera, c_horario, 0, r ->> 'conferencia');
  PERFORM pg_temp.confere(s = '{"ok":true,"versao":1}', 'confirmar a lista: ' || s::text);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = pg_temp.id('tarde') AND a.status = 'confirmed'
    AND a.starts_at = pg_temp.hora(v_vespera, '16:00')), 'salvar mexeu no atendimento');

  -- a regra vale na régua: 10h cabe, 15h não, e o dia seguinte segue a semana
  PERFORM pg_temp.confere(pg_temp.cabe(v_vespera, '10:00') AND pg_temp.cabe(v_vespera, '13:30') AND NOT pg_temp.cabe(v_vespera, '14:00')
    AND NOT pg_temp.cabe(v_vespera, '15:00') AND pg_temp.cabe(v_dia + 9, '15:00'), 'a régua não seguiu o horário da data');

  -- quem lê: a equipe vê o motivo; os outros não
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof'] LOOP
    r := pg_temp.equipe(q, v_vespera);
    PERFORM pg_temp.confere(r #>> '{0,abre}' = '09:00' AND r #>> '{0,fecha}' = '14:00' AND r #>> '{0,versao}' = '1'
      AND r #>> '{0,motivo}' = 'véspera: segredo da equipe', q || ' leu: ' || coalesce(r::text, 'nada'));
  END LOOP;
  FOREACH q IN ARRAY ARRAY['anonimo', 'cliente', 'dona_b', 'estranho'] LOOP
    PERFORM pg_temp.confere(pg_temp.equipe(q, v_vespera) ->> 'erro' = '42501', q || ' leu a lista da equipe');
  END LOOP;

  -- o visitante: nada enquanto a página não está publicada; publicada, sem motivo nem versão
  PERFORM pg_temp.confere(pg_temp.visitante('anonimo') = '[]', 'mostrou de estabelecimento não publicado');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true, city = 'Brasília', state = 'DF'
   WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  FOREACH q IN ARRAY ARRAY['anonimo', 'cliente', 'estranho'] LOOP
    r := pg_temp.visitante(q);
    PERFORM pg_temp.confere(jsonb_array_length(r) = 1 AND r #>> '{0,fecha}' = '14:00' AND r::text NOT LIKE '%segredo%'
      AND NOT (r -> 0) ?| ARRAY['motivo', 'versao'], q || ' leu como visitante: ' || r::text);
  END LOOP;

  -- o teto de 30 dias é do banco
  PERFORM pg_temp.confere(pg_temp.salvar('admin', v_dia + 40, c_horario, 0) ->> 'ok' = 'true', 'salvar daqui a 40 dias');
  PERFORM pg_temp.confere(jsonb_array_length(pg_temp.visitante('anonimo')) = 1, 'o visitante viu além de 30 dias');

  -- dia fechado na semana: o especial abre
  PERFORM pg_temp.confere(NOT pg_temp.cabe(v_fechado, '10:00'), 'pré-condição: o dia da semana está fechado');
  PERFORM pg_temp.confere(pg_temp.salvar('socia', v_fechado, '{"abre":"10:00","fecha":"12:00"}', 0) ->> 'ok' = 'true', 'abrir dia fechado na semana');
  PERFORM pg_temp.confere(pg_temp.cabe(v_fechado, '10:00') AND NOT pg_temp.cabe(v_fechado, '13:00'), 'o especial não abriu o dia');

  -- dia fechado (feriado ou "outro dia fechado") vence: não se cria especial e o visitante não vê o que havia
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, reason, starts_at, ends_at)
  VALUES (pg_temp.id('loja'), NULL, 'dia_fechado:' || v_vespera, pg_temp.hora(v_vespera, '00:00'), pg_temp.hora(v_vespera + 1, '00:00'));
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_vespera, c_horario, 1) ->> 'code' = 'DIA_FECHADO', 'gravou num dia fechado');
  -- reabrir já com o horário: quem não é gestão não reabre; a recusa da lista deixa o dia fechado
  PERFORM pg_temp.confere(pg_temp.salvar('recepcao', v_vespera, c_horario || '{"reabrir":true}', 1) ->> 'code' = 'SEM_PERMISSAO', 'recepção reabriu');
  r := pg_temp.salvar('dona', v_vespera, '{"abre":"15:00","fecha":"18:00","reabrir":true}', 1);
  PERFORM pg_temp.confere(r ->> 'code' = 'FICAM_DE_FORA' AND EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
    WHERE b.shop_id = pg_temp.id('loja') AND b.reason = 'dia_fechado:' || v_vespera), 'a recusa reabriu o dia: ' || r::text);
  r := pg_temp.salvar('dona', v_vespera, c_horario || '{"reabrir":true}', 1);
  PERFORM pg_temp.confere(r = '{"ok":true,"versao":2}' AND NOT EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
    WHERE b.shop_id = pg_temp.id('loja') AND b.reason = 'dia_fechado:' || v_vespera), 'não reabriu com o horário: ' || r::text);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, reason, starts_at, ends_at)
  VALUES (pg_temp.id('loja'), NULL, 'dia_fechado:' || v_vespera, pg_temp.hora(v_vespera, '00:00'), pg_temp.hora(v_vespera + 1, '00:00'));
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.visitante('anonimo') #>> '{0,dia}' = v_fechado::text, 'o visitante viu o dia fechado');

  -- outra tela com a versão antiga não grava por cima; remover deixa a versão para criar de novo
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_vespera, NULL, 1) ->> 'code' = 'MUDOU', 'gravou por cima');
  PERFORM pg_temp.confere(pg_temp.salvar('dona', v_vespera, NULL, NULL) ->> 'code' = 'MUDOU', 'gravou sem dizer a versão');
  r := pg_temp.salvar('dona', v_vespera, NULL, 2);
  PERFORM pg_temp.confere(r = '{"ok":true,"versao":3}', 'remover: ' || r::text);
  r := pg_temp.equipe('gerente', v_vespera);
  PERFORM pg_temp.confere(r #>> '{0,versao}' = '3' AND r #>> '{0,abre}' IS NULL, 'a data removida perdeu a versão: ' || r::text);
END $$;

-- remover o horário de um dia que ele reabriu fecha o dia de novo (20261124003705)
CREATE FUNCTION pg_temp.fechado(_dia date) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(b.reason || '|' || b.title, ',') FROM public.barber_schedule_blocks AS b
   WHERE b.shop_id = pg_temp.id('loja') AND b.professional_id IS NULL
     AND b.starts_at = pg_temp.hora(_dia, '00:00') AND b.ends_at = pg_temp.hora(_dia + 1, '00:00')
$f$;
CREATE FUNCTION pg_temp.fechar(_dia date, _tipo text, _nome text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja') AND reason LIKE '%:' || _dia;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, title, reason, starts_at, ends_at)
  VALUES (pg_temp.id('loja'), NULL, _nome, _tipo || ':' || _dia, pg_temp.hora(_dia, '00:00'), pg_temp.hora(_dia + 1, '00:00'));
  SET LOCAL session_replication_role = origin;
END $f$;
DO $$
DECLARE
  r jsonb; q text;
  v_dia constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  -- o dia do atendimento 'outro_dia', às 16h
  v_fer constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 9;
  v_normal constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 10;
  c_aberto constant jsonb := '{"abre":"09:00","fecha":"18:00","reabrir":true}';
BEGIN
  PERFORM pg_temp.fechar(v_fer, 'feriado_nacional', 'Feriado: da prova');
  r := pg_temp.salvar('dona', v_fer, c_aberto, 0);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true' AND pg_temp.fechado(v_fer) IS NULL, 'reabrir o feriado: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.equipe('recepcao', v_fer) #>> '{0,fica_fechado}' = 'Feriado: da prova', 'a leitura não diz que o dia volta a fechar');
  PERFORM pg_temp.confere(pg_temp.visitante('anonimo')::text NOT LIKE '%da prova%', 'o visitante viu o fechamento guardado');
  -- mudar só as horas não esquece o feriado
  r := pg_temp.salvar('gerente', v_fer, '{"abre":"10:00","fecha":"18:00"}', 1);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true' AND pg_temp.equipe('dona', v_fer) #>> '{0,fica_fechado}' = 'Feriado: da prova', 'mudar as horas esqueceu o feriado');

  -- remover: quem não é gestão não; quem está marcado aparece antes, e a prévia não fecha nem remove
  PERFORM pg_temp.confere(pg_temp.salvar('recepcao', v_fer, NULL, 2) ->> 'code' = 'SEM_PERMISSAO', 'recepção removeu');
  r := pg_temp.salvar('dona', v_fer, NULL, 2);
  PERFORM pg_temp.confere(r ->> 'code' = 'FICAM_DE_FORA' AND (r ->> 'total')::int = 1
    AND r #>> '{atendimentos,0,id}' = pg_temp.id('outro_dia')::text, 'quem está marcado no feriado: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.fechado(v_fer) IS NULL AND pg_temp.equipe('dona', v_fer) #>> '{0,abre}' = '10:00', 'a prévia fechou ou removeu');
  r := pg_temp.salvar('dona', v_fer, NULL, 2, r ->> 'conferencia');
  PERFORM pg_temp.confere(r = '{"ok":true,"versao":3}'
    AND pg_temp.fechado(v_fer) = 'feriado_nacional:' || v_fer || '|Feriado: da prova', 'o feriado não voltou: ' || r::text || ' ' || coalesce(pg_temp.fechado(v_fer), 'aberto'));
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = pg_temp.id('outro_dia') AND a.status = 'confirmed'), 'remover mexeu no atendimento');
  PERFORM pg_temp.confere(pg_temp.equipe('dona', v_fer) #>> '{0,fica_fechado}' = 'Feriado: da prova', 'a data removida não diz que está fechada');

  -- reaberto de novo e fechado por outra marca na tela de feriados: remover não duplica nem troca o fechamento
  r := pg_temp.salvar('dona', v_fer, c_aberto, 3);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true', 'reabrir de novo: ' || r::text);
  PERFORM pg_temp.fechar(v_fer, 'dia_fechado', 'Fechado: reforma');
  PERFORM pg_temp.confere(pg_temp.equipe('dona', v_fer) #>> '{0,fica_fechado}' = 'Fechado: reforma', 'a leitura não diz o fechamento em vigor');
  r := pg_temp.salvar('dona', v_fer, NULL, 4);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true' AND pg_temp.fechado(v_fer) = 'dia_fechado:' || v_fer || '|Fechado: reforma',
    'o fechamento feito depois: ' || r::text || ' ' || coalesce(pg_temp.fechado(v_fer), 'aberto'));

  -- as outras duas marcas voltam como eram
  FOREACH q IN ARRAY ARRAY['feriado_regional', 'dia_fechado'] LOOP
    PERFORM pg_temp.fechar(v_dia + 11, q, 'Nome ' || q);
    r := pg_temp.equipe('dona', v_dia + 11);
    r := pg_temp.salvar('dona', v_dia + 11, c_aberto, coalesce((r #>> '{0,versao}')::int, 0));
    r := pg_temp.salvar('dona', v_dia + 11, NULL, (r ->> 'versao')::int);
    PERFORM pg_temp.confere(r ->> 'ok' = 'true' AND pg_temp.fechado(v_dia + 11) = q || ':' || (v_dia + 11) || '|Nome ' || q, q || ' não voltou: ' || r::text);
  END LOOP;

  -- quem começou na véspera, onde se vira a noite, e termina dentro do dia que fecha também aparece
  PERFORM pg_temp.fechar(v_dia + 21, 'feriado_nacional', 'Feriado: da virada');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.brizu_horarios_especiais (shop_id, dia, abre, fecha) VALUES (pg_temp.id('loja'), v_dia + 20, '18:00', '02:00');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT a.shop_id, a.professional_id, a.service_id, a.client_id, pg_temp.hora(v_dia + 20, '23:30'), pg_temp.hora(v_dia + 21, '00:30'), 'confirmed', 50
    FROM public.appointments AS a WHERE a.id = pg_temp.id('outro_dia');
  SET LOCAL session_replication_role = origin;
  r := pg_temp.salvar('dona', v_dia + 21, c_aberto, 0);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true', 'o da véspera não sai do horário ao abrir o dia: ' || r::text);
  r := pg_temp.salvar('dona', v_dia + 21, NULL, 1);
  PERFORM pg_temp.confere(r ->> 'code' = 'FICAM_DE_FORA' AND (r ->> 'total')::int = 1, 'o da véspera não apareceu: ' || r::text);

  -- dia normal: volta ao horário da semana, aberto
  r := pg_temp.salvar('dona', v_normal, '{"abre":"10:00","fecha":"12:00"}', 0);
  PERFORM pg_temp.confere(pg_temp.equipe('dona', v_normal) #>> '{0,fica_fechado}' IS NULL, 'dia normal diz que volta a fechar');
  r := pg_temp.salvar('dona', v_normal, NULL, 1);
  PERFORM pg_temp.confere(r ->> 'ok' = 'true' AND pg_temp.fechado(v_normal) IS NULL AND pg_temp.cabe(v_normal, '15:00'), 'dia normal não voltou à semana: ' || r::text);
END $$;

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
  v_loja uuid; v_dona uuid; v_prof uuid; v_prof2 uuid; v_serv uuid; v_cli uuid; v_ap uuid; v_ini timestamptz;
  v_u constant uuid := gen_random_uuid();
  v_dia constant date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 15;
  v_erros text[] := '{}'; v_via text; v_veio text; c record;
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dona FROM public.shops AS s WHERE s.slug = 'ci-semente-loja-a';
  IF v_loja IS NULL THEN RAISE EXCEPTION 'FALHOU: a semente do CI (ci-semente-loja-a) não está no banco'; END IF;
  SELECT ps.professional_id, ps.service_id INTO v_prof, v_serv FROM public.professional_services AS ps WHERE ps.shop_id = v_loja LIMIT 1;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = 'America/Sao_Paulo' WHERE id = v_loja;
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = v_loja;
  DELETE FROM public.professional_regular_schedule WHERE shop_id = v_loja;
  DELETE FROM public.business_hours WHERE shop_id = v_loja;
  -- no dia seguinte, a semana de sempre; no da prova, fechado na semana e aberto das 10h às 14h só pela data
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '09:00', '19:00', d = extract(dow FROM v_dia)::int FROM generate_series(0, 6) AS d;
  INSERT INTO public.brizu_horarios_especiais (shop_id, dia, abre, fecha) VALUES (v_loja, v_dia, '10:00', '14:00');
  INSERT INTO auth.users (id, email) VALUES (v_u, 'prova-especial-' || v_u || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente da prova', '61977776665', v_u) RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Segundo da prova', true) RETURNING id INTO v_prof2;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_prof2, v_serv);
  v_ini := (v_dia + 30 + time '15:00') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '30 minutes', 'confirmed', 50) RETURNING id INTO v_ap;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em) VALUES (decode(repeat('ab', 32), 'hex'), v_ap, now());
  SET LOCAL session_replication_role = origin;

  FOREACH v_via IN ARRAY ARRAY['conta', 'sem_conta', 'equipe', 'trocar', 'sofia', 'remarcar_conta', 'remarcar_link'] LOOP
    FOR c IN SELECT * FROM (VALUES (0, time '09:30', 'fora'), (0, time '10:00', 'aceita'), (0, time '13:30', 'aceita'),
                                   (0, time '13:45', 'fora'), (0, time '15:00', 'fora'), (1, time '15:00', 'aceita')) AS t(mais, hora, certo) LOOP
      v_veio := pg_temp.tenta(v_via, v_loja, v_prof, v_prof2, v_serv, v_cli, v_ap, v_u, v_dona,
                              (v_dia + c.mais + c.hora) AT TIME ZONE 'America/Sao_Paulo');
      IF v_veio IS DISTINCT FROM c.certo THEN
        v_erros := v_erros || format('%s, +%s às %s: esperado %s, veio %s', v_via, c.mais, c.hora, c.certo, v_veio);
      END IF;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.confere(cardinality(v_erros) = 0, array_to_string(v_erros, E'\n'));
END $$;

ROLLBACK;
