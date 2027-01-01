-- F20 (R026), migração 20261124003030: a regra única do horário de funcionamento no BANCO.
--   dia aberto: fecha DEPOIS de abre, fecha ANTES de abre (termina no dia seguinte) ou fecha = 00:00 valem;
--   só abertura IGUAL ao fechamento (exceto 00:00 às 00:00 = 24 h) não diz quando fecha.
-- Cobre: o CHECK business_hours_duracao_check (tabela de casos, ESPELHADA em
-- tests/unit/horario-valido.test.ts: as linhas "-- caso:" abaixo são lidas por ele), a salvar_expediente_cas
-- (BH422, BH409, sem permissão), e o efeito em LINHA ANTIGA INVÁLIDA em cada caminho que atualiza
-- business_hours sem ser o editor (a linha antiga é simulada tirando o CHECK e recolocando NOT VALID).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
--
-- caso: 09:00|19:00|false|valido
-- caso: 18:00|02:00|false|valido
-- caso: 00:00|00:00|false|valido
-- caso: 09:00|00:00|false|valido
-- caso: 00:00|06:00|false|valido
-- caso: 09:00|09:00|false|invalido
-- caso: 18:30|18:30|false|invalido
-- caso: 09:00|09:00|true|valido
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_outro uuid := gen_random_uuid(); v_loja uuid; v_loja_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-horario-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_outro]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova horario A', 'prova-horario-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_outro, 'Prova horario B', 'prova-horario-b-' || replace(v_outro::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner'), (v_loja_b, v_outro, 'owner');
  DELETE FROM public.business_hours WHERE shop_id IN (v_loja, v_loja_b);
  INSERT INTO ids VALUES ('dona', v_dona), ('outro', v_outro), ('loja', v_loja), ('lojab', v_loja_b);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text) TO PUBLIC;

-- ===== 1) o CHECK, caso a caso (INSERT numa loja sem linhas; cada caso numa subtransação desfeita)
CREATE FUNCTION pg_temp.aceita(_abre text, _fecha text, _closed boolean) RETURNS boolean LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    VALUES (pg_temp.id('loja'), 3, _abre::time, _fecha::time, _closed);
    DELETE FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
    RETURN true;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%business_hours_duracao_check%' THEN RAISE; END IF;
    RETURN false;
  END;
END $f$;

DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.aceita('09:00', '19:00', false), '09:00 às 19:00 vale');
  PERFORM pg_temp.confere(pg_temp.aceita('18:00', '02:00', false), '18:00 às 02:00 (dia seguinte) vale');
  PERFORM pg_temp.confere(pg_temp.aceita('00:00', '00:00', false), '00:00 às 00:00 (24 h) vale');
  PERFORM pg_temp.confere(pg_temp.aceita('09:00', '00:00', false), '09:00 às 00:00 (meia-noite) vale');
  PERFORM pg_temp.confere(pg_temp.aceita('00:00', '06:00', false), '00:00 às 06:00 vale');
  PERFORM pg_temp.confere(NOT pg_temp.aceita('09:00', '09:00', false), '09:00 às 09:00 não vale');
  PERFORM pg_temp.confere(NOT pg_temp.aceita('18:30', '18:30', false), '18:30 às 18:30 não vale');
  PERFORM pg_temp.confere(pg_temp.aceita('09:00', '09:00', true), 'dia FECHADO com horas iguais vale (não vale a hora)');
  -- sem horas (dia aberto sem hora): o CHECK não decide (a RPC exige as duas)
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES (pg_temp.id('loja'), 3, NULL, NULL, false);
  DELETE FROM public.business_hours WHERE shop_id = pg_temp.id('loja');
END $$;

-- ===== 2) salvar_expediente_cas (pela dona, como o editor)
DO $$
DECLARE msg text; cod text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  -- grava um dia noturno e um normal (sem "antes": insere)
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '02:00', 'closed', false),
    jsonb_build_object('weekday', 2, 'opens_at', '09:00', 'closes_at', '19:00', 'closed', false)));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT count(*) FROM public.business_hours WHERE shop_id = pg_temp.id('loja')) = 2, 'a RPC gravou os dois dias');
  PERFORM pg_temp.confere((SELECT to_char(closes_at, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 1) = '02:00', 'o dia noturno ficou 18:00 às 02:00');

  -- duração zero: BH422 com a lista dos dias, e NADA é gravado (nem o dia bom)
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 4, 'opens_at', '09:00', 'closes_at', '19:00', 'closed', false),
      jsonb_build_object('weekday', 5, 'opens_at', '09:00', 'closes_at', '09:00', 'closed', false),
      jsonb_build_object('weekday', 6, 'opens_at', '10:30', 'closes_at', '10:30', 'closed', false)));
    RAISE EXCEPTION 'FALHOU: a duração zero deveria ser recusada';
  EXCEPTION WHEN SQLSTATE 'BH422' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(msg = 'expediente_duracao_zero:5,6', 'BH422 lista os dias 5 e 6, veio ' || coalesce(msg, 'nada'));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday >= 4) = 0, 'a recusa não gravou dia nenhum');

  -- 00:00 às 00:00 e dia fechado com horas iguais passam
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 4, 'opens_at', '00:00', 'closes_at', '00:00', 'closed', false),
    jsonb_build_object('weekday', 5, 'opens_at', '09:00', 'closes_at', '09:00', 'closed', true)));
  RESET ROLE;

  -- compare-and-swap: o "antes" certo muda; o "antes" velho dá BH409 e não muda nada
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 2, 'opens_at', '10:00', 'closes_at', '20:00', 'closed', false,
                       'antes', jsonb_build_object('open', '09:00', 'close', '19:00', 'closed', false))));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 2, 'opens_at', '11:00', 'closes_at', '21:00', 'closed', false,
                         'antes', jsonb_build_object('open', '09:00', 'close', '19:00', 'closed', false))));
    RAISE EXCEPTION 'FALHOU: o "antes" velho deveria dar BH409';
  EXCEPTION WHEN SQLSTATE 'BH409' THEN NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(opens_at, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 2) = '10:00', 'o "antes" velho não mudou o dia');

  -- outra loja e sem permissão: 42501
  PERFORM pg_temp.como(pg_temp.id('outro'));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 3, 'opens_at', '09:00', 'closes_at', '18:00', 'closed', false)));
    RAISE EXCEPTION 'FALHOU: dono de outra loja não grava';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
END $$;

-- ===== 2b) o intervalo pela mesma RPC (tela de Funcionamento): só muda quando o dia traz break_*
DO $$
DECLARE msg text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  -- grava com intervalo (insere, dia 6)
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 6, 'opens_at', '09:00', 'closes_at', '18:00', 'closed', false,
                       'break_start', '12:00', 'break_end', '13:00')));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(break_start, 'HH24:MI') || '-' || to_char(break_end, 'HH24:MI')
                             FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 6) = '12:00-13:00', 'o intervalo foi gravado');
  -- SEM as chaves do intervalo: o intervalo não é tocado (Configurações)
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 6, 'opens_at', '08:00', 'closes_at', '17:00', 'closed', false,
                       'antes', jsonb_build_object('open', '09:00', 'close', '18:00', 'closed', false))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(break_start, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 6) = '12:00', 'sem as chaves o intervalo não muda');
  -- com as chaves vazias: o intervalo é removido
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 6, 'opens_at', '08:00', 'closes_at', '17:00', 'closed', false,
                       'break_start', '', 'break_end', '',
                       'antes', jsonb_build_object('open', '08:00', 'close', '17:00', 'closed', false,
                                                   'break_start', '12:00', 'break_end', '13:00'))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT break_start IS NULL AND break_end IS NULL FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 6), 'chaves vazias removem o intervalo');
  -- intervalo pela metade ou igual: 22023, nada gravado
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 6, 'opens_at', '08:00', 'closes_at', '17:00', 'closed', false,
                         'break_start', '12:00', 'break_end', '',
                         'antes', jsonb_build_object('open', '08:00', 'close', '17:00', 'closed', false))));
    RAISE EXCEPTION 'FALHOU: intervalo pela metade deveria ser recusado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 6, 'opens_at', '08:00', 'closes_at', '17:00', 'closed', false,
                         'break_start', '12:00', 'break_end', '12:00',
                         'antes', jsonb_build_object('open', '08:00', 'close', '17:00', 'closed', false))));
    RAISE EXCEPTION 'FALHOU: intervalo com início igual ao fim deveria ser recusado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RESET ROLE;
END $$;

-- ===== 2c) DUAS TELAS (achado do DeepSeek Flash): o intervalo entra no compare-and-swap
DO $$
DECLARE msg text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  -- as duas telas leram a segunda (dia 1) como está: 18:00-02:00 sem intervalo; a tela B grava o intervalo 14:00-15:00
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '02:00', 'closed', false,
                       'break_start', '14:00', 'break_end', '15:00',
                       'antes', jsonb_build_object('open', '18:00', 'close', '02:00', 'closed', false,
                                                   'break_start', '', 'break_end', ''))));
  -- a tela A (que ainda acha que NÃO há intervalo) muda só o fechamento: BH409, e o intervalo da B fica
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '03:00', 'closed', false,
                         'break_start', '', 'break_end', '',
                         'antes', jsonb_build_object('open', '18:00', 'close', '02:00', 'closed', false,
                                                     'break_start', '', 'break_end', ''))));
    RAISE EXCEPTION 'FALHOU: a tela A com o intervalo velho deveria dar BH409';
  EXCEPTION WHEN SQLSTATE 'BH409' THEN NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(break_start, 'HH24:MI') || '-' || to_char(break_end, 'HH24:MI') || '|' || to_char(closes_at, 'HH24:MI')
                             FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 1) = '14:00-15:00|02:00',
    'o intervalo da tela B e o fechamento antigo seguem (nada foi apagado)');
  -- sem as chaves do intervalo (Configurações) o compare-and-swap NÃO olha o intervalo: o mesmo "antes" antigo passa
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '03:00', 'closed', false,
                       'antes', jsonb_build_object('open', '18:00', 'close', '02:00', 'closed', false))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(break_start, 'HH24:MI') || '|' || to_char(closes_at, 'HH24:MI')
                             FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 1) = '14:00|03:00',
    'sem as chaves o intervalo segue intocado e o fechamento muda');
  -- dia FECHADO com horas nulas: o "antes" vazio é lido como nulo (sem erro de conversão nem BH409 permanente)
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES (pg_temp.id('loja'), 0, NULL, NULL, true);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 0, 'opens_at', '09:00', 'closes_at', '13:00', 'closed', false,
                       'break_start', '', 'break_end', '',
                       'antes', jsonb_build_object('open', '', 'close', '', 'closed', true,
                                                   'break_start', '', 'break_end', ''))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT closed = false AND to_char(opens_at, 'HH24:MI') = '09:00'
                             FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 0),
    'abrir um dia fechado com horas nulas funciona');
END $$;

-- ===== 2d) o intervalo pela metade (só uma chave) é recusado; o "antes" da tela ANTIGA (sem as chaves) não dá BH409 falso
DO $$
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '03:00', 'closed', false, 'break_end', '',
                         'antes', jsonb_build_object('open', '18:00', 'close', '03:00', 'closed', false))));
    RAISE EXCEPTION 'FALHOU: só a chave break_end deveria ser recusada';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- a tela antiga manda break_* no dia mas não no "antes": a conferência do intervalo é pulada (como antes da 3035)
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 1, 'opens_at', '18:00', 'closes_at', '04:00', 'closed', false,
                       'break_start', '14:00', 'break_end', '15:00',
                       'antes', jsonb_build_object('open', '18:00', 'close', '03:00', 'closed', false))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(closes_at, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 1) = '04:00',
    'a tela antiga (antes sem o intervalo) ainda salva');
END $$;

-- ===== 3) LINHA ANTIGA INVÁLIDA: o que cada caminho que atualiza business_hours faz
DO $$
DECLARE r text; msg text;
BEGIN
  -- simula a linha antiga: tira o CHECK, grava 09:00 às 09:00 (quarta) e recoloca NOT VALID
  ALTER TABLE public.business_hours DROP CONSTRAINT business_hours_duracao_check;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (pg_temp.id('loja'), 3, '09:00', '09:00', false);
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;

  -- (a) mexer SÓ no intervalo mantém a hora inválida: a atualização falha, com o nome do CHECK (a tela traduz)
  BEGIN
    UPDATE public.business_hours SET break_start = '12:00', break_end = '13:00' WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
    RAISE EXCEPTION 'FALHOU: manter a hora inválida deveria falhar';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    PERFORM pg_temp.confere(msg LIKE '%business_hours_duracao_check%', 'a mensagem leva o nome do CHECK, veio ' || msg);
  END;

  -- (b) reabrir sem corrigir (closed true -> false) falha; marcar "Fechado" passa
  UPDATE public.business_hours SET closed = true WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
  BEGIN
    UPDATE public.business_hours SET closed = false WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
    RAISE EXCEPTION 'FALHOU: reabrir sem corrigir deveria falhar';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- (c) corrigir a hora passa (o CHECK avalia a linha NOVA); upsert (como o importador e o copiar-horario) com hora válida passa
  UPDATE public.business_hours SET opens_at = '09:00', closes_at = '18:00', closed = false WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
  ALTER TABLE public.business_hours DROP CONSTRAINT business_hours_duracao_check;
  UPDATE public.business_hours SET opens_at = '09:00', closes_at = '09:00' WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (pg_temp.id('loja'), 3, '08:00', '17:00', false)
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = excluded.opens_at, closes_at = excluded.closes_at, closed = excluded.closed;
  PERFORM pg_temp.confere((SELECT to_char(closes_at, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 3) = '17:00', 'o upsert com hora válida corrigiu a linha antiga');

  -- (d) caminho AUTOMÁTICO 1: o seed de horários padrão (ON CONFLICT DO NOTHING) com linha antiga inválida não falha
  ALTER TABLE public.business_hours DROP CONSTRAINT business_hours_duracao_check;
  UPDATE public.business_hours SET opens_at = '09:00', closes_at = '09:00' WHERE shop_id = pg_temp.id('loja') AND weekday = 3;
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  PERFORM public.seed_default_business_hours(pg_temp.id('loja'));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.business_hours WHERE shop_id = pg_temp.id('loja')) >= 5, 'o seed preencheu os dias que faltavam');

  -- (e) caminho AUTOMÁTICO 2: a projeção shops.business_hours (gatilho) não depende da linha ser válida e não escreve em business_hours:
  --     mexer em OUTRO dia da loja com a linha inválida ainda lá funciona e atualiza a projeção
  UPDATE public.business_hours SET closes_at = '20:00' WHERE shop_id = pg_temp.id('loja') AND weekday = 2;
  PERFORM pg_temp.confere((SELECT business_hours -> 'tue' ->> 'close' FROM public.shops WHERE id = pg_temp.id('loja')) = '20:00', 'a projeção seguiu funcionando com uma linha antiga inválida');

  -- (f) apagar a linha antiga sempre pode
  DELETE FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 3;

  -- (g) a RPC com a hora igual à antiga inválida é recusada ANTES (BH422), com a frase própria, não pelo CHECK
  ALTER TABLE public.business_hours DROP CONSTRAINT business_hours_duracao_check;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES (pg_temp.id('loja'), 3, '09:00', '09:00', false);
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
      jsonb_build_object('weekday', 3, 'opens_at', '09:00', 'closes_at', '09:00', 'closed', false,
                         'antes', jsonb_build_object('open', '09:00', 'close', '09:00', 'closed', false))));
    RAISE EXCEPTION 'FALHOU: a RPC deveria recusar a hora igual';
  EXCEPTION WHEN SQLSTATE 'BH422' THEN NULL;
  END;
  -- ...e a correção pela RPC (com o "antes" da linha antiga) passa
  PERFORM public.salvar_expediente_cas(pg_temp.id('loja'), jsonb_build_array(
    jsonb_build_object('weekday', 3, 'opens_at', '09:00', 'closes_at', '18:00', 'closed', false,
                       'antes', jsonb_build_object('open', '09:00', 'close', '09:00', 'closed', false))));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT to_char(closes_at, 'HH24:MI') FROM public.business_hours WHERE shop_id = pg_temp.id('loja') AND weekday = 3) = '18:00', 'a correção pela RPC gravou 18:00');
END $$;

-- ===== 4) o CHECK existe NOT VALID e a função segue só para quem pode
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT NOT convalidated FROM pg_constraint WHERE conname = 'business_hours_duracao_check'), 'o CHECK é NOT VALID');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.salvar_expediente_cas(uuid, jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.salvar_expediente_cas(uuid, jsonb)', 'EXECUTE'), 'só authenticated executa salvar_expediente_cas');
  RAISE NOTICE 'OK: horário do dia (duração zero) e linhas antigas';
END $$;

ROLLBACK;
