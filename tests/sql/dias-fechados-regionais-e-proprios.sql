-- Fechar a loja num feriado nacional, regional ou num dia escolhido, por papel
-- (20261124002750).
--
-- Pela API de verdade: session_user = authenticator (SET SESSION
-- AUTHORIZATION), papel authenticated e o JWT de cada pessoa. Prova:
--   * a gestão (gerente, membro admin, dona) fecha e reabre feriado regional,
--     nacional e "Outro dia fechado"; a função antiga dos nacionais também;
--   * recepção, profissional, cliente e dona de outra loja são recusados (a
--     recepção continua lendo os bloqueios);
--   * loja em modo de leitura: a dona é recusada (shop_read_only);
--   * item inválido recusa o pedido inteiro: data passada, regional fora da
--     lista da loja, nacional que não é feriado, nome vazio, marca de outro tipo,
--     marca regional pela função dos nacionais;
--   * um dia, um fechamento: dia já fechado por outra marca (inclusive pela
--     função dos nacionais) ou duas marcas no mesmo dia recusam tudo;
--   * fechar de novo não duplica; reabrir só apaga a marca pedida, nunca o
--     bloqueio de profissional nem outro bloqueio da loja no mesmo dia.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.item(_marca text, _dia date, _titulo text DEFAULT 'Teste') RETURNS jsonb
LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'reason', _marca || ':' || to_char(_dia, 'YYYY-MM-DD'),
    'title', _titulo,
    'starts_at', (_dia::timestamp AT TIME ZONE 'America/Sao_Paulo'),
    'ends_at', ((_dia + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo'))
$f$;

-- chama a função como a pessoa; devolve o número ou 'erro:<SQLSTATE>:<mensagem>'
CREATE FUNCTION pg_temp.fecha(_uid uuid, _loja uuid, _fechado boolean, _itens jsonb,
                              _antiga boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE
  v text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    IF _antiga THEN
      v := public.brizu_definir_feriados_fechados(_loja, _fechado, _itens)::text;
    ELSE
      v := public.brizu_definir_dias_fechados(_loja, _fechado, _itens)::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v := 'erro:' || SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.le_blocos(_uid uuid, _loja uuid) RETURNS bigint
LANGUAGE plpgsql AS $f$
DECLARE
  n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM public.barber_schedule_blocks WHERE shop_id = _loja;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN n;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof_u constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_prof uuid;
  -- o próximo ano no fuso da loja: datas sempre futuras
  v_ano constant int := extract(year FROM (now() AT TIME ZONE 'America/Sao_Paulo'))::int + 1;
  v_regional date; v_estadual date; v_natal date; v_proprio date; v_fora date;
  v_res text;
BEGIN
  v_regional := make_date(v_ano, 12, 8);
  v_estadual := make_date(v_ano, 7, 9);
  v_natal := make_date(v_ano, 12, 25);
  v_proprio := make_date(v_ano, 3, 3);
  v_fora := make_date(v_ano, 8, 14);

  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-2750-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_gerente, v_admin, v_recepcao, v_prof_u, v_cliente, v_dona_b]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, city, state, codigo_ibge)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 2750', 'prova-2750-' || replace(v_dona::text, '-', ''), 'active',
          now() + interval '7 days', 'America/Sao_Paulo', 'Campinas', 'SP', 3509502)
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, city, state, codigo_ibge)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova 2750 B', 'prova-2750-b-' || replace(v_dona_b::text, '-', ''), 'active',
          now() - interval '1 day', 'America/Sao_Paulo', 'Campinas', 'SP', 3509502)
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_gerente, 'manager'), (v_loja, v_admin, 'admin'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof_u, 'professional');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_prof_u, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'Cliente 2750', '11900002750', v_cliente);
  -- feriados da região no próximo ano (como a importação gravaria)
  DELETE FROM public.brizu_feriados_regionais WHERE ano = v_ano AND (codigo_ibge = 3509502 OR (tipo = 'estadual' AND uf = 'SP'));
  INSERT INTO public.brizu_feriados_regionais (ano, data, nome, tipo, uf, codigo_ibge) VALUES
    (v_ano, v_regional, 'Nossa Senhora da Conceição', 'municipal', 'SP', 3509502),
    (v_ano, v_estadual, 'Revolução Constitucionalista', 'estadual', 'SP', NULL),
    (v_ano, v_natal, 'Natal municipal (prova)', 'municipal', 'SP', 3509502),
    (v_ano, make_date(v_ano, 1, 25), 'Aniversário (prova)', 'municipal', 'SP', 3509502);
  -- no mesmo dia do "outro dia fechado": um bloqueio do profissional e outro da loja
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
  VALUES (v_loja, v_prof, (v_proprio::timestamp + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_proprio::timestamp + time '11:00') AT TIME ZONE 'America/Sao_Paulo', 'Folga Ana', 'folga'),
         (v_loja, NULL, (v_proprio::timestamp + time '14:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_proprio::timestamp + time '15:00') AT TIME ZONE 'America/Sao_Paulo', 'Reforma', 'manual');
  SET LOCAL session_replication_role = origin;

  IF (SELECT access FROM private.brizu_plano_acesso(v_loja)) <> 'TRIAL'
     OR (SELECT access FROM private.brizu_plano_acesso(v_loja_b)) <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'arranjo errado: a loja devia estar em TRIAL e a B em RESTRICTED';
  END IF;

  -- 1) a gestão fecha os três tipos
  v_res := pg_temp.fecha(v_gerente, v_loja, true, jsonb_build_array(
    pg_temp.item('feriado_regional', v_regional, 'Feriado: Nossa Senhora da Conceição'),
    pg_temp.item('feriado_regional', v_estadual, 'Feriado: Revolução Constitucionalista')));
  IF v_res <> '2' THEN RAISE EXCEPTION 'a gerente devia fechar 2 regionais, veio %', v_res; END IF;
  v_res := pg_temp.fecha(v_admin, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_proprio, 'Fechado: Padroeiro')));
  IF v_res <> '1' THEN RAISE EXCEPTION 'o admin devia fechar o dia escolhido, veio %', v_res; END IF;
  v_res := pg_temp.fecha(v_gerente, v_loja, true, jsonb_build_array(pg_temp.item('feriado_nacional', v_natal, 'Feriado: Natal')));
  IF v_res <> '1' THEN RAISE EXCEPTION 'a gerente devia fechar o Natal (nacionais agora são da gestão), veio %', v_res; END IF;

  -- 2) fechar de novo não duplica
  v_res := pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_proprio, 'Fechado: Padroeiro')));
  IF v_res <> '0' THEN RAISE EXCEPTION 'fechar de novo devia dar 0, veio %', v_res; END IF;

  -- 3) fora da gestão: recusado, e a recepção continua lendo
  FOREACH v_res IN ARRAY ARRAY[
      pg_temp.fecha(v_recepcao, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora))),
      pg_temp.fecha(v_prof_u, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora))),
      pg_temp.fecha(v_cliente, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora))),
      pg_temp.fecha(v_dona_b, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora))),
      pg_temp.fecha(v_recepcao, v_loja, false, jsonb_build_array(pg_temp.item('dia_fechado', v_proprio))),
      pg_temp.fecha(v_recepcao, v_loja, true, jsonb_build_array(pg_temp.item('feriado_nacional', v_natal)), true)] LOOP
    IF v_res NOT LIKE 'erro:42501:forbidden%' THEN
      RAISE EXCEPTION 'quem não é da gestão devia ser recusado (forbidden), veio %', v_res;
    END IF;
  END LOOP;
  IF pg_temp.le_blocos(v_recepcao, v_loja) <> 6 THEN
    RAISE EXCEPTION 'a recepção devia ler os 6 bloqueios da loja, leu %', pg_temp.le_blocos(v_recepcao, v_loja);
  END IF;

  -- 4) loja em modo de leitura: a dona é recusada
  v_res := pg_temp.fecha(v_dona_b, v_loja_b, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora)));
  IF v_res NOT LIKE 'erro:42501:shop_read_only%' THEN
    RAISE EXCEPTION 'loja em modo de leitura devia recusar (shop_read_only), veio %', v_res;
  END IF;

  -- 5) item inválido recusa o pedido inteiro (o item bom junto também não entra)
  FOREACH v_res IN ARRAY ARRAY[
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora),
        pg_temp.item('dia_fechado', (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora),
        pg_temp.item('feriado_regional', v_fora))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora),
        pg_temp.item('feriado_nacional', v_fora))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_fora, '  '))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('bloqueio', v_fora))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', make_date(v_ano + 1, 1, 5)))),
      pg_temp.fecha(v_dona, v_loja, true, '[]'::jsonb)] LOOP
    IF v_res NOT LIKE 'erro:22023:invalid_closed_days%' THEN
      RAISE EXCEPTION 'item inválido devia recusar tudo (invalid_closed_days), veio %', v_res;
    END IF;
  END LOOP;
  v_res := pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('feriado_regional', v_regional)), true);
  IF v_res NOT LIKE 'erro:22023:invalid_holidays%' THEN
    RAISE EXCEPTION 'a função dos nacionais não podia aceitar marca regional, veio %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks
              WHERE shop_id = v_loja AND reason = 'dia_fechado:' || to_char(v_fora, 'YYYY-MM-DD')) THEN
    RAISE EXCEPTION 'um pedido recusado deixou bloqueio gravado';
  END IF;

  -- 5b) um dia, um fechamento (sob a trava, no banco): dia já fechado por OUTRA
  -- marca, ou duas marcas para o mesmo dia no mesmo pedido, recusa tudo
  v_res := pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', make_date(v_ano, 1, 1), 'Fechado: Ano novo')));
  IF v_res <> '1' THEN RAISE EXCEPTION 'a dona devia fechar 1º de janeiro como outro dia, veio %', v_res; END IF;
  FOREACH v_res IN ARRAY ARRAY[
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('dia_fechado', v_regional, 'Fechado: Outro'))),
      pg_temp.fecha(v_gerente, v_loja, true, jsonb_build_array(pg_temp.item('feriado_regional', v_natal, 'Feriado: Natal municipal'))),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(pg_temp.item('feriado_nacional', make_date(v_ano, 1, 1))), true),
      pg_temp.fecha(v_dona, v_loja, true, jsonb_build_array(
        pg_temp.item('feriado_regional', make_date(v_ano, 1, 25), 'Feriado: Aniversário'),
        pg_temp.item('dia_fechado', make_date(v_ano, 1, 25), 'Fechado: Aniversário')))] LOOP
    IF v_res NOT LIKE 'erro:22023:day_already_closed%' THEN
      RAISE EXCEPTION 'dia já fechado por outra marca devia recusar (day_already_closed), veio %', v_res;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks
              WHERE shop_id = v_loja AND (reason = 'dia_fechado:' || to_char(v_regional, 'YYYY-MM-DD')
                 OR reason = 'feriado_regional:' || to_char(v_natal, 'YYYY-MM-DD')
                 OR reason = 'feriado_nacional:' || to_char(make_date(v_ano, 1, 1), 'YYYY-MM-DD')
                 OR reason LIKE '%:' || to_char(make_date(v_ano, 1, 25), 'YYYY-MM-DD'))) THEN
    RAISE EXCEPTION 'um dia já fechado ganhou uma segunda marca';
  END IF;

  -- 6) reabrir só apaga a marca pedida; a dona reabre o Natal pela função antiga
  v_res := pg_temp.fecha(v_dona, v_loja, false, jsonb_build_array(pg_temp.item('dia_fechado', v_proprio)));
  IF v_res <> '1' THEN RAISE EXCEPTION 'reabrir o dia escolhido devia apagar 1, veio %', v_res; END IF;
  IF (SELECT count(*) FROM public.barber_schedule_blocks
       WHERE shop_id = v_loja AND reason IN ('folga', 'manual')) <> 2 THEN
    RAISE EXCEPTION 'reabrir apagou um bloqueio que não era do dia fechado';
  END IF;
  v_res := pg_temp.fecha(v_dona, v_loja, false, jsonb_build_array(jsonb_build_object(
    'reason', 'feriado_nacional:' || to_char(v_natal, 'YYYY-MM-DD'))), true);
  IF v_res <> '1' THEN RAISE EXCEPTION 'a dona devia reabrir o Natal pela função antiga, veio %', v_res; END IF;
  IF (SELECT count(*) FROM public.barber_schedule_blocks
       WHERE shop_id = v_loja AND reason LIKE 'feriado\_regional:%') <> 2 THEN
    RAISE EXCEPTION 'os regionais fechados deviam continuar';
  END IF;

  RAISE NOTICE 'dias-fechados-regionais-e-proprios: OK';
END $$;

ROLLBACK;
