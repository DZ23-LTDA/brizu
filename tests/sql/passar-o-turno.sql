-- Passar o turno do caixa (migração 20261124003539), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs). Prova:
--   o esperado só sai depois da contagem, e recontar deixa rastro; passar fecha um caixa e abre o outro com o valor contado;
--   quem recebe confere sem ver o valor anterior, e a diferença na passagem não vira diferença de ninguém; a recepção só lê
--   os próprios turnos; quem perdeu o acesso ou não apareceu não prende o caixa; o turno que atravessa a meia-noite.
-- A venda durante a troca é prova de caixa-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
-- roda o comando como a pessoa: o resultado, 'nulo' ou o código do erro
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  EXECUTE _sql INTO v;
  RESET SESSION AUTHORIZATION;
  RETURN coalesce(v, 'nulo');
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLSTATE;
END $f$;
-- ok ou a recusa, com o esperado quando ele veio
CREATE FUNCTION pg_temp.caixa(_quem text, _chamada text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r ->> ''code'', ''ok'') || coalesce('':'' || (r ->> ''esperado_cents''), '''') FROM public.%s AS r', _chamada))
$f$;
CREATE FUNCTION pg_temp.contar(_quem text, _cents integer) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.caixa(_quem, format('brizu_contar_caixa(%L, %s)', pg_temp.id('caixa'), _cents)) $f$;
CREATE FUNCTION pg_temp.passar(_quem text, _cents integer, _para text, _explicacao text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.caixa(_quem, format('brizu_passar_o_caixa(%L, %s, %L, %L)', pg_temp.id('caixa'), _cents, pg_temp.id(_para), _explicacao)) $f$;
CREATE FUNCTION pg_temp.conferir(_quem text, _cents integer) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.caixa(_quem, format('brizu_conferir_o_caixa(%L, %s)', pg_temp.id('caixa'), _cents)) $f$;
-- 'caixa' passa a ser o aberto agora
CREATE FUNCTION pg_temp.agora() RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := (SELECT s.id FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open');
BEGIN
  DELETE FROM ids WHERE nome = 'caixa';
  INSERT INTO ids VALUES ('caixa', v);
  RETURN v;
END $f$;
-- um campo do turno na lista que a pessoa recebe
CREATE FUNCTION pg_temp.turno(_quem text, _sessao uuid, _campo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT t ->> %L FROM jsonb_array_elements(public.brizu_turnos_do_caixa(%L) -> ''turnos'') AS t WHERE t ->> ''id'' = %L',
    _campo, pg_temp.id('loja'), _sessao)) $f$;
CREATE FUNCTION pg_temp.le(_quem text, _sessao uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT (SELECT count(*) FROM public.cash_register_sessions WHERE id = %L) || '':'' || (SELECT count(*) FROM public.cash_movements WHERE session_id = %L)', _sessao, _sessao)) $f$;

DO $$
DECLARE v_loja uuid; v uuid; n text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'gerente', 'ana', 'bia', 'prof', 'cliente', 'estranha', 'dona_b', 'recep_b'] LOOP
    v := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-turno-' || v || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (v, initcap(n) || ' Prova') ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Turno', 'prova-turno-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('ana'), 'reception'),
         (v_loja, pg_temp.id('bia'), 'reception'), (v_loja, pg_temp.id('prof'), 'professional');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Turno B', 'prova-turno-b-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v;
  INSERT INTO ids VALUES ('loja_b', v);
END $$;

-- 1) contar: antes disso ninguém recebe o esperado, e todos os papéis
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.igual('a prévia sem contagem não existe mais', coalesce(to_regprocedure('public.brizu_previa_do_caixa(uuid)')::text, 'não existe'), 'não existe');
  PERFORM pg_temp.igual('ana abre', pg_temp.tenta('ana', format('SELECT public.brizu_abrir_caixa(%L, 10000) ->> ''ok''', pg_temp.id('loja'))), 'true');
  PERFORM pg_temp.agora();
  PERFORM pg_temp.igual('sangria', pg_temp.caixa('ana', format('brizu_movimentar_caixa(%L, ''sangria'', 1000)', pg_temp.id('caixa'))), 'ok');
  PERFORM pg_temp.igual('a gorjeta também espera a contagem', pg_temp.tenta('ana', format('SELECT public.brizu_gorjetas_do_caixa(%L)::text', pg_temp.id('caixa'))), '42501');
  FOREACH q IN ARRAY ARRAY['prof', 'cliente', 'estranha', 'dona_b'] LOOP
    PERFORM pg_temp.igual(q || ' não conta', pg_temp.contar(q, 1), '42501');
    PERFORM pg_temp.igual(q || ' não passa', pg_temp.passar(q, 1, 'bia'), '42501');
    PERFORM pg_temp.igual(q || ' não confere', pg_temp.conferir(q, 1), '42501');
    PERFORM pg_temp.igual(q || ' não lista', pg_temp.tenta(q, format('SELECT public.brizu_turnos_do_caixa(%L)::text', pg_temp.id('loja'))), '42501');
    PERFORM pg_temp.igual(q || ' não lê a tabela', pg_temp.le(q, pg_temp.id('caixa')), '0:0');
  END LOOP;
  PERFORM pg_temp.igual('as contagens não saem pela API', pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_contagens_do_caixa'), '42501');
  PERFORM pg_temp.igual('sem valor', pg_temp.caixa('ana', format('brizu_contar_caixa(%L, NULL)', pg_temp.id('caixa'))), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('valor negativo', pg_temp.contar('ana', -1), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('conta', pg_temp.contar('ana', 8000), 'ok:9000');
  PERFORM pg_temp.igual('pede de novo com o mesmo valor', pg_temp.contar('ana', 8000), 'ok:9000');
  PERFORM pg_temp.igual('conta de novo', pg_temp.contar('ana', 9000), 'ok:9000');
  PERFORM pg_temp.igual('duas contagens guardadas', (SELECT string_agg(contado_cents || '/' || esperado_cents, ',' ORDER BY id) FROM private.brizu_contagens_do_caixa WHERE sessao_id = pg_temp.id('caixa')), '8000/9000,9000/9000');
  PERFORM pg_temp.igual('a gestão vê que houve duas', pg_temp.turno('gerente', pg_temp.id('caixa'), 'contagens') || ':' || pg_temp.turno('gerente', pg_temp.id('caixa'), 'primeira_contagem_cents'), '2:8000');
  PERFORM pg_temp.igual('a recepção não vê contagens', pg_temp.turno('bia', pg_temp.id('caixa'), 'contagens'), 'nulo');
  PERFORM pg_temp.igual('depois de contar, a gorjeta sai', pg_temp.tenta('ana', format('SELECT public.brizu_gorjetas_do_caixa(%L) ->> ''entrou_cents''', pg_temp.id('caixa'))), '0');
END $$;

-- 2) passar: quem pode, para quem, e a explicação
DO $$
DECLARE v_antigo uuid := pg_temp.id('caixa'); v_novo uuid;
BEGIN
  PERFORM pg_temp.igual('a colega não passa o turno da outra', pg_temp.passar('bia', 9000, 'bia'), '42501');
  PERFORM pg_temp.igual('para si mesma', pg_temp.passar('ana', 9000, 'ana'), 'PESSOA_INVALIDA');
  PERFORM pg_temp.igual('para o profissional', pg_temp.passar('ana', 9000, 'prof'), 'PESSOA_INVALIDA');
  PERFORM pg_temp.igual('para outro estabelecimento', pg_temp.passar('ana', 9000, 'dona_b'), 'PESSOA_INVALIDA');
  PERFORM pg_temp.igual('explicação enorme', pg_temp.passar('ana', 9000, 'bia', repeat('x', 501)), 'TEXTO_LONGO');
  PERFORM pg_temp.igual('diferença sem explicação', pg_temp.passar('ana', 8500, 'bia', '   '), 'EXPLIQUE:9000');
  PERFORM pg_temp.igual('o valor que recebeu o esperado ficou guardado', (SELECT contado_cents::text FROM private.brizu_contagens_do_caixa WHERE sessao_id = v_antigo ORDER BY id DESC LIMIT 1), '8500');
  PERFORM pg_temp.igual('nada mudou', (SELECT status FROM public.cash_register_sessions WHERE id = v_antigo), 'open');
  PERFORM pg_temp.igual('passa com explicação', pg_temp.passar('ana', 8500, 'bia', ' troco errado '), 'ok:9000');
  PERFORM pg_temp.igual('toque duplo', pg_temp.passar('ana', 8500, 'bia', 'troco errado'), 'CAIXA_FECHADO');
  v_novo := pg_temp.agora();
  PERFORM pg_temp.igual('o antigo', (SELECT status || ':' || (closed_by = pg_temp.id('ana')) || ':' || closing_amount_cents || ':' || expected_amount_cents || ':' || difference_cents FROM public.cash_register_sessions WHERE id = v_antigo), 'closed:true:8500:9000:-500');
  PERFORM pg_temp.igual('o novo', (SELECT (opened_by = pg_temp.id('bia')) || ':' || opening_amount_cents || ':' || aguarda_conferencia || ':' || (sessao_anterior = v_antigo) FROM public.cash_register_sessions WHERE id = v_novo), 'true:8500:true:true');
  PERFORM pg_temp.igual('a explicação é da própria', pg_temp.turno('ana', v_antigo, 'explicacao'), 'troco errado');
END $$;

-- 3) quem lê o quê. A diferença da Ana não chega à Bia por nenhum caminho
DO $$
DECLARE v_antigo uuid := (SELECT sessao_anterior FROM public.cash_register_sessions WHERE id = pg_temp.id('caixa')); v_novo uuid := pg_temp.id('caixa');
BEGIN
  PERFORM pg_temp.igual('bia não lê o turno da ana', pg_temp.le('bia', v_antigo), '0:0');
  PERFORM pg_temp.igual('nem na lista', pg_temp.turno('bia', v_antigo, 'id'), 'nulo');
  PERFORM pg_temp.igual('nem fechando de novo', pg_temp.tenta('bia', format('SELECT ok || '':'' || coalesce(expected_cents::text, ''nulo'') || '':'' || coalesce(difference_cents::text, ''nulo'') || '':'' || reason FROM public.dz23_close_cash_session(%L, 0, NULL)', v_antigo)), 'false:nulo:nulo:session_already_closed');
  PERFORM pg_temp.igual('ana lê o dela', pg_temp.le('ana', v_antigo), '1:1');
  PERFORM pg_temp.igual('a gestão lê os dois', pg_temp.le('dona', v_antigo) || ',' || pg_temp.le('socia', v_novo) || ',' || pg_temp.le('gerente', v_novo), '1:1,1:0,1:0');
  PERFORM pg_temp.igual('quem vai conferir não lê o valor de quem passou', pg_temp.le('bia', v_novo), '0:0');
  PERFORM pg_temp.igual('mas sabe que tem de conferir, e de quem veio', pg_temp.turno('bia', v_novo, 'aguarda') || ':' || pg_temp.turno('bia', v_novo, 'meu') || ':' || pg_temp.turno('bia', v_novo, 'passado_por'), 'true:true:Ana Prova');
  PERFORM pg_temp.igual('contar não serve de atalho', pg_temp.contar('bia', 0), 'CONFIRA_PRIMEIRO');
  PERFORM pg_temp.igual('nem passar adiante', pg_temp.passar('bia', 0, 'ana'), 'CONFIRA_PRIMEIRO');
  PERFORM pg_temp.igual('ana não confere pela bia', pg_temp.conferir('ana', 8500), '42501');
END $$;

-- 4) as vendas seguem, e a conferência compara com o esperado de agora. O que faltou na passagem não é da Bia nem da Ana
DO $$
DECLARE v uuid := pg_temp.id('caixa');
BEGIN
  PERFORM pg_temp.igual('entra dinheiro antes da conferência', pg_temp.caixa('gerente', format('brizu_movimentar_caixa(%L, ''suprimento'', 2000)', v)), 'ok');
  PERFORM pg_temp.igual('bia conta 200 a menos', pg_temp.conferir('bia', 10300), 'ok:10500');
  PERFORM pg_temp.igual('uma vez só', pg_temp.conferir('bia', 10500), 'JA_CONFERIDO');
  PERFORM pg_temp.igual('a gestão vê os dois valores', pg_temp.turno('dona', v, 'passagem'), '{"contado_cents": 10300, "esperado_cents": 10500}');
  PERFORM pg_temp.igual('a bia não vê a linha da gestão', pg_temp.turno('bia', v, 'passagem'), 'nulo');
  PERFORM pg_temp.igual('a abertura não foi reescrita', (SELECT opening_amount_cents::text FROM public.cash_register_sessions WHERE id = v), '8500');
  PERFORM pg_temp.igual('agora ela lê o caixa', pg_temp.le('bia', v), '1:1');
  PERFORM pg_temp.igual('o esperado parte do que ela contou', pg_temp.contar('bia', 10300), 'ok:10300');
  PERFORM pg_temp.igual('passa sem diferença e sem explicar', pg_temp.passar('bia', 10300, 'ana'), 'ok:10300');
  PERFORM pg_temp.igual('a diferença da bia', (SELECT difference_cents::text FROM public.cash_register_sessions WHERE id = v), '0');
  PERFORM pg_temp.agora();
END $$;

-- 5) (a) quem recebeu perdeu o acesso antes de conferir: a gestão confere
DO $$
BEGIN
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('ana');
  PERFORM pg_temp.igual('ana sem acesso', pg_temp.conferir('ana', 10300), '42501');
  PERFORM pg_temp.igual('nem lê o próprio turno', pg_temp.le('ana', pg_temp.id('caixa')), '0:0');
  PERFORM pg_temp.igual('bia não confere por ela', pg_temp.conferir('bia', 10300), '42501');
  PERFORM pg_temp.igual('a gerente confere', pg_temp.conferir('gerente', 10300), 'ok:10300');
  PERFORM pg_temp.igual('e fica escrito quem foi', pg_temp.turno('dona', pg_temp.id('caixa'), 'conferido_por') || ':' || pg_temp.turno('dona', pg_temp.id('caixa'), 'aguarda'), 'Gerente Prova:false');
  -- (b) a gestão assume o caixa de quem não está, e o próprio não espera conferência
  PERFORM pg_temp.igual('a gerente assume', pg_temp.passar('gerente', 10300, 'gerente'), 'ok:10300');
  PERFORM pg_temp.agora();
  PERFORM pg_temp.igual('sem conferência pendente', (SELECT (opened_by = pg_temp.id('gerente')) || ':' || aguarda_conferencia FROM public.cash_register_sessions WHERE id = pg_temp.id('caixa')), 'true:false');
END $$;

-- 6) (b) quem recebeu não apareceu: a gestão assume, e o turno sem conferência fica à vista
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.igual('passa para a bia', pg_temp.passar('gerente', 10300, 'bia'), 'ok:10300');
  v := pg_temp.agora();
  PERFORM pg_temp.igual('a dona assume e explica o que faltou', pg_temp.passar('dona', 10000, 'dona', 'a Bia não veio'), 'ok:10300');
  PERFORM pg_temp.agora();
  PERFORM pg_temp.igual('o turno que ninguém conferiu', pg_temp.turno('dona', v, 'aguarda') || ':' || pg_temp.turno('dona', v, 'de_quem') || ':' || pg_temp.turno('dona', v, 'contado_por') || ':' || pg_temp.turno('dona', v, 'explicacao'), 'true:Bia Prova:Dona Prova:a Bia não veio');
END $$;

-- 7) (c) a virada do dia: o turno é do dia em que abriu, continua aberto e à vista, e o dia só soma o que fechou
DO $$
DECLARE v uuid := pg_temp.id('caixa'); v_ontem date := private.brizu_dia_da_loja(pg_temp.id('loja'), now()) - 1; v_dia jsonb;
BEGIN
  UPDATE public.cash_register_sessions SET opened_at = opened_at - interval '1 day' WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.igual('aberto desde ontem', pg_temp.turno('dona', v, 'dia') || ':' || pg_temp.turno('dona', v, 'de_outro_dia'), v_ontem || ':true');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT public.brizu_turnos_do_caixa(pg_temp.id('loja')) -> 'dias' INTO v_dia;
  RESET SESSION AUTHORIZATION;
  -- seis turnos: ana -500, bia 0, ana 0, gerente 0, bia -300 e o da dona, aberto. Na passagem, -200
  PERFORM pg_temp.igual('a soma de ontem', v_dia::text, format('[{"dia": "%s", "abertos": 1, "fechados": 5, "passagem_cents": -200, "diferenca_cents": -800}]', v_ontem));
  -- o dinheiro fecha: abertura + movimentos + o que faltou = o que está na gaveta
  PERFORM pg_temp.igual('10000 - 1000 + 2000 - 800 - 200', private.brizu_esperado_do_caixa(v)::text, '10000');
  PERFORM pg_temp.igual('a recepção não recebe a soma', pg_temp.tenta('bia', format('SELECT public.brizu_turnos_do_caixa(%L) ->> ''dias''', pg_temp.id('loja'))), '[]');
  PERFORM pg_temp.igual('fecha hoje', pg_temp.tenta('dona', format('SELECT ok || '':'' || difference_cents FROM public.dz23_close_cash_session(%L, 10000, NULL)', v)), 'true:0');
  PERFORM pg_temp.igual('continua sendo o turno de ontem', pg_temp.turno('dona', v, 'dia') || ':' || pg_temp.turno('dona', v, 'de_outro_dia'), v_ontem || ':false');
  PERFORM pg_temp.igual('fechar também guarda a contagem', (SELECT tipo || ':' || contado_cents FROM private.brizu_contagens_do_caixa WHERE sessao_id = v ORDER BY id DESC LIMIT 1), 'fechamento:10000');
END $$;

-- quem é da gestão e recebe também conta sem saber: nem o caixa recebido, nem o anterior, nem a primeira contagem dele
DO $$
DECLARE v_antigo uuid; v_novo uuid;
BEGIN
  PERFORM pg_temp.tenta('dona', format('SELECT public.brizu_abrir_caixa(%L, 5000)::text', pg_temp.id('loja')));
  v_antigo := pg_temp.agora();
  PERFORM pg_temp.caixa('dona', format('brizu_movimentar_caixa(%L, ''sangria'', 100, ''faltavam 3 reais'')', v_antigo));
  PERFORM pg_temp.caixa('dona', format('brizu_movimentar_caixa(%L, ''suprimento'', 100)', v_antigo));
  PERFORM pg_temp.igual('a dona conta', pg_temp.contar('dona', 5000), 'ok:5000');
  PERFORM pg_temp.igual('e passa para a gerente', pg_temp.passar('dona', 5000, 'gerente', 'sobrou um troco antes'), 'ok:5000');
  v_novo := pg_temp.agora();
  PERFORM pg_temp.igual('a gerente não lê os dois', pg_temp.le('gerente', v_novo) || ',' || pg_temp.le('gerente', v_antigo), '0:0,0:0');
  PERFORM pg_temp.igual('nem a primeira contagem', pg_temp.turno('gerente', v_antigo, 'primeira_contagem_cents'), 'nulo');
  PERFORM pg_temp.igual('nem a explicação', pg_temp.turno('gerente', v_antigo, 'explicacao'), 'nulo');
  PERFORM pg_temp.igual('nem o motivo da sangria', pg_temp.turno('gerente', v_antigo, 'motivos'), '{}');
  PERFORM pg_temp.igual('a sócia lê', pg_temp.le('socia', v_novo) || ',' || pg_temp.le('socia', v_antigo), '1:0,1:2');
  PERFORM pg_temp.igual('a gerente sabe que tem de conferir', pg_temp.turno('gerente', v_novo, 'aguarda') || ':' || pg_temp.turno('gerente', v_novo, 'meu'), 'true:true');
  PERFORM pg_temp.igual('confere', pg_temp.conferir('gerente', 5000), 'ok:5000');
  PERFORM pg_temp.igual('e volta a ler', pg_temp.le('gerente', v_novo) || ',' || pg_temp.le('gerente', v_antigo) || ',' || pg_temp.turno('gerente', v_antigo, 'primeira_contagem_cents') || ',' || pg_temp.turno('gerente', v_antigo, 'explicacao'), '1:0,1:2,5000,sobrou um troco antes');
  PERFORM pg_temp.igual('com o motivo', (SELECT value FROM jsonb_each_text(pg_temp.turno('gerente', v_antigo, 'motivos')::jsonb)), 'faltavam 3 reais');
END $$;

-- 8) quem trabalha só: não há a quem passar. E plano suspenso não passa, mas conta e fecha
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.tenta('dona_b', format('SELECT public.brizu_abrir_caixa(%L, 0)::text', pg_temp.id('loja_b')));
  SELECT id INTO v FROM public.cash_register_sessions WHERE shop_id = pg_temp.id('loja_b') AND status = 'open';
  PERFORM pg_temp.igual('ninguém na lista', pg_temp.tenta('dona_b', format('SELECT public.brizu_turnos_do_caixa(%L) #>> ''{turnos,0,pode_receber}''', pg_temp.id('loja_b'))), '[]');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja_b'), pg_temp.id('recep_b'), 'reception');
  PERFORM pg_temp.igual('com mais uma pessoa', pg_temp.tenta('dona_b', format('SELECT public.brizu_turnos_do_caixa(%L) #>> ''{turnos,0,pode_receber,0,nome}''', pg_temp.id('loja_b'))), 'Recep_b Prova');
  PERFORM pg_temp.igual('a recepção não passa o caixa da dona', pg_temp.tenta('recep_b', format('SELECT public.brizu_turnos_do_caixa(%L) #>> ''{turnos,0,pode_receber}''', pg_temp.id('loja_b'))), '[]');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja_b');
  PERFORM pg_temp.igual('suspenso não passa', pg_temp.caixa('dona_b', format('brizu_passar_o_caixa(%L, 0, %L)', v, pg_temp.id('recep_b'))), '42501');
  PERFORM pg_temp.igual('suspenso conta', pg_temp.caixa('dona_b', format('brizu_contar_caixa(%L, 0)', v)), 'ok:0');
  PERFORM pg_temp.igual('e fecha', pg_temp.tenta('dona_b', format('SELECT ok::text FROM public.dz23_close_cash_session(%L, 0, NULL)', v)), 'true');
END $$;

-- a observação do caixa e o motivo da sangria saem só pelos turnos, a quem lê aquele turno (20261124003574). Fechar sem falar na
-- observação não a apaga
DO $$
DECLARE v uuid; q text; v_motivos text;
BEGIN
  PERFORM pg_temp.igual('fecha o que estava aberto', pg_temp.tenta('gerente', format('SELECT ok::text FROM public.dz23_close_cash_session(%L, 5000, NULL)', pg_temp.agora())), 'true');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('ana'), 'reception');
  PERFORM pg_temp.igual('bia abre com observação', pg_temp.tenta('bia', format('SELECT public.brizu_abrir_caixa(%L, 100, ''troco da manhã'') ->> ''ok''', pg_temp.id('loja'))), 'true');
  v := pg_temp.agora();
  PERFORM pg_temp.igual('bia põe dinheiro com motivo', pg_temp.caixa('bia', format('brizu_movimentar_caixa(%L, ''suprimento'', 50, ''moedas da Carla'')', v)), 'ok');
  PERFORM pg_temp.igual('e tira sem motivo', pg_temp.caixa('bia', format('brizu_movimentar_caixa(%L, ''sangria'', 50)', v)), 'ok');
  v_motivos := (SELECT jsonb_build_object(m.id::text, m.reason)::text FROM public.cash_movements AS m WHERE m.session_id = v AND m.reason IS NOT NULL);
  PERFORM pg_temp.igual('o motivo foi gravado', (SELECT value FROM jsonb_each_text(v_motivos::jsonb)), 'moedas da Carla');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'gerente', 'ana', 'bia'] LOOP
    PERFORM pg_temp.igual(q || ' lê a observação do caixa aberto', pg_temp.turno(q, v, 'observacao'), 'troco da manhã');
    PERFORM pg_temp.igual(q || ' lê o motivo, só do movimento que tem um', pg_temp.turno(q, v, 'motivos'), v_motivos);
  END LOOP;
  PERFORM pg_temp.igual('bia fecha sem falar da observação', pg_temp.tenta('bia', format('SELECT ok::text FROM public.dz23_close_cash_session(%L, 100, NULL)', v)), 'true');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'gerente', 'bia'] LOOP
    PERFORM pg_temp.igual(q || ' continua lendo', pg_temp.turno(q, v, 'observacao') || pg_temp.turno(q, v, 'motivos'), 'troco da manhã' || v_motivos);
  END LOOP;
  PERFORM pg_temp.igual('fechado, o turno da colega não é da ana', pg_temp.turno('ana', v, 'id') || ':' || pg_temp.turno('ana', v, 'motivos'), 'nulo:nulo');
  FOREACH q IN ARRAY ARRAY['prof', 'cliente', 'estranha', 'dona_b'] LOOP
    PERFORM pg_temp.igual(q || ' não lê', pg_temp.turno(q, v, 'observacao') || ':' || pg_temp.turno(q, v, 'motivos'), '42501:42501');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['dona', 'bia', 'prof', 'estranha'] LOOP
    PERFORM pg_temp.igual(q || ' não lê pela tabela', pg_temp.tenta(q, format('SELECT notes FROM public.cash_register_sessions WHERE id = %L', v))
      || ':' || pg_temp.tenta(q, format('SELECT reason FROM public.cash_movements WHERE session_id = %L', v)), '42501:42501');
  END LOOP;
  PERFORM pg_temp.igual('bia abre outro', pg_temp.tenta('bia', format('SELECT public.brizu_abrir_caixa(%L, 100, ''troco'') ->> ''ok''', pg_temp.id('loja'))), 'true');
  v := pg_temp.agora();
  PERFORM pg_temp.igual('apagada na tela, sai', pg_temp.tenta('bia', format('SELECT ok::text FROM public.dz23_close_cash_session(%L, 100, '''')', v))
    || ':' || pg_temp.turno('bia', v, 'observacao'), 'true:nulo');
END $$;

-- 9) todo dinheiro procura o caixa aberto pela mesma função. A exceção corrige a forma de uma venda e exige o caixa da hora dela
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private')
     AND p.oid <> 'private.brizu_travar_caixa_aberto(uuid)'::regprocedure
     AND p.prosrc ~ 'cash_register_sessions[^;]*status = ''open''[^;]*FOR UPDATE'
     AND p.prosrc !~ 'cash_register_sessions[^;]*status = ''open'' AND s\.opened_at <= [^;]*FOR UPDATE';
  PERFORM pg_temp.igual('busca própria do caixa aberto', v, NULL);
END $$;

ROLLBACK;
