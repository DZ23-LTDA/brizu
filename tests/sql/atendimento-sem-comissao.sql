-- Prova da 20261124003516: atendimento concluído sem comissão.
--   P  nove papéis, um a um, em cada rotina, e em conexão nova; quem atende e não é da gestão das comissões só alcança o próprio;
--   M  cada motivo, a base e a sugestão; fora da lista: com comissão, com mais de 90 dias, de outro estabelecimento;
--   A  um pedido em aberto por atendimento, retirar, no máximo dois respondidos, texto, atendimento sem valor;
--   B  manter sem; criar com valor (pendente, ligada ao atendimento, com a explicação no histórico dela); a sessão de pacote leva
--      a marca da sessão; quem já tem comissão, mudou de profissional ou zerou o preço recusa;
--   C  desfazer a conclusão encerra o pedido e zera o limite; bloqueado pela plataforma ninguém grava; a API não lê a tabela.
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
  FOREACH v_sql IN ARRAY ARRAY[format('SELECT public.brizu_sem_comissao_minhas(%L)', x), format('SELECT public.brizu_sem_comissao_da_loja(%L)', x),
    format('SELECT public.brizu_pedir_comissao(%L)', x), 'SELECT public.brizu_retirar_pedido_de_comissao(-1)',
    'SELECT public.brizu_responder_pedido_de_comissao(-1, ''x'')'] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('conta'), ('estranho'),
  ('ex'), ('loja'), ('outra'), ('ana'), ('bia'), ('longe'), ('cliente'), ('sv_zero'), ('sv_vazio'), ('modelo'), ('pacote'), ('pacote_gratis'),
  ('sv_fora'), ('a_zero'), ('a_epoca'), ('a_sem_preco'), ('a_velho'), ('a_com'), ('a_cancelada'), ('a_pacote'), ('a_gratis'), ('a_bia'), ('a_longe'),
  ('clube'), ('a_clube'), ('a_clube_zero');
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
CREATE FUNCTION pg_temp.pedir(_quem text, _atendimento text, _texto text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.curto(pg_temp.como(_quem, format('SELECT public.brizu_pedir_comissao(%L, %L)::text', pg_temp.id(_atendimento), _texto)))
$f$;
CREATE FUNCTION pg_temp.aberto(_atendimento text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT p.id FROM private.brizu_pedidos_de_comissao p WHERE p.appointment_id = pg_temp.id(_atendimento) AND p.situacao = 'aberto'
$f$;
CREATE FUNCTION pg_temp.retirar(_quem text, _p bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_retirar_pedido_de_comissao(%L)::text', _p))
$f$;
CREATE FUNCTION pg_temp.responder(_quem text, _p bigint, _centavos integer DEFAULT NULL, _resposta text DEFAULT 'conferido') RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.curto(pg_temp.como(_quem, format('SELECT public.brizu_responder_pedido_de_comissao(%L, %L, %L)::text', _p, _resposta, _centavos)))
$f$;
CREATE FUNCTION pg_temp.minha(_quem text, _atendimento text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT i FROM jsonb_array_elements(pg_temp.como(_quem, format('SELECT public.brizu_sem_comissao_minhas(%L)::text', pg_temp.id('loja')))::jsonb -> 'itens') i
   WHERE i ->> 'atendimento' = pg_temp.id(_atendimento)::text
$f$;
CREATE FUNCTION pg_temp.da_loja() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como('dona', format('SELECT public.brizu_sem_comissao_da_loja(%L)::text', pg_temp.id('loja')))::jsonb
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3516-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, city, ramos, comissao_em_pacote)
  SELECT pg_temp.id(l), pg_temp.id(CASE l WHEN 'loja' THEN 'dona' ELSE 'estranho' END), 'Teste 3516', 'teste-3516-' || pg_temp.id(l),
         'America/Sao_Paulo', now() + interval '20 days', true, 'Prova', ARRAY['barbearia'], false FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  -- Bia é a ficha da gerente, que também atende e não tem percentual
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('professional'), true, 40),
         (pg_temp.id('bia'), pg_temp.id('loja'), 'Bia', pg_temp.id('manager'), true, 0),
         (pg_temp.id('longe'), pg_temp.id('outra'), 'Longe', NULL, true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (pg_temp.id('cliente'), pg_temp.id('loja'), 'Cliente', '11955553516');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('sv_zero'), pg_temp.id('loja'), 'Zerado', 50, 30, 0), (pg_temp.id('sv_vazio'), pg_temp.id('loja'), 'Vazio', 50, 30, NULL),
         (pg_temp.id('sv_fora'), pg_temp.id('outra'), 'De fora', 50, 30, NULL);
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids)
  VALUES (pg_temp.id('modelo'), pg_temp.id('loja'), 'Dois', 2, ARRAY[pg_temp.id('sv_vazio')]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  VALUES (pg_temp.id('pacote'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('modelo'), 2, 1, 10001),
         (pg_temp.id('pacote_gratis'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('modelo'), 2, 1, 0);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(v.nome), pg_temp.id(v.loja), pg_temp.id(v.quem), CASE v.loja WHEN 'loja' THEN pg_temp.id('cliente') END,
         pg_temp.id(v.servico), now() - v.dias * interval '1 day', now() - v.dias * interval '1 day' + interval '30 minutes', 'completed', v.preco
    FROM (VALUES ('a_zero', 'loja', 'ana', 'sv_zero', 1, 50), ('a_epoca', 'loja', 'ana', 'sv_vazio', 2, 33.33),
                 ('a_sem_preco', 'loja', 'ana', 'sv_vazio', 3, 0), ('a_velho', 'loja', 'ana', 'sv_vazio', 91, 50),
                 ('a_com', 'loja', 'ana', 'sv_vazio', 4, 50), ('a_cancelada', 'loja', 'ana', 'sv_vazio', 5, 50),
                 ('a_pacote', 'loja', 'ana', 'sv_vazio', 6, 0), ('a_gratis', 'loja', 'ana', 'sv_vazio', 7, 0),
                 ('a_clube', 'loja', 'ana', 'sv_vazio', 8, 0), ('a_clube_zero', 'loja', 'ana', 'sv_vazio', 9, 0),
                 ('a_bia', 'loja', 'bia', 'sv_vazio', 1, 50), ('a_longe', 'outra', 'longe', 'sv_fora', 1, 50)) v(nome, loja, quem, servico, dias, preco);
  INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id, professional_id)
  VALUES (pg_temp.id('pacote'), 1, pg_temp.id('a_pacote'), pg_temp.id('ana')), (pg_temp.id('pacote_gratis'), 1, pg_temp.id('a_gratis'), pg_temp.id('ana'));
  INSERT INTO public.subscriptions (id, shop_id, client_id, plan_name, price_cents)
  VALUES (pg_temp.id('clube'), pg_temp.id('loja'), pg_temp.id('cliente'), 'Clube', 6000);
  INSERT INTO private.usos_do_clube (appointment_id, subscription_id, periodo, numero, service_id, base_centavos, preco)
  VALUES (pg_temp.id('a_clube'), pg_temp.id('clube'), 1, 1, pg_temp.id('sv_vazio'), 6000, 50),
         (pg_temp.id('a_clube_zero'), pg_temp.id('clube'), 1, 2, pg_temp.id('sv_vazio'), 0, 50);
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('a_com'), 20, 'pending'),
         (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('a_cancelada'), 20, 'canceled');
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- P. 'dona' abriu o estabelecimento, 'owner' é a sócia, 'professional' é a Ana, 'manager' é a Bia, 'conta' é um cliente, 'ex' já saiu
DO $$
DECLARE v_papel text; v_dona boolean; v_atende boolean; e text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex'] LOOP
    v_dona := v_papel IN ('dona', 'owner');
    v_atende := v_papel IN ('professional', 'manager');
    e := pg_temp.como(v_papel, format('SELECT public.brizu_sem_comissao_minhas(%L)::text', pg_temp.id('loja')));
    PERFORM pg_temp.confere(CASE WHEN v_atende THEN e::jsonb ->> 'total' = CASE v_papel WHEN 'manager' THEN '1' ELSE '8' END ELSE e = '42501' END,
      format('P: %s leu as próprias: %s', v_papel, e));
    e := pg_temp.como(v_papel, format('SELECT public.brizu_sem_comissao_da_loja(%L)::text', pg_temp.id('loja')));
    PERFORM pg_temp.confere((e <> '42501') = v_dona, format('P: %s leu o resumo: %s', v_papel, e));

    e := pg_temp.pedir(v_papel, 'a_epoca');
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'professional' THEN 'ok' ELSE '42501' END, format('P: %s pediu a da Ana: %s', v_papel, e));
    e := pg_temp.pedir(v_papel, 'a_bia');
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'manager' THEN 'ok' ELSE '42501' END, format('P: %s pediu a da Bia: %s', v_papel, e));
    PERFORM pg_temp.confere(pg_temp.pedir(v_papel, 'a_longe') = '42501', format('P: %s pediu a de outro estabelecimento', v_papel));
    DELETE FROM private.brizu_pedidos_de_comissao;

    PERFORM pg_temp.pedir('professional', 'a_epoca');
    e := pg_temp.responder(v_papel, pg_temp.aberto('a_epoca'));
    PERFORM pg_temp.confere(e = CASE WHEN v_dona THEN 'ok' ELSE '42501' END, format('P: %s respondeu: %s', v_papel, e));
    DELETE FROM private.brizu_pedidos_de_comissao;
    PERFORM pg_temp.pedir('professional', 'a_epoca');
    e := pg_temp.retirar(v_papel, pg_temp.aberto('a_epoca'));
    PERFORM pg_temp.confere(e = CASE v_papel WHEN 'professional' THEN 'true' ELSE '42501' END, format('P: %s retirou: %s', v_papel, e));
    DELETE FROM private.brizu_pedidos_de_comissao;
  END LOOP;
  -- a dona que também atende vê os próprios, sem botão de pedir a si mesma
  SET LOCAL session_replication_role = replica;
  UPDATE public.professionals SET user_id = pg_temp.id('dona') WHERE id = pg_temp.id('bia');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.minha('dona', 'a_bia') ->> 'pode_pedir' = 'false' AND pg_temp.pedir('dona', 'a_bia') = '42501', 'P: a dona pediu a si mesma');
  SET LOCAL session_replication_role = replica;
  UPDATE public.professionals SET user_id = pg_temp.id('manager') WHERE id = pg_temp.id('bia');
  SET LOCAL session_replication_role = origin;
END $$;

-- M
DO $$
DECLARE v record; i jsonb;
BEGIN
  FOR v IN SELECT * FROM (VALUES ('a_zero', 'servico_zero', 5000, true), ('a_epoca', 'na_epoca', 3333, true), ('a_sem_preco', 'sem_preco', 0, false),
                                 ('a_cancelada', 'na_epoca', 5000, true), ('a_pacote', 'pacote_desligado', 5000, true),
                                 ('a_gratis', 'pacote_sem_valor', 0, false), ('a_clube', 'clube_desligado', 6000, true),
                                 ('a_clube_zero', 'clube_sem_valor', 0, false)) x(nome, motivo, base, pode) LOOP
    i := pg_temp.minha('professional', v.nome);
    PERFORM pg_temp.confere(i @> jsonb_build_object('motivo', v.motivo, 'base_centavos', v.base, 'pode_pedir', v.pode, 'pedidos', '[]'::jsonb),
      format('M: %s: %s', v.nome, i));
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.minha('manager', 'a_bia') ->> 'motivo' = 'sem_percentual', 'M: sem percentual');
  PERFORM pg_temp.confere((SELECT jsonb_object_agg(m ->> 'motivo', m -> 'quantos') FROM jsonb_array_elements(pg_temp.da_loja() -> 'por_motivo') m)
    = '{"servico_zero": 1, "na_epoca": 2, "sem_preco": 1, "pacote_desligado": 1, "pacote_sem_valor": 1, "clube_desligado": 1, "clube_sem_valor": 1, "sem_percentual": 1}', 'M: por motivo: ' || pg_temp.da_loja()::text);
  PERFORM pg_temp.confere(pg_temp.da_loja() -> 'pedidos' = '[]', 'M: pedido sem ninguém pedir');
  -- ligar a regra dos pacotes não cria para trás: o motivo muda
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET comissao_em_pacote = true WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.minha('professional', 'a_pacote') ->> 'motivo' = 'na_epoca', 'M: pacote ligado');
  PERFORM pg_temp.confere(pg_temp.minha('professional', 'a_clube') ->> 'motivo' = 'na_epoca', 'M: clube ligado');
  -- a criada pelo pedido leva a marca do clube e o percentual sobre o valor do uso. O bloco se desfaz
  BEGIN
    PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_clube') = 'ok' AND pg_temp.responder('dona', pg_temp.aberto('a_clube'), 2400) = 'ok', 'M: pedido do clube');
    PERFORM pg_temp.confere((SELECT concat_ws(' ', c.subscription_id = pg_temp.id('clube'), c.client_package_id IS NULL, c.base_centavos, trim_scale(c.percentual))
      FROM public.commissions c WHERE c.appointment_id = pg_temp.id('a_clube')) = 't t 6000 40', 'M: comissão do clube criada pelo pedido');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;
END $$;

-- A
DO $$
DECLARE p bigint;
BEGIN
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_sem_preco') = 'sem_valor' AND pg_temp.pedir('professional', 'a_gratis') = 'sem_valor', 'A: sem valor');
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_com') = 'fora_da_lista' AND pg_temp.pedir('professional', 'a_velho') = 'fora_da_lista', 'A: fora da lista');
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_zero', repeat('a', 301)) = '22023', 'A: texto de 301 letras');
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_zero', ' <b>combinado</b> ') = 'ok' AND pg_temp.pedir('professional', 'a_zero') = 'ja_aberto', 'A: dois cliques');
  PERFORM pg_temp.confere(pg_temp.da_loja() -> 'pedidos' -> 0 @> '{"profissional": "Ana", "servico": "Zerado", "base_centavos": 5000, "motivo": "servico_zero",
    "sugestao_centavos": 2000, "texto": "<b>combinado</b>"}', 'A: o pedido na tela da dona: ' || pg_temp.da_loja()::text);
  p := pg_temp.aberto('a_zero');
  PERFORM pg_temp.confere(pg_temp.retirar('professional', p) = 'true' AND pg_temp.retirar('professional', p) = 'false'
    AND pg_temp.responder('dona', p) = 'ja_respondido', 'A: retirar');
  -- o retirado não gasta o limite
  FOR i IN 1..2 LOOP
    PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_zero') = 'ok', format('A: o %sº pedido', i));
    PERFORM pg_temp.confere(pg_temp.responder('dona', pg_temp.aberto('a_zero'), NULL, '  ') = '22023', 'A: resposta em branco');
    PERFORM pg_temp.confere(pg_temp.responder('owner', pg_temp.aberto('a_zero'), NULL, 'não tem') = 'ok', 'A: manter');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_zero') = 'limite' AND pg_temp.minha('professional', 'a_zero') ->> 'pode_pedir' = 'false', 'A: o terceiro passou');
  PERFORM pg_temp.confere(pg_temp.minha('professional', 'a_zero') -> 'pedidos' -> 2 @> '{"situacao": "mantido", "resposta": "não tem"}', 'A: a resposta');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.commissions WHERE appointment_id = pg_temp.id('a_zero')), 'A: manter criou comissão');
END $$;

-- B
DO $$
DECLARE c record; p bigint;
BEGIN
  -- pediu no prazo: a resposta vale depois dele
  PERFORM pg_temp.pedir('professional', 'a_epoca');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET starts_at = starts_at - interval '100 days', ends_at = ends_at - interval '100 days' WHERE id = pg_temp.id('a_epoca');
  SET LOCAL session_replication_role = origin;
  p := pg_temp.aberto('a_epoca');
  PERFORM pg_temp.confere(pg_temp.responder('dona', p, 0) = '22023' AND pg_temp.responder('dona', p, 10000001) = '22023', 'B: valor fora da faixa');
  PERFORM pg_temp.confere(pg_temp.da_loja() #>> '{pedidos,0,sugestao_centavos}' = '1333', 'B: a sugestão: ' || pg_temp.da_loja()::text);
  PERFORM pg_temp.confere(pg_temp.responder('dona', p, 1333, 'faltou o percentual') = 'ok' AND pg_temp.responder('dona', p, 1333) = 'ja_respondido', 'B: criar');
  SELECT x.* INTO c FROM public.commissions x WHERE x.appointment_id = pg_temp.id('a_epoca');
  PERFORM pg_temp.confere(c.amount = 13.33 AND c.status = 'pending' AND c.professional_id = pg_temp.id('ana') AND c.shop_id = pg_temp.id('loja')
    AND c.sessao_do_pacote IS NULL AND c.base_centavos IS NULL, 'B: a comissão criada: ' || to_jsonb(c)::text);
  PERFORM pg_temp.confere((SELECT i -> 'questionamentos' -> 0 FROM jsonb_array_elements(pg_temp.como('professional',
      format('SELECT public.brizu_comissoes_lista(%L, NULL, NULL, NULL, NULL, 100)::text', pg_temp.id('loja')))::jsonb -> 'itens') i WHERE i ->> 'id' = c.id::text)
    @> '{"situacao": "corrigida", "antes_centavos": 0, "depois_centavos": 1333, "resposta": "faltou o percentual"}', 'B: a explicação no histórico');
  PERFORM pg_temp.confere(pg_temp.minha('professional', 'a_epoca') IS NULL AND pg_temp.pedir('professional', 'a_epoca') = 'fora_da_lista', 'B: continuou na lista');

  -- a cancelada volta na mesma linha
  PERFORM pg_temp.pedir('professional', 'a_cancelada');
  PERFORM pg_temp.confere(pg_temp.responder('dona', pg_temp.aberto('a_cancelada'), 700) = 'ok', 'B: responder a cancelada');
  PERFORM pg_temp.confere((SELECT array_agg(x.status || ' ' || trim_scale(x.amount))
    FROM public.commissions x WHERE x.appointment_id = pg_temp.id('a_cancelada')) = ARRAY['pending 7'], 'B: a cancelada');

  -- sessão de pacote: 100,01 em 2 sessões, a primeira vale 50,00. Pagar mais que a sessão é decisão da dona
  PERFORM pg_temp.pedir('professional', 'a_pacote');
  PERFORM pg_temp.confere(pg_temp.responder('dona', pg_temp.aberto('a_pacote'), 2000) = 'ok', 'B: criar a da sessão');
  SELECT x.* INTO c FROM public.commissions x WHERE x.appointment_id = pg_temp.id('a_pacote');
  PERFORM pg_temp.confere(c.client_package_id = pg_temp.id('pacote') AND c.sessao_do_pacote = 1 AND c.base_centavos = 5000 AND c.percentual = 40,
    'B: a marca da sessão: ' || to_jsonb(c)::text);

  -- o que muda entre o pedido e a resposta
  PERFORM pg_temp.pedir('manager', 'a_bia');
  p := pg_temp.aberto('a_bia');
  PERFORM pg_temp.confere(pg_temp.da_loja() #> '{pedidos,0,sugestao_centavos}' = 'null', 'B: sugeriu sem percentual');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET price = 0 WHERE id = pg_temp.id('a_bia');
  PERFORM pg_temp.confere(pg_temp.responder('dona', p, 100) = 'sem_valor', 'B: o preço zerou');
  UPDATE public.appointments SET price = 50, professional_id = pg_temp.id('ana'), starts_at = starts_at - interval '1 hour', ends_at = ends_at - interval '1 hour'
   WHERE id = pg_temp.id('a_bia');
  PERFORM pg_temp.confere(pg_temp.responder('dona', p, 100) = 'atendimento_mudou', 'B: criou para quem não pediu');
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('a_bia'), 5, 'pending');
  PERFORM pg_temp.confere(pg_temp.responder('dona', p, 100) = 'ja_tem' AND pg_temp.da_loja() #> '{pedidos,0,motivo}' = 'null', 'B: já tinha comissão');
  DELETE FROM public.commissions WHERE appointment_id = pg_temp.id('a_bia');
  UPDATE public.appointments SET professional_id = pg_temp.id('bia') WHERE id = pg_temp.id('a_bia');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.aberto('a_bia') = p, 'B: a recusa fechou o pedido');
END $$;

-- C
DO $$
DECLARE v_api text;
BEGIN
  UPDATE public.appointments SET status = 'confirmed' WHERE id IN (pg_temp.id('a_bia'), pg_temp.id('a_zero'));
  PERFORM pg_temp.confere((SELECT p.situacao FROM private.brizu_pedidos_de_comissao p WHERE p.appointment_id = pg_temp.id('a_bia')) = 'encerrado'
    AND pg_temp.da_loja() -> 'pedidos' = '[]', 'C: o pedido ficou aberto');
  -- refeito sem comissão: o limite recomeça
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'completed' WHERE id IN (pg_temp.id('a_bia'), pg_temp.id('a_zero'));
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.pedir('professional', 'a_zero') = 'ok', 'C: o limite não recomeçou');

  INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, reason, granted_by)
  VALUES (pg_temp.id('loja'), 'free', 'manual', 'block', 'prova 3516', pg_temp.id('estranho'));
  PERFORM pg_temp.confere(pg_temp.pedir('manager', 'a_bia') = 'shop_read_only' AND pg_temp.responder('dona', pg_temp.aberto('a_zero'), 100) = 'shop_read_only'
    AND pg_temp.responder('dona', pg_temp.aberto('a_zero')) = 'shop_read_only'
    AND pg_temp.retirar('professional', pg_temp.aberto('a_zero')) = 'shop_read_only', 'C: gravou bloqueado');
  FOREACH v_api IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege(v_api, 'private.brizu_pedidos_de_comissao', 'SELECT, INSERT, UPDATE, DELETE'), 'C: ' || v_api || ' lê a tabela');
  END LOOP;
END $$;

ROLLBACK;
