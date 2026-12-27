-- Um atendimento gera UMA receita, no dia da loja (migração 20261124003148), pela API de verdade:
-- a dona abre e fecha a comanda como authenticated (por isso roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   concluir e depois cobrar: a comanda assume a linha da conclusão, e o histórico guarda o antes;
--   cobrar e depois concluir: a conclusão não lança; fidelidade e comissão continuam saindo;
--   desconto de 100%: sem receita nas duas ordens, com histórico quando havia uma;
--   comanda só com produto: duas receitas (são duas vendas); comanda cancelada: não mexe no livro;
--   abrir de novo devolve a mesma comanda; cancelado, falta e outra loja não abrem; o profissional
--     não abre; pacote (preço zero) abre sem item;
--   a API não grava finance_entries.appointment_id; o histórico não se altera, e só a dona lê;
--   20:59, 21:00 e 23:30 do último dia do mês (America/Sao_Paulo) caem no próprio dia, na conclusão;
--     o lançamento sem data e dz23_record_cash_entry usam o dia de hoje na loja;
--   atendimento concluído não se apaga; apagar a loja leva tudo, inclusive o histórico.
-- As duas ordens AO MESMO TEMPO estão em tests/sql/receita-do-atendimento-concorrencia.sh.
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
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;

-- as receitas do atendimento (as dele e as da comanda dele), em texto:
-- valor:forma:dia:tem comanda:tem atendimento, separadas por vírgula
CREATE FUNCTION pg_temp.livro(_ag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(f.amount_cents || ':' || coalesce(f.payment_method, '-') || ':' || f.entry_date
           || ':' || (f.comanda_id IS NOT NULL)::text || ':' || (f.appointment_id IS NOT NULL)::text, ','
           ORDER BY f.amount_cents), 'nada')
    FROM public.finance_entries f
   WHERE f.appointment_id = _ag
      OR f.comanda_id IN (SELECT c.id FROM public.comandas c WHERE c.appointment_id = _ag)
$f$;
CREATE FUNCTION pg_temp.hoje() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date)::text
$f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid();
  v_socia uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_loja uuid; v_outra uuid; v_cli uuid; v_prof uuid; v_serv uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'prova-atend-' || v_dona || '@teste.invalid', now()), (v_ana, 'prova-atend-' || v_ana || '@teste.invalid', now()),
    (v_socia, 'prova-atend-' || v_socia || '@teste.invalid', now()), (v_gerente, 'prova-atend-' || v_gerente || '@teste.invalid', now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Atendimento', 'prova-atend-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Atendimento 2', 'prova-atend2-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_outra, v_dona, 'owner'), (v_loja, v_ana, 'professional'),
         (v_loja, v_socia, 'owner'), (v_loja, v_gerente, 'manager')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000078') RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name, commission_pct) VALUES (v_loja, 'Ana Prova', 40) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 60, 30) RETURNING id INTO v_serv;
  INSERT INTO ids VALUES ('dona', v_dona), ('ana', v_ana), ('loja', v_loja), ('outra', v_outra),
    ('cliente', v_cli), ('prof', v_prof), ('serv', v_serv), ('socia', v_socia), ('gerente', v_gerente);
END $$;

-- agendamento de prova: começa em _ini; o preço combinado (50) difere do catálogo (60) de propósito.
-- Os gatilhos de horário não são o assunto: a linha entra como réplica (dura 1 minuto porque a
-- restrição de sobreposição continua valendo)
CREATE FUNCTION pg_temp.agenda(_nome text, _ini timestamptz, _preco numeric DEFAULT 50, _situacao text DEFAULT 'confirmed')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v, pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('serv'),
          _ini, _ini + interval '1 minute', _preco, _situacao::public.appointment_status);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v);
  RETURN v;
END $f$;
-- conclui como o servidor (service_role): é o único que pode (setAppointmentStatusServer)
CREATE FUNCTION pg_temp.conclui(_nome text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  PERFORM public.complete_appointment_with_consumption(pg_temp.id(_nome), pg_temp.id('dona'));
  RESET ROLE;
END $f$;
-- abre (pela API, como a dona) a comanda do atendimento e guarda o id como 'c:<nome>'
CREATE FUNCTION pg_temp.abre(_nome text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id(_nome));
  RESET ROLE;
  IF r.ok THEN INSERT INTO ids VALUES ('c:' || _nome, r.comanda_id) ON CONFLICT DO NOTHING; END IF;
  RETURN coalesce(r.situacao, r.reason) || ':' || coalesce((r.comanda_id = pg_temp.id('c:' || _nome))::text, '-');
END $f$;
CREATE FUNCTION pg_temp.fecha(_nome text, _forma text, _desconto integer DEFAULT 0) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja'), pg_temp.id('c:' || _nome), _forma, _desconto);
  RESET ROLE;
  RETURN r.ok || ':' || r.total_cents;
END $f$;
CREATE FUNCTION pg_temp.igual(_veio text, _esperado text, _msg text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere(_veio IS NOT DISTINCT FROM _esperado, _msg || ': esperado ' || _esperado || ', veio ' || coalesce(_veio, 'nulo'))
$f$;

-- 1) concluir e depois cobrar, com desconto e pagamento noutro dia
DO $$
DECLARE v_antes uuid; h record;
BEGIN
  PERFORM pg_temp.agenda('a1', '2026-10-10 15:00-03');
  PERFORM pg_temp.conclui('a1');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a1')), '5000:-:2026-10-10:false:true', 'conclusão sem comanda');
  SELECT id INTO v_antes FROM public.finance_entries WHERE appointment_id = pg_temp.id('a1');

  PERFORM pg_temp.igual(pg_temp.abre('a1'), 'nova:true', 'abrir a comanda do atendimento concluído');
  PERFORM pg_temp.igual((SELECT c.client_id::text || c.professional_id || ':' || i.kind || ':' || i.service_id || ':' || i.name || ':' || i.total_cents
      FROM public.comandas c JOIN public.comanda_items i ON i.comanda_id = c.id WHERE c.id = pg_temp.id('c:a1')),
    pg_temp.id('cliente')::text || pg_temp.id('prof') || ':service:' || pg_temp.id('serv') || ':Corte Prova:5000',
    'a comanda nasce com cliente, profissional e o serviço pelo preço combinado');
  PERFORM pg_temp.igual(pg_temp.abre('a1'), 'ja_aberta:true', 'abrir de novo devolve a mesma');
  PERFORM pg_temp.igual(pg_temp.fecha('a1', 'pix', 500), 'true:4500', 'fechar');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a1')), '4500:pix:' || pg_temp.hoje() || ':true:true',
    'concluir e cobrar deixa uma receita, a da comanda, no dia do pagamento');
  PERFORM pg_temp.confere((SELECT id = v_antes FROM public.finance_entries WHERE appointment_id = pg_temp.id('a1')),
    'a comanda assume a MESMA linha da conclusão');
  PERFORM pg_temp.igual(pg_temp.abre('a1'), 'ja_fechada:true', 'abrir depois de fechada devolve a fechada');

  SELECT * INTO h FROM public.brizu_historico_do_livro WHERE appointment_id = pg_temp.id('a1');
  PERFORM pg_temp.igual(h.motivo || ':' || h.lancamento_id || ':' || h.comanda_id || ':' || h.valor_antes_cents || ':' || h.dia_antes
      || ':' || h.descricao_antes || ':' || h.valor_depois_cents || ':' || h.dia_depois || ':' || h.desconto_cents || ':' || h.feito_por,
    'comanda_assumiu:' || v_antes || ':' || pg_temp.id('c:a1') || ':5000:2026-10-10:Atendimento concluído:4500:' || pg_temp.hoje()
      || ':500:' || pg_temp.id('dona'), 'o histórico guarda o antes, o depois e quem fez');
END $$;

-- 2) cobrar e depois concluir: uma receita; fidelidade e comissão da conclusão continuam
DO $$
BEGIN
  PERFORM pg_temp.agenda('a2', '2026-10-11 15:00-03');
  PERFORM pg_temp.abre('a2');
  PERFORM pg_temp.igual(pg_temp.fecha('a2', 'cash'), 'true:5000', 'fechar antes de concluir');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a2')), '5000:cash:' || pg_temp.hoje() || ':true:true', 'a comanda lança com o atendimento');
  PERFORM pg_temp.conclui('a2');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a2')), '5000:cash:' || pg_temp.hoje() || ':true:true', 'concluir depois não lança de novo');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.brizu_historico_do_livro WHERE appointment_id = pg_temp.id('a2')) = 0,
    'nada mudou no livro: sem histórico');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.commissions WHERE appointment_id = pg_temp.id('a2') AND amount = 20) = 1
    AND (SELECT count(*) FROM public.loyalty_transactions WHERE appointment_id = pg_temp.id('a2')) = 1,
    'comissão e fidelidade continuam saindo na conclusão');
END $$;

-- 3) desconto de 100%, nas duas ordens
DO $$
DECLARE h record;
BEGIN
  PERFORM pg_temp.agenda('a3', '2026-10-12 15:00-03');
  PERFORM pg_temp.conclui('a3');
  PERFORM pg_temp.abre('a3');
  PERFORM pg_temp.igual(pg_temp.fecha('a3', 'other', 5000), 'true:0', 'fechar com 100% depois de concluir');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a3')), 'nada', 'a receita da conclusão sai');
  SELECT * INTO h FROM public.brizu_historico_do_livro WHERE appointment_id = pg_temp.id('a3');
  PERFORM pg_temp.igual(h.motivo || ':' || h.valor_antes_cents || ':' || h.dia_antes || ':' || h.valor_depois_cents || ':'
      || (h.dia_depois IS NULL) || ':' || h.desconto_cents || ':' || h.feito_por,
    'desconto_total:5000:2026-10-12:0:true:5000:' || pg_temp.id('dona'), 'o histórico guarda o valor retirado e quem deu o desconto');

  PERFORM pg_temp.agenda('a4', '2026-10-13 15:00-03');
  PERFORM pg_temp.abre('a4');
  PERFORM pg_temp.fecha('a4', 'other', 5000);
  PERFORM pg_temp.conclui('a4');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a4')), 'nada', 'concluir depois do 100% não lança');
END $$;

-- 4) comanda ligada só com produto: outra venda, as duas receitas ficam; comanda cancelada não mexe
DO $$
BEGIN
  PERFORM pg_temp.agenda('a5', '2026-10-14 15:00-03');
  PERFORM pg_temp.conclui('a5');
  PERFORM pg_temp.abre('a5');
  DELETE FROM public.comanda_items WHERE comanda_id = pg_temp.id('c:a5');
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('c:a5'), pg_temp.id('loja'), 'product', 'Pomada prova', 3000, 1, 3000);
  PERFORM pg_temp.fecha('a5', 'pix');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a5')),
    '3000:pix:' || pg_temp.hoje() || ':true:false,5000:-:2026-10-14:false:true', 'produto e atendimento são duas vendas');

  PERFORM pg_temp.agenda('a6', '2026-10-15 15:00-03');
  PERFORM pg_temp.abre('a6');
  UPDATE public.comandas SET status = 'canceled', closed_at = now() WHERE id = pg_temp.id('c:a6');
  PERFORM pg_temp.conclui('a6');
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('a6')), '5000:-:2026-10-15:false:true', 'com a comanda cancelada, a conclusão lança');
  DELETE FROM ids WHERE nome = 'c:a6';
  PERFORM pg_temp.igual(pg_temp.abre('a6'), 'nova:true', 'cancelada não segura: abre outra');
END $$;

-- 5) quem não abre
DO $$
DECLARE v_recusou boolean := false; r record;
BEGIN
  PERFORM pg_temp.agenda('a7', '2026-10-16 15:00-03', 50, 'canceled');
  PERFORM pg_temp.agenda('a8', '2026-10-16 16:00-03', 50, 'no_show');
  PERFORM pg_temp.agenda('a9', '2026-10-16 17:00-03', 0);
  PERFORM pg_temp.igual(pg_temp.abre('a7'), 'atendimento_sem_cobranca:-', 'cancelado não abre');
  PERFORM pg_temp.igual(pg_temp.abre('a8'), 'atendimento_sem_cobranca:-', 'falta não abre');
  PERFORM pg_temp.igual(pg_temp.abre('a9'), 'nova:true', 'preço zero abre');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.comanda_items WHERE comanda_id = pg_temp.id('c:a9')),
    'preço zero (pacote) abre sem item de serviço');

  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('outra'), pg_temp.id('a9'));
  RESET ROLE;
  PERFORM pg_temp.igual(r.reason, 'atendimento_nao_encontrado', 'atendimento de outra loja');

  PERFORM pg_temp.como(pg_temp.id('ana'));
  BEGIN
    PERFORM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id('a9'));
  EXCEPTION WHEN insufficient_privilege THEN v_recusou := true;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(v_recusou, 'o profissional não abre comanda');
END $$;

-- 6) guardas: a API não grava o vínculo; uma receita e uma comanda viva por atendimento; o vínculo
--    não troca nem atravessa loja; o histórico não muda, e só a dona lê
DO $$
DECLARE v_recusou boolean := false; v_n bigint; v_ana bigint; v_socia bigint; v_gerente bigint; v_sql text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, created_by, appointment_id)
    VALUES (pg_temp.id('loja'), 'income', 100, 'vínculo pela API', pg_temp.id('dona'), pg_temp.id('a9'));
  EXCEPTION WHEN insufficient_privilege THEN v_recusou := true;
  END;
  SELECT count(*) INTO v_n FROM public.brizu_historico_do_livro;
  PERFORM pg_temp.como(pg_temp.id('ana'));
  SELECT count(*) INTO v_ana FROM public.brizu_historico_do_livro;
  PERFORM pg_temp.como(pg_temp.id('socia'));
  SELECT count(*) INTO v_socia FROM public.brizu_historico_do_livro;
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  SELECT count(*) INTO v_gerente FROM public.brizu_historico_do_livro;
  RESET ROLE;
  PERFORM pg_temp.confere(v_recusou, 'a API gravou appointment_id em finance_entries');
  PERFORM pg_temp.confere(v_n = 2 AND v_socia = 2 AND v_ana = 0 AND v_gerente = 0,
    format('histórico: a dona e a sócia leem os 2, profissional e gerente nenhum; vieram %s, %s, %s e %s', v_n, v_socia, v_ana, v_gerente));

  FOREACH v_sql IN ARRAY ARRAY[
    format('INSERT INTO public.finance_entries (shop_id, kind, amount_cents, appointment_id) VALUES (%L, ''income'', 1, %L)', pg_temp.id('loja'), pg_temp.id('a1')),
    format('INSERT INTO public.comandas (shop_id, appointment_id) VALUES (%L, %L)', pg_temp.id('loja'), pg_temp.id('a1')),
    format('INSERT INTO public.comandas (shop_id, appointment_id) VALUES (%L, %L)', pg_temp.id('outra'), pg_temp.id('a7')),
    format('UPDATE public.comandas SET appointment_id = %L WHERE id = %L', pg_temp.id('a7'), pg_temp.id('c:a9')),
    format('UPDATE public.comandas SET appointment_id = NULL WHERE id = %L', pg_temp.id('c:a9')),
    'UPDATE public.brizu_historico_do_livro SET valor_antes_cents = 1',
    'DELETE FROM public.brizu_historico_do_livro'
  ] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: aceitou %', v_sql;
    EXCEPTION WHEN unique_violation OR foreign_key_violation OR object_not_in_prerequisite_state THEN NULL;
    END;
  END LOOP;
END $$;

-- 7) o dia é o da loja: 20:59, 21:00 e 23:30 do último dia do mês (o banco roda em UTC, onde os dois
--    últimos já são dia 1º)
SET LOCAL TimeZone = 'UTC';
DO $$
DECLARE v_hora text;
BEGIN
  FOREACH v_hora IN ARRAY ARRAY['20:59', '21:00', '23:30'] LOOP
    PERFORM pg_temp.agenda('h' || v_hora, ('2026-10-31 ' || v_hora || ':00-03')::timestamptz);
    PERFORM pg_temp.conclui('h' || v_hora);
    PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('h' || v_hora)), '5000:-:2026-10-31:false:true', 'conclusão das ' || v_hora);
    PERFORM pg_temp.igual(private.brizu_dia_da_loja(pg_temp.id('loja'), ('2026-10-31 ' || v_hora || ':00-03')::timestamptz)::text,
      '2026-10-31', 'dia da loja às ' || v_hora);
  END LOOP;
  PERFORM pg_temp.igual(private.brizu_dia_da_loja(pg_temp.id('loja'), '2026-11-01 00:00:00-03')::text, '2026-11-01', 'meia-noite da loja vira o dia');
END $$;
-- o relógio do banco não se muda no teste: com o fuso da SESSÃO num lugar em que "hoje" difere do
-- da loja, CURRENT_DATE sai errado e o dia da loja não. Um dos dois extremos sempre difere
DO $$
DECLARE v_fuso text; v_sess uuid; r record; v_diferentes integer := 0;
BEGIN
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 0) RETURNING id INTO v_sess;
  FOREACH v_fuso IN ARRAY ARRAY['Pacific/Kiritimati', 'Etc/GMT+12'] LOOP
    PERFORM set_config('TimeZone', v_fuso, true);
    IF CURRENT_DATE::text <> pg_temp.hoje() THEN v_diferentes := v_diferentes + 1; END IF;
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description)
    VALUES (pg_temp.id('loja'), 'expense', 100, 'sem data ' || v_fuso);
    PERFORM pg_temp.igual((SELECT entry_date::text FROM public.finance_entries WHERE description = 'sem data ' || v_fuso),
      pg_temp.hoje(), 'lançamento sem data com a sessão em ' || v_fuso);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
    SELECT * INTO r FROM public.dz23_record_cash_entry(pg_temp.id('loja'), v_sess, 'income', 100, 'caixa ' || v_fuso, 'cash');
    PERFORM pg_temp.igual(r.entry_date::text, pg_temp.hoje(), 'dz23_record_cash_entry com a sessão em ' || v_fuso);
    PERFORM pg_temp.agenda('f' || v_fuso, '2026-10-17 15:00-03'::timestamptz + length(v_fuso) * interval '1 hour');
    PERFORM pg_temp.abre('f' || v_fuso);
    PERFORM pg_temp.fecha('f' || v_fuso, 'pix');
    PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('f' || v_fuso)), '5000:pix:' || pg_temp.hoje() || ':true:true',
      'fechamento com a sessão em ' || v_fuso);
  END LOOP;
  PERFORM pg_temp.confere(v_diferentes >= 1, 'a prova precisa de um fuso em que CURRENT_DATE difere do dia da loja');
END $$;

-- 8) atendimento concluído não se apaga (a FK RESTRICT de appointment_consumption_runs): se saísse, a
--    receita dele e a comanda aberta perderiam o vínculo, e o fechamento lançaria de novo. O que não foi
--    concluído ainda não tem receita: apagar só solta a comanda. Apagar a loja leva tudo, histórico inclusive
DO $$
DECLARE v_nome text; v_chave text;
BEGIN
  PERFORM pg_temp.agenda('b1', '2026-10-18 15:00-03');
  PERFORM pg_temp.conclui('b1');
  PERFORM pg_temp.abre('b1');
  BEGIN
    DELETE FROM public.appointments WHERE id = pg_temp.id('b1');
    RAISE EXCEPTION 'FALHOU: apagou um atendimento concluído com receita e comanda aberta';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  PERFORM pg_temp.fecha('b1', 'pix');
  -- sem receita a recusa é a mesma: preço zero, e desconto de 100% (a comanda fechou antes)
  PERFORM pg_temp.agenda('b2', '2026-10-18 16:00-03', 0);
  PERFORM pg_temp.agenda('b3', '2026-10-18 17:00-03');
  PERFORM pg_temp.abre('b3');
  PERFORM pg_temp.fecha('b3', 'other', 5000);
  FOREACH v_nome IN ARRAY ARRAY['b2', 'b3'] LOOP
    PERFORM pg_temp.conclui(v_nome);
    PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id(v_nome)), 'nada', v_nome || ' concluído sem receita');
    BEGIN
      DELETE FROM public.appointments WHERE id = pg_temp.id(v_nome);
      RAISE EXCEPTION 'FALHOU: apagou o atendimento % concluído sem receita', v_nome;
    EXCEPTION WHEN foreign_key_violation THEN
      GET STACKED DIAGNOSTICS v_chave = CONSTRAINT_NAME;
      PERFORM pg_temp.igual(v_chave, 'appointment_consumption_runs_appointment_id_fkey', 'a chave que recusa');
    END;
  END LOOP;
  PERFORM pg_temp.igual(pg_temp.livro(pg_temp.id('b1')), '5000:pix:' || pg_temp.hoje() || ':true:true',
    'depois da exclusão recusada, fechar deixa uma receita');
  DELETE FROM public.appointments WHERE id = pg_temp.id('a9');
  PERFORM pg_temp.confere((SELECT appointment_id IS NULL FROM public.comandas WHERE id = pg_temp.id('c:a9')),
    'apagar o atendimento solta a comanda');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM public.brizu_historico_do_livro WHERE shop_id = pg_temp.id('loja'))
    AND NOT EXISTS (SELECT 1 FROM public.finance_entries WHERE shop_id = pg_temp.id('loja'))
    AND NOT EXISTS (SELECT 1 FROM public.comandas WHERE shop_id = pg_temp.id('loja')),
    'apagar a loja leva comandas, lançamentos e histórico');
END $$;

ROLLBACK;
