-- Prova da 20261124003474: questionar, manter e corrigir a própria comissão.
--   P  nove papéis, um a um, em cada rotina, e em conexão nova; quem atende e não é da gestão das comissões só alcança a própria;
--   A  um aberto por comissão; retirar; prazo de 90 dias pela data mais nova; no máximo dois respondidos; motivo e texto;
--   B  pendente corrigida muda na própria linha; paga não muda e cria a diferença; a diferença seguinte conta a anterior;
--      menor que o pago, igual ou cancelada recusam; "pagar todas" com a conta velha recusa;
--   C  atendimento desfeito e refeito: a pergunta se encerra, a correção deixa de valer e o limite recomeça; a diferença
--      por pagar sai e volta, a já paga ganha a marca;
--   D  o profissional e a dona leem o mesmo histórico; o resumo e a aba contam só as que esperam resposta.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- tem de ser a primeira prova: depois do primeiro set_config a configuração existe, vazia
DO $$
DECLARE v_sql text; x constant uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  FOREACH v_sql IN ARRAY ARRAY[format('SELECT public.brizu_questionar_comissao(%L, ''valor'')', x),
    'SELECT public.brizu_retirar_questionamento(-1)', 'SELECT public.brizu_manter_comissao(-1, ''x'')',
    format('SELECT public.brizu_corrigir_comissao(%L, 100, ''x'')', x)] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('conta'), ('estranho'),
  ('ex'), ('loja'), ('outra'), ('ana'), ('bia'), ('longe'), ('c1'), ('c2'), ('c3'), ('c4'), ('c5'), ('da_bia'), ('de_longe');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda _sql com a sessão de _quem; devolve o texto do resultado ou o código da recusa
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  BEGIN
    -- como a API: numa sessão do banco, o plano bloqueado não bloqueia
    SET SESSION AUTHORIZATION authenticator;
    SET LOCAL ROLE authenticated;
    EXECUTE _sql INTO v;
  EXCEPTION
    WHEN insufficient_privilege THEN v := CASE SQLERRM WHEN 'shop_read_only' THEN SQLERRM ELSE '42501' END;
    WHEN invalid_parameter_value THEN v := '22023';
    WHEN raise_exception THEN
      IF SQLERRM <> 'comissoes_mudaram' THEN RAISE; END IF;
      v := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
-- 'ok' ou o código
CREATE FUNCTION pg_temp.curto(_r text) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN _r LIKE '{%' THEN coalesce(_r::jsonb ->> 'code', 'ok') ELSE _r END
$f$;
CREATE FUNCTION pg_temp.questionar(_quem text, _comissao text, _motivo text DEFAULT 'valor', _texto text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.curto(pg_temp.como(_quem, format('SELECT public.brizu_questionar_comissao(%L, %L, %L)::text', pg_temp.id(_comissao), _motivo, _texto)))
$f$;
CREATE FUNCTION pg_temp.aberto(_comissao text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT q.id FROM private.brizu_questionamentos_de_comissao q WHERE q.commission_id = pg_temp.id(_comissao) AND q.situacao = 'aberto'
$f$;
CREATE FUNCTION pg_temp.retirar(_quem text, _q bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_retirar_questionamento(%L)::text', _q))
$f$;
CREATE FUNCTION pg_temp.manter(_quem text, _q bigint, _resposta text DEFAULT 'conferido') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.curto(pg_temp.como(_quem, format('SELECT public.brizu_manter_comissao(%L, %L)::text', _q, _resposta)))
$f$;
CREATE FUNCTION pg_temp.corrigir(_quem text, _comissao uuid, _centavos integer, _resposta text DEFAULT 'conferido') RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.curto(pg_temp.como(_quem, format('SELECT public.brizu_corrigir_comissao(%L, %L, %L)::text', _comissao, _centavos, _resposta)))
$f$;
CREATE FUNCTION pg_temp.valor(_comissao text) RETURNS numeric LANGUAGE sql AS $f$
  SELECT c.amount FROM public.commissions c WHERE c.id = pg_temp.id(_comissao)
$f$;
-- "situação valor marca" das diferenças, da mais antiga para a mais nova
CREATE FUNCTION pg_temp.diferencas(_comissao text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(concat_ws(' ', d.status, trim_scale(d.amount), CASE WHEN d.desfeita_em IS NOT NULL THEN 'desfeita' END), ', '
                             ORDER BY d.amount), 'nenhuma')
    FROM public.commissions d WHERE d.diferenca_de = pg_temp.id(_comissao)
$f$;
CREATE FUNCTION pg_temp.item(_quem text, _comissao text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT i FROM jsonb_array_elements(pg_temp.como(_quem, format('SELECT public.brizu_comissoes_lista(%L, %L, NULL, NULL, NULL, 100)::text',
           pg_temp.id('loja'), CASE WHEN _quem IN ('dona', 'owner') THEN pg_temp.id('ana') END))::jsonb -> 'itens') i
   WHERE i ->> 'id' = pg_temp.id(_comissao)::text
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3474-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, city, ramos)
  SELECT pg_temp.id(l), pg_temp.id(CASE l WHEN 'loja' THEN 'dona' ELSE 'estranho' END), 'Teste 3474', 'teste-3474-' || pg_temp.id(l),
         'America/Sao_Paulo', now() + interval '20 days', true, 'Prova', ARRAY['barbearia'] FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  -- Bia é a ficha da gerente, que também atende
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('professional'), true, 40),
         (pg_temp.id('bia'), pg_temp.id('loja'), 'Bia', pg_temp.id('manager'), true, 40),
         (pg_temp.id('longe'), pg_temp.id('outra'), 'Longe', NULL, true, 40);
  INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, paid_at)
  VALUES (pg_temp.id('c1'), pg_temp.id('loja'), pg_temp.id('ana'), 20, 'pending', NULL),
         (pg_temp.id('c2'), pg_temp.id('loja'), pg_temp.id('ana'), 30, 'paid', now()),
         (pg_temp.id('c3'), pg_temp.id('loja'), pg_temp.id('ana'), 40, 'canceled', NULL),
         (pg_temp.id('c4'), pg_temp.id('loja'), pg_temp.id('ana'), 50, 'pending', NULL),
         (pg_temp.id('c5'), pg_temp.id('loja'), pg_temp.id('ana'), 60, 'pending', NULL),
         (pg_temp.id('da_bia'), pg_temp.id('loja'), pg_temp.id('bia'), 70, 'pending', NULL),
         (pg_temp.id('de_longe'), pg_temp.id('outra'), pg_temp.id('longe'), 80, 'pending', NULL);
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- P. 'dona' abriu o estabelecimento, 'owner' é a sócia, 'professional' é a Ana, 'manager' é a Bia, 'ex' já saiu
DO $$
DECLARE v_papel text; v_dona boolean; q bigint; e text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex'] LOOP
    v_dona := v_papel IN ('dona', 'owner');
    e := pg_temp.questionar(v_papel, 'c1');
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'professional' THEN 'ok' ELSE '42501' END, format('P: %s questionou a da Ana: %s', v_papel, e));
    e := pg_temp.questionar(v_papel, 'da_bia');
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'manager' THEN 'ok' ELSE '42501' END, format('P: %s questionou a da Bia: %s', v_papel, e));
    PERFORM pg_temp.confere(pg_temp.questionar(v_papel, 'de_longe') = '42501', format('P: %s questionou a de outro estabelecimento', v_papel));
    DELETE FROM private.brizu_questionamentos_de_comissao;

    PERFORM pg_temp.questionar('professional', 'c1');
    q := pg_temp.aberto('c1');
    e := pg_temp.manter(v_papel, q);
    PERFORM pg_temp.confere(e = CASE WHEN v_dona THEN 'ok' ELSE '42501' END, format('P: %s manteve: %s', v_papel, e));
    e := pg_temp.corrigir(v_papel, pg_temp.id('c5'), 6000 + length(v_papel));
    PERFORM pg_temp.confere(e = CASE WHEN v_dona THEN 'ok' ELSE '42501' END, format('P: %s corrigiu: %s', v_papel, e));
    PERFORM pg_temp.confere(pg_temp.corrigir(v_papel, pg_temp.id('de_longe'), 1) = CASE v_papel WHEN 'estranho' THEN 'ok' ELSE '42501' END,
      format('P: %s corrigiu a de outro estabelecimento', v_papel));
    DELETE FROM private.brizu_questionamentos_de_comissao;
    PERFORM pg_temp.questionar('professional', 'c1');
    e := pg_temp.retirar(v_papel, pg_temp.aberto('c1'));
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'professional' THEN 'true' ELSE '42501' END, format('P: %s retirou: %s', v_papel, e));
    DELETE FROM private.brizu_questionamentos_de_comissao;
    UPDATE public.commissions SET amount = 80 WHERE id = pg_temp.id('de_longe');
  END LOOP;
  UPDATE public.commissions SET amount = 60 WHERE id = pg_temp.id('c5');
END $$;

-- A
DO $$
DECLARE q bigint;
BEGIN
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1', 'preço') = '22023', 'A: motivo fora da lista');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1', NULL) = '22023', 'A: sem motivo');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1', 'outro', E' \n ') = '22023', 'A: "outro" sem explicar');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1', 'valor', repeat('a', 301)) = '22023', 'A: texto de 301 letras');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c3') = 'cancelada', 'A: cancelada');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1', 'outro', ' <b>faltou</b> a barba ') = 'ok', 'A: não questionou');
  PERFORM pg_temp.confere(pg_temp.item('dona', 'c1') #>> '{questionamentos,0,texto}' = '<b>faltou</b> a barba', 'A: o texto mudou');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1') = 'ja_aberto', 'A: dois cliques abriram dois');
  q := pg_temp.aberto('c1');
  PERFORM pg_temp.confere(pg_temp.retirar('professional', q) = 'true' AND pg_temp.retirar('professional', q) = 'false', 'A: retirar');
  PERFORM pg_temp.confere(pg_temp.manter('dona', q) = 'ja_respondido', 'A: respondeu o que foi retirado');
  -- a retirada não gasta o limite
  FOR i IN 1..2 LOOP
    PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1') = 'ok', format('A: a %sª pergunta', i));
    PERFORM pg_temp.confere(pg_temp.manter('dona', pg_temp.aberto('c1'), '  ') = '22023', 'A: resposta em branco');
    PERFORM pg_temp.confere(pg_temp.manter('dona', pg_temp.aberto('c1')) = 'ok', 'A: manter');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1') = 'limite', 'A: a terceira passou');
  PERFORM pg_temp.confere(pg_temp.valor('c1') = 20, 'A: manter mudou o valor');

  UPDATE public.commissions SET created_at = now() - interval '91 days' WHERE id IN (pg_temp.id('c4'), pg_temp.id('c2'));
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c4') = 'prazo', 'A: passou do prazo');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c2') = 'ok', 'A: paga hoje, o prazo conta do pagamento');
  UPDATE public.commissions SET created_at = now() - interval '89 days' WHERE id = pg_temp.id('c4');
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c4') = 'ok', 'A: no 89º dia recusou');
END $$;

-- B: c4 pendente de 50, c2 paga de 30, as duas questionadas
DO $$
DECLARE r jsonb; p jsonb; v_dif uuid;
BEGIN
  r := pg_temp.como('dona', format('SELECT public.brizu_comissoes_resumo(%L)::text', pg_temp.id('loja')))::jsonb;
  SELECT x INTO p FROM jsonb_array_elements(r -> 'profissionais') x WHERE x ->> 'id' = pg_temp.id('ana')::text;
  PERFORM pg_temp.confere((p ->> 'questionadas')::int = 2 AND (p ->> 'pendentes_questionadas')::int = 1, 'D: o resumo: ' || p::text);
  PERFORM pg_temp.confere(jsonb_array_length(pg_temp.como('dona', format('SELECT public.brizu_comissoes_lista(%L, %L, ''questioned'')::text',
    pg_temp.id('loja'), pg_temp.id('ana')))::jsonb -> 'itens') = 2, 'D: a aba Questionadas');

  PERFORM pg_temp.confere(pg_temp.corrigir('owner', pg_temp.id('c4'), 0) = '22023' AND pg_temp.corrigir('owner', pg_temp.id('c4'), NULL) = '22023'
    AND pg_temp.corrigir('owner', pg_temp.id('c4'), 10000001) = '22023', 'B: valor fora da faixa');
  PERFORM pg_temp.confere(pg_temp.corrigir('owner', pg_temp.id('c4'), 5000) = 'mesmo_valor', 'B: o mesmo valor');
  PERFORM pg_temp.confere(pg_temp.corrigir('owner', pg_temp.id('c3'), 5000) = 'cancelada', 'B: cancelada');
  PERFORM pg_temp.confere(pg_temp.corrigir('owner', pg_temp.id('c4'), 5555, 'era 55,55') = 'ok' AND pg_temp.valor('c4') = 55.55
    AND pg_temp.diferencas('c4') = 'nenhuma', 'B: a pendente');
  PERFORM pg_temp.confere(pg_temp.item('professional', 'c4') -> 'questionamentos' -> 0
    @> '{"situacao": "corrigida", "antes_centavos": 5000, "depois_centavos": 5555, "resposta": "era 55,55", "desfeito": false}', 'D: o histórico');
  -- a conta que a dona tinha na tela era a de antes
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_pagar_comissoes(%L, %L, %s, %s, 0, gen_random_uuid(), 0, ''pix'', statement_timestamp())::text',
    pg_temp.id('loja'), pg_temp.id('ana'), p ->> 'pendentes', p ->> 'pendente_centavos')) = 'comissoes_mudaram', 'B: pagou a conta velha');

  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 2000) = 'menor_que_o_pago', 'B: descontou da paga');
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 3500) = 'ok' AND pg_temp.valor('c2') = 30
    AND pg_temp.diferencas('c2') = 'pending 5', 'B: a paga: ' || pg_temp.diferencas('c2'));
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 3500) = 'mesmo_valor', 'B: a mesma correção pagaria duas vezes');
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 3700) = 'ok' AND pg_temp.diferencas('c2') = 'pending 2, pending 5',
    'B: a segunda diferença: ' || pg_temp.diferencas('c2'));
  SELECT d.id INTO v_dif FROM public.commissions d WHERE d.diferenca_de = pg_temp.id('c2') AND d.amount = 5;
  INSERT INTO ids VALUES ('dif', v_dif);
  PERFORM pg_temp.confere(pg_temp.item('professional', 'dif') ->> 'diferenca_de' IS NOT NULL
    AND pg_temp.item('professional', 'dif') ->> 'pode_questionar' = 'true', 'D: a diferença na lista');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_pagar_comissoes(%L, %L, 1, 500, 0, gen_random_uuid(), 0, ''pix'', NULL, ARRAY[%L]::uuid[]) ->> ''ok''',
    pg_temp.id('loja'), pg_temp.id('ana'), v_dif)) = 'true',
    'B: não pagou a diferença');
  -- a paga só se mexe pela original; a que falta pagar se corrige nela mesma, e a original conta o valor novo
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', v_dif, 600) = 'diferenca_paga' AND pg_temp.questionar('professional', 'dif') = 'diferenca_paga'
    AND pg_temp.item('professional', 'dif') ->> 'pode_questionar' = 'false', 'B: a diferença paga');
  SELECT d.id INTO v_dif FROM public.commissions d WHERE d.diferenca_de = pg_temp.id('c2') AND d.amount = 2;
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', v_dif, 300) = 'ok' AND pg_temp.corrigir('dona', pg_temp.id('c2'), 3800) = 'mesmo_valor'
    AND pg_temp.corrigir('dona', v_dif, 200) = 'ok' AND pg_temp.corrigir('dona', pg_temp.id('c2'), 3700) = 'mesmo_valor', 'B: a diferença por pagar');
END $$;

-- C: o que o gatilho da sessão de pacote faz na comissão (20261124003179)
DO $$
BEGIN
  PERFORM pg_temp.questionar('professional', 'c5');
  UPDATE public.commissions SET status = 'canceled' WHERE id IN (pg_temp.id('c1'), pg_temp.id('c4'), pg_temp.id('c5'));
  PERFORM pg_temp.confere(pg_temp.item('professional', 'c5') -> 'questionamentos' -> 0 @> '{"situacao": "encerrado", "desfeito": true}', 'C: a pergunta em aberto');
  PERFORM pg_temp.confere(pg_temp.item('professional', 'c4') -> 'questionamentos' -> 0 @> '{"situacao": "corrigida", "desfeito": true}', 'C: a correção');
  UPDATE public.commissions SET status = 'pending', amount = 50, created_at = now() WHERE id IN (pg_temp.id('c1'), pg_temp.id('c4'));
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c1') = 'ok', 'C: o limite não recomeçou no atendimento refeito');

  UPDATE public.commissions SET desfeita_em = now() WHERE id = pg_temp.id('c2');
  PERFORM pg_temp.confere(pg_temp.diferencas('c2') = 'canceled 2 desfeita, paid 5 desfeita', 'C: desfeito: ' || pg_temp.diferencas('c2'));
  UPDATE public.commissions SET desfeita_em = NULL WHERE id = pg_temp.id('c2');
  PERFORM pg_temp.confere(pg_temp.diferencas('c2') = 'pending 2, paid 5', 'C: refeito: ' || pg_temp.diferencas('c2'));
  -- pagos 30 + 5, mais 2 a pagar: baixar o total para 36 deixa 1 a pagar; para 35, nada; abaixo do pago, recusa
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 3499) = 'menor_que_o_pago', 'B: descontou do que já foi pago');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_corrigir_comissao(%L, 3600, ''x'')::text', pg_temp.id('c2')))::jsonb @> '{"ok": true, "diferenca_centavos": 100}', 'B: baixar para 36');
  -- em instrução separada: na mesma, a leitura veria o que havia antes da correção
  PERFORM pg_temp.confere((SELECT sum(amount) FROM public.commissions WHERE diferenca_de = pg_temp.id('c2') AND status = 'pending') = 1,
    'B: baixou para 36: ' || pg_temp.diferencas('c2'));
  PERFORM pg_temp.confere(pg_temp.corrigir('dona', pg_temp.id('c2'), 3500) = 'ok', 'B: baixar para 35');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.commissions
    WHERE diferenca_de = pg_temp.id('c2') AND status = 'pending'), 'B: baixou para 35: ' || pg_temp.diferencas('c2'));
  UPDATE public.commissions SET desfeita_em = now() WHERE id = pg_temp.id('c2');
  UPDATE public.commissions SET desfeita_em = NULL WHERE id = pg_temp.id('c2');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.commissions WHERE diferenca_de = pg_temp.id('c2') AND status = 'pending'),
    'C: a diferença que a dona tirou voltou com o atendimento: ' || pg_temp.diferencas('c2'));
END $$;

-- D
DO $$
DECLARE v_api text;
BEGIN
  PERFORM pg_temp.confere((pg_temp.item('professional', n) -> 'questionamentos') = (pg_temp.item('dona', n) -> 'questionamentos'),
    'D: a dona e o profissional leem históricos diferentes em ' || n) FROM unnest(ARRAY['c1', 'c2', 'c4', 'c5']) n;
  PERFORM pg_temp.confere(pg_temp.item('dona', 'c4') ->> 'pode_questionar' = 'false', 'D: ofereceu questionar à dona');
  -- bloqueado pela plataforma: ninguém questiona nem corrige
  INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, reason, granted_by)
  VALUES (pg_temp.id('loja'), 'free', 'manual', 'block', 'prova 3474', pg_temp.id('estranho'));
  PERFORM pg_temp.confere(pg_temp.questionar('professional', 'c4') = 'shop_read_only' AND pg_temp.corrigir('dona', pg_temp.id('c4'), 100) = 'shop_read_only'
    AND pg_temp.manter('dona', pg_temp.aberto('c1')) = 'shop_read_only'
    AND pg_temp.retirar('professional', pg_temp.aberto('c1')) = 'shop_read_only', 'D: gravou bloqueado');
  FOREACH v_api IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege(v_api, 'private.brizu_questionamentos_de_comissao', 'SELECT, INSERT, UPDATE, DELETE'), 'D: ' || v_api || ' lê a tabela');
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.commissions', 'INSERT, UPDATE, DELETE'), 'D: a API grava comissão');
END $$;

ROLLBACK;
