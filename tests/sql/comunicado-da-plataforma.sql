-- Prova da 20261124003469: comunicado da plataforma.
--   P  papel a papel (dona, sócia, administração, gerência, recepção, profissional, cliente, estranho, ex-membro, ex-dona depois
--      da posse, dona de outro, super administração com e sem segundo fator): escrever, ver no painel e tocar em "Li"; recusa não muda nada;
--   V  o que não está no ar nunca sai: rascunho, agendado, encerrado, vencido e de outro público;
--   L  "Li" é por pessoa, só do tipo contrato, e repetir não muda a hora;
--   R  regras de escrita: publicado não muda de texto, só o fim muda, sem link, novidade pede a marca;
--   C  cliente final: só parada marcada;
--   E  e-mail: um por pessoa mesmo com dois estabelecimentos, parada na frente, encerrado não sai;
--   D  dados pessoais: cópia do titular, prazo e saída com a conta.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

-- Conexão nova: ninguém disse quem é. Tem de vir antes do primeiro set_config
DO $$
DECLARE v_sql text;
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  PERFORM pg_temp.confere(private.brizu_comunicado_vale_para('todos', NULL, gen_random_uuid()) IS FALSE
    AND private.brizu_comunicado_vale_para('plano', 'pro', gen_random_uuid()) IS FALSE
    AND private.brizu_comunicado_vale_para(NULL, NULL, NULL) IS FALSE, 'conexão nova: o público não respondeu falso');
  FOREACH v_sql IN ARRAY ARRAY[
    'SELECT public.brizu_comunicados_da_plataforma()',
    'SELECT public.brizu_comunicado_alcance(''todos'', NULL)',
    'SELECT public.brizu_comunicado_encerrar(gen_random_uuid())',
    'SELECT public.brizu_comunicados_do_painel(gen_random_uuid())',
    'SELECT public.brizu_comunicado_li(gen_random_uuid(), gen_random_uuid())'] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('cliente'),
  ('estranho'), ('dona_de_outro'), ('ex_membro'), ('super'), ('loja'), ('segunda'), ('outra'), ('importada');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;

-- Executa como a pessoa; erro volta como 'ERRO: <mensagem>'
CREATE FUNCTION pg_temp.como(_quem text, _sql text, _aal text DEFAULT 'aal1') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated', 'aal', _aal)::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO: ' || SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.super(_sql text) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.como('super', _sql, 'aal2') $f$;
CREATE FUNCTION pg_temp.guardar(_tipo text, _titulo text, _publico text DEFAULT 'todos', _alvo text DEFAULT NULL,
  _cliente boolean DEFAULT false, _email boolean DEFAULT NULL, _texto text DEFAULT 'Texto do aviso', _id uuid DEFAULT NULL,
  _aparece interval DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.super(format(
    'SELECT public.brizu_comunicado_guardar(%L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L)::text', _id, _tipo, _titulo, _texto,
    now() + _aparece, now() + CASE WHEN _tipo = 'novidade' THEN interval '0' ELSE interval '1 day' END,
    CASE WHEN _tipo <> 'contrato' THEN now() + interval '2 days' END, _publico, _alvo, _cliente, coalesce(_email, _tipo = 'contrato')))
$f$;
CREATE FUNCTION pg_temp.publicar(_id text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.super(format('SELECT public.brizu_comunicado_publicar(%L, true)::text', _id))
$f$;
-- os títulos que a pessoa vê, na ordem da tela
CREATE FUNCTION pg_temp.painel(_quem text, _loja text DEFAULT 'loja') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := pg_temp.como(_quem, format('SELECT public.brizu_comunicados_do_painel(%L)::text', pg_temp.id(_loja)));
BEGIN
  IF v LIKE 'ERRO:%' THEN RETURN v; END IF;
  RETURN (SELECT coalesce(string_agg(i->>'titulo', ',' ORDER BY n), '') FROM jsonb_array_elements(v::jsonb) WITH ORDINALITY AS x(i, n));
END $f$;
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql AS $f$
  SELECT md5(coalesce((SELECT string_agg(c::text, '|' ORDER BY c.id) FROM private.brizu_comunicados c), '')
    || coalesce((SELECT string_agg(l::text, '|' ORDER BY l.user_id, l.comunicado_id) FROM private.brizu_comunicado_leituras l), '')
    || (SELECT count(*) FROM public.platform_audit_log WHERE action LIKE 'comunicado.%'))
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT id, '3469-' || nome || '-' || id || '@teste.invalid', now() FROM ids
   WHERE nome NOT IN ('loja', 'segunda', 'outra', 'importada', 'estranho');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super'), 'super_admin');
  -- loja e segunda: teste grátis, da mesma dona, em relógios diferentes; outra: salão no plano de nome antigo
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, city, ramos, plan, plan_status, claim_status)
  SELECT pg_temp.id(l.nome), pg_temp.id(l.dona), 'Teste 3469 ' || l.nome, 'teste-3469-' || pg_temp.id(l.nome), l.fuso, l.teste,
         'Prova', ARRAY[l.ramo], l.plano, 'active', l.origem
    FROM (VALUES ('loja', 'dona', 'America/Sao_Paulo', now() + interval '20 days', 'barbearia', 'free', 'claimed'),
                 ('segunda', 'dona', 'America/Manaus', now() + interval '20 days', 'barbearia', 'free', 'claimed'),
                 ('outra', 'dona_de_outro', 'America/Sao_Paulo', NULL, 'salao', 'growth', 'claimed'),
                 ('importada', 'cliente', 'America/Sao_Paulo', NULL, 'salao', 'free', 'imported'))
      AS l (nome, dona, fuso, teste, ramo, plano, origem);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja'), 'Cliente', '11933334690', pg_temp.id('cliente'));
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- P e V, primeiro: escrever
DO $$
DECLARE
  v_quem text; v_sql text; v_antes text; v_id text; v_rascunho text;
BEGIN
  v_rascunho := pg_temp.guardar('novidade', 'Rascunho');
  v_antes := pg_temp.retrato();
  FOR v_quem IN SELECT nome FROM ids WHERE nome NOT IN ('loja', 'segunda', 'outra', 'importada') LOOP
    FOREACH v_sql IN ARRAY ARRAY[
      format('SELECT public.brizu_comunicado_guardar(NULL, ''novidade'', ''Falso'', ''Falso'', NULL, now(), %L, ''todos'', NULL, false, false)::text',
             now() + interval '1 day'),
      format('SELECT public.brizu_comunicado_publicar(%L, true)::text', v_rascunho),
      format('SELECT public.brizu_comunicado_mudar_fim(%L, %L)::text', v_rascunho, now() + interval '9 days'),
      format('SELECT public.brizu_comunicado_encerrar(%L)::text', v_rascunho),
      format('SELECT public.brizu_comunicado_apagar_rascunho(%L)::text', v_rascunho),
      format('SELECT max(email) FROM public.brizu_comunicado_quem_leu(%L)', v_rascunho),
      'SELECT public.brizu_comunicados_da_plataforma()::text',
      'SELECT public.brizu_comunicado_alcance(''todos'', NULL)::text'] LOOP
      -- a super administração entra nesta lista SEM o segundo fator; os outros, até com ele
      PERFORM pg_temp.confere(pg_temp.como(v_quem, v_sql, CASE WHEN v_quem = 'super' THEN 'aal1' ELSE 'aal2' END) = 'ERRO: forbidden',
        format('P: %s passou em %s', v_quem, v_sql));
    END LOOP;
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'P: uma recusa mudou alguma coisa');

  -- no ar, um de cada tipo, publicados fora da ordem da tela
  FOREACH v_id IN ARRAY ARRAY[pg_temp.guardar('novidade', 'N'), pg_temp.guardar('contrato', 'K'),
                              pg_temp.guardar('manutencao', 'M'), pg_temp.guardar('parada', 'P', _cliente => true)] LOOP
    v_sql := pg_temp.publicar(v_id);
    PERFORM pg_temp.confere(v_sql = '', format('%s não publicou: %s', v_id, v_sql));
  END LOOP;
  -- V: nenhum destes aparece para ninguém da loja
  PERFORM pg_temp.publicar(pg_temp.guardar('manutencao', 'Agendado', _aparece => interval '1 hour'));
  PERFORM pg_temp.publicar(pg_temp.guardar('manutencao', 'OutroRamo', 'ramo', 'salao'));
  PERFORM pg_temp.publicar(pg_temp.guardar('manutencao', 'OutroPlano', 'plano', 'pro'));
  v_id := pg_temp.guardar('manutencao', 'Encerrado');
  PERFORM pg_temp.publicar(v_id);
  PERFORM pg_temp.super(format('SELECT public.brizu_comunicado_encerrar(%L)::text', v_id));
  v_id := pg_temp.guardar('manutencao', 'Vencido');
  PERFORM pg_temp.publicar(v_id);
  UPDATE private.brizu_comunicados SET comeca_em = now() - interval '2 days', termina_em = now() WHERE id = v_id::uuid;
END $$;

-- P: ver e tocar em "Li"
DO $$
DECLARE
  p record; v_k uuid := (SELECT id FROM private.brizu_comunicados WHERE titulo = 'K'); v_antes text; v_li text; v_hora timestamptz;
BEGIN
  v_li := format('SELECT public.brizu_comunicado_li(%L, %L)::text', pg_temp.id('loja'), v_k);
  FOR p IN SELECT * FROM (VALUES
      ('admin', 'P,M,N'), ('manager', 'P,M,N'), ('reception', 'P,M,N'), ('professional', 'P,M,N'),
      ('cliente', 'ERRO: forbidden'), ('estranho', 'ERRO: forbidden'), ('dona_de_outro', 'ERRO: forbidden'),
      ('ex_membro', 'ERRO: forbidden'), ('super', 'ERRO: forbidden')) AS x(quem, ve) LOOP
    v_antes := pg_temp.retrato();
    PERFORM pg_temp.confere(pg_temp.painel(p.quem) = p.ve, format('P: %s viu "%s"', p.quem, pg_temp.painel(p.quem)));
    PERFORM pg_temp.confere(pg_temp.como(p.quem, v_li, 'aal2') = 'ERRO: forbidden', format('P: %s gravou "Li"', p.quem));
    PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, format('P: a recusa de %s mudou alguma coisa', p.quem));
  END LOOP;

  -- L: a sócia lê e o aviso da dona continua; a leitura da dona vale nos dois estabelecimentos dela
  PERFORM pg_temp.confere(pg_temp.painel('dona') = 'P,M,K,N' AND pg_temp.painel('owner') = 'P,M,K,N', 'L: dona ou sócia não viu a mudança no contrato');
  PERFORM pg_temp.confere(pg_temp.como('owner', v_li) IS NOT DISTINCT FROM '', 'L: a sócia não conseguiu marcar');
  PERFORM pg_temp.confere(pg_temp.painel('owner') = 'P,M,N' AND pg_temp.painel('dona') = 'P,M,K,N', 'L: a leitura da sócia apagou o aviso da dona');
  PERFORM pg_temp.confere(pg_temp.painel('dona', 'segunda') = 'P,M,K,N', 'L: a segunda loja da dona não recebeu');
  PERFORM pg_temp.como('dona', v_li);
  PERFORM pg_temp.confere(pg_temp.painel('dona') = 'P,M,N' AND pg_temp.painel('dona', 'segunda') = 'P,M,N', 'L: a leitura não valeu nas duas lojas');
  UPDATE private.brizu_comunicado_leituras SET lido_em = now() - interval '3 days' WHERE user_id = pg_temp.id('dona') RETURNING lido_em INTO v_hora;
  PERFORM pg_temp.confere(pg_temp.como('dona', v_li) IS NOT DISTINCT FROM '', 'L: tocar de novo deu erro');
  PERFORM pg_temp.confere((SELECT lido_em FROM private.brizu_comunicado_leituras WHERE user_id = pg_temp.id('dona')) = v_hora, 'L: tocar de novo mudou a hora');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_comunicado_li(%L, id)::text FROM private.brizu_comunicados WHERE titulo = ''N''',
    pg_temp.id('loja'))) = 'ERRO: comunicado_indisponivel', 'L: "Li" valeu para novidade');
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_comunicado_leituras) = 2, 'L: há leitura a mais ou a menos');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT string_agg(estabelecimentos::text, '';'') FROM public.brizu_comunicado_quem_leu(%L)', v_k))
    LIKE '%Teste 3469 loja%Teste 3469 segunda%', 'L: a plataforma não vê de quais estabelecimentos é quem leu');

  -- V: o público certo recebe
  PERFORM pg_temp.confere(pg_temp.painel('dona_de_outro', 'outra') ~ '^P,(M|OutroPlano|OutroRamo),(M|OutroPlano|OutroRamo),(M|OutroPlano|OutroRamo),K,N$',
    'V: a outra loja viu ' || pg_temp.painel('dona_de_outro', 'outra'));
  -- quem abriu depois de a mudança valer já entrou nas regras novas
  UPDATE private.brizu_comunicados SET comeca_em = now() - interval '1 second' WHERE id = v_k;
  PERFORM pg_temp.confere(pg_temp.painel('dona_de_outro', 'outra') NOT LIKE '%K%', 'V: loja nova recebeu mudança antiga');
  UPDATE private.brizu_comunicados SET comeca_em = now() + interval '1 day' WHERE id = v_k;
  -- quem sai da equipe deixa de ver na hora
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('manager');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.painel('manager') = 'ERRO: forbidden', 'P: quem saiu da equipe continua vendo');
END $$;

-- R
DO $$
DECLARE v_id text; v_antes text; v_p uuid := (SELECT id FROM private.brizu_comunicados WHERE titulo = 'P');
BEGIN
  PERFORM pg_temp.confere(pg_temp.guardar('parada', 'Outro texto', _id => v_p) = 'ERRO: rascunho_inexistente', 'R: publicado mudou de texto');
  PERFORM pg_temp.confere(pg_temp.publicar(v_p::text) = 'ERRO: rascunho_inexistente', 'R: publicou duas vezes');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT public.brizu_comunicado_apagar_rascunho(%L)::text', v_p)) = 'ERRO: rascunho_inexistente', 'R: apagou publicado');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT public.brizu_comunicado_mudar_fim(%L, %L)::text', v_p, now() + interval '5 days')) IS NOT DISTINCT FROM '', 'R: mudar o fim foi recusado');
  PERFORM pg_temp.confere((SELECT termina_em FROM private.brizu_comunicados WHERE id = v_p) = now() + interval '5 days', 'R: o fim não mudou');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT public.brizu_comunicado_mudar_fim(%L, %L)::text', v_p, now())) = 'ERRO: fim_no_passado', 'R: aceitou fim no passado');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT public.brizu_comunicado_mudar_fim(id, %L)::text FROM private.brizu_comunicados WHERE titulo = ''K''',
    now() + interval '5 days')) = 'ERRO: comunicado_indisponivel', 'R: mudança no contrato ganhou fim');
  v_antes := pg_temp.retrato();
  PERFORM pg_temp.confere(pg_temp.guardar('novidade', 'Com link', _texto => 'Veja em www.exemplo.com') LIKE '%brizu_comunicados_sem_link%', 'R: aceitou link');
  PERFORM pg_temp.confere(pg_temp.guardar('novidade', 'Por e-mail', _email => true) LIKE '%brizu_comunicados_email%', 'R: novidade por e-mail');
  PERFORM pg_temp.confere(pg_temp.guardar('contrato', 'Sem e-mail', _email => false) LIKE '%brizu_comunicados_email%', 'R: contrato sem e-mail');
  PERFORM pg_temp.confere(pg_temp.guardar('manutencao', 'Ao cliente', _cliente => true) LIKE '%brizu_comunicados_cliente%', 'R: manutenção ao cliente');
  PERFORM pg_temp.confere(pg_temp.guardar('manutencao', 'Sem ramo', 'ramo', NULL) LIKE '%brizu_comunicados_alvo%', 'R: ramo vazio');
  PERFORM pg_temp.confere(pg_temp.guardar('manutencao', repeat('x', 81)) LIKE '%titulo_check%', 'R: título com 81');
  PERFORM pg_temp.confere(pg_temp.guardar('manutencao', 'Avisa tarde', _aparece => interval '24 hours 1 second') LIKE '%brizu_comunicados_ordem%', 'R: avisa depois do começo');
  PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'R: uma recusa gravou');
  -- avisar na hora em que começa vale; e a parada que já começou publica com o campo em branco
  PERFORM pg_temp.confere(pg_temp.guardar('manutencao', 'Na hora', 'ramo', 'tattoo', _aparece => interval '24 hours') NOT LIKE 'ERRO:%', 'R: recusou avisar na hora do começo');
  v_id := pg_temp.guardar('parada', 'Em curso', 'ramo', 'tattoo');
  UPDATE private.brizu_comunicados SET comeca_em = now() - interval '10 minutes' WHERE id = v_id::uuid;
  PERFORM pg_temp.confere(pg_temp.publicar(v_id) = '', 'R: parada em curso foi recusada');
  PERFORM pg_temp.confere((SELECT aparece_em FROM private.brizu_comunicados WHERE id = v_id::uuid) = now(), 'R: parada em curso não publicou');
  v_id := (SELECT id FROM private.brizu_comunicados WHERE titulo = 'Rascunho');
  PERFORM pg_temp.confere(pg_temp.super(format('SELECT public.brizu_comunicado_publicar(%L, false)::text', v_id)) = 'ERRO: confirme_sem_oferta', 'R: novidade sem a marca');
  PERFORM pg_temp.super(format('SELECT public.brizu_comunicado_apagar_rascunho(%L)::text', v_id));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_comunicados WHERE id = v_id::uuid), 'R: o rascunho ficou');
  -- a trilha tem cada passo, com quem fez
  PERFORM pg_temp.confere((SELECT count(DISTINCT action) = 5 AND bool_and(actor_id = pg_temp.id('super') AND actor_email IS NOT NULL)
    FROM public.platform_audit_log WHERE action LIKE 'comunicado.%' AND created_at = now()), 'R: a trilha não tem os cinco passos');
END $$;

-- C
DO $$
BEGIN
  PERFORM pg_temp.publicar(pg_temp.guardar('parada', 'SoEquipe'));
  PERFORM pg_temp.publicar(pg_temp.guardar('parada', 'DoSalao', 'ramo', 'salao', _cliente => true));
  PERFORM pg_temp.confere((SELECT string_agg(i->>'titulo', ',') FROM jsonb_array_elements(public.brizu_comunicados_ao_cliente(pg_temp.id('loja'))) i) = 'P', 'C: loja');
  PERFORM pg_temp.confere((SELECT string_agg(i->>'titulo', ',') FROM jsonb_array_elements(public.brizu_comunicados_ao_cliente()) i) = 'P', 'C: sem loja, só a de todos');
  PERFORM pg_temp.confere(jsonb_array_length(public.brizu_comunicados_ao_cliente(pg_temp.id('outra'))) = 2, 'C: o salão não recebeu a dele');
  PERFORM pg_temp.confere(public.brizu_comunicados_ao_cliente(gen_random_uuid()) = '[]'::jsonb, 'C: loja que não existe');
END $$;

-- E: só as pessoas desta prova, porque o banco pode ter outras donas
CREATE FUNCTION pg_temp.fila(_titulo text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(i.nome || ':' || e.estado || coalesce(':' || e.motivo, ''), ',' ORDER BY i.nome)
    FROM private.brizu_comunicado_envios e JOIN private.brizu_comunicados c ON c.id = e.comunicado_id
    JOIN ids i ON i.id = e.user_id WHERE c.titulo = _titulo
$f$;
DO $$
DECLARE v_lista jsonb; v_id text; v_envio uuid; v_k uuid := (SELECT id FROM private.brizu_comunicados WHERE titulo = 'K');
BEGIN
  v_id := pg_temp.guardar('parada', 'Urgente', 'plano', 'trial', _email => true);
  PERFORM pg_temp.publicar(v_id);
  SET LOCAL session_replication_role = replica;
  UPDATE auth.users SET email_confirmed_at = NULL WHERE id = pg_temp.id('dona_de_outro');
  SET LOCAL session_replication_role = origin;
  PERFORM public.brizu_comunicados_a_enviar(0);
  PERFORM pg_temp.confere(pg_temp.fila('K') = 'dona:pendente,owner:pendente', 'E: contrato para ' || coalesce(pg_temp.fila('K'), 'ninguém'));
  PERFORM pg_temp.confere(pg_temp.fila('Urgente') = 'dona:pendente,owner:pendente', 'E: parada para ' || coalesce(pg_temp.fila('Urgente'), 'ninguém'));
  PERFORM pg_temp.confere(pg_temp.fila('N') IS NULL AND pg_temp.fila('M') IS NULL AND pg_temp.fila('Agendado') IS NULL, 'E: foi para a fila o que não vai por e-mail');
  -- quem mais houver no banco sai da frente
  UPDATE private.brizu_comunicado_envios SET estado = 'desistido' WHERE user_id NOT IN (SELECT id FROM ids);

  v_lista := public.brizu_comunicados_a_enviar(3);
  PERFORM pg_temp.confere((SELECT string_agg(i->>'tipo', ',' ORDER BY n) FROM jsonb_array_elements(v_lista) WITH ORDINALITY x(i, n)) = 'parada,parada,contrato', 'E: a parada não saiu na frente');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_lista) i WHERE i->>'destino' NOT LIKE '3469-%@teste.invalid'), 'E: destino errado');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM jsonb_array_elements(v_lista) i
    WHERE i->'fusos' = '["America/Manaus", "America/Sao_Paulo"]'::jsonb), 'E: a dona de duas lojas não recebeu os dois relógios');
  PERFORM pg_temp.confere(jsonb_array_length(public.brizu_comunicados_a_enviar(50)) = 1, 'E: o reservado saiu de novo');
  -- reservado que não saiu não passa na frente de quem ainda não teve a vez
  UPDATE private.brizu_comunicado_envios SET reservado_ate = CASE WHEN user_id = pg_temp.id('dona') THEN now() - interval '1 minute' END
   WHERE comunicado_id = v_id::uuid;
  PERFORM pg_temp.confere(public.brizu_comunicados_a_enviar(1)->0->>'id' = (SELECT e.id::text FROM private.brizu_comunicado_envios e
    WHERE e.comunicado_id = v_id::uuid AND e.user_id = pg_temp.id('owner')), 'E: quem falhou segurou a fila');

  v_envio := (SELECT e.id FROM private.brizu_comunicado_envios e WHERE e.comunicado_id = v_id::uuid AND e.user_id = pg_temp.id('dona'));
  PERFORM pg_temp.confere(public.brizu_registrar_envio_do_comunicado(v_envio, 'tentando', '{"a":1}'), 'E: não deixou tentar');
  PERFORM public.brizu_registrar_envio_do_comunicado(v_envio, 'tentando', '{"a":2}');
  PERFORM pg_temp.confere((SELECT mensagem FROM private.brizu_comunicado_envios WHERE id = v_envio) = '{"a":1}', 'E: a repetição trocou a mensagem');
  PERFORM pg_temp.confere(public.brizu_registrar_envio_do_comunicado(v_envio, 'enviado'), 'E: não registrou o envio');
  PERFORM pg_temp.confere((SELECT mensagem IS NULL AND enviado_em IS NOT NULL FROM private.brizu_comunicado_envios WHERE id = v_envio), 'E: a mensagem ficou guardada');

  -- encerrou no meio: o da sócia, já reservado, não sai
  PERFORM pg_temp.super(format('SELECT public.brizu_comunicado_encerrar(%L)::text', v_id));
  v_envio := (SELECT e.id FROM private.brizu_comunicado_envios e WHERE e.comunicado_id = v_id::uuid AND e.user_id = pg_temp.id('owner'));
  PERFORM pg_temp.confere(NOT public.brizu_registrar_envio_do_comunicado(v_envio, 'tentando', '{}'), 'E: encerrado ainda saiu');
  UPDATE private.brizu_comunicado_envios SET reservado_ate = now() - interval '1 second' WHERE estado = 'pendente';
  -- a sócia sai da sociedade antes de receber
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('owner');
  SET LOCAL session_replication_role = origin;
  v_lista := public.brizu_comunicados_a_enviar(50);
  PERFORM pg_temp.confere(pg_temp.fila('Urgente') = 'dona:enviado,owner:desistido:encerrado', 'E: fila do encerrado: ' || pg_temp.fila('Urgente'));
  PERFORM pg_temp.confere((SELECT count(*) FILTER (WHERE i->'destino' = 'null'::jsonb) = 1 AND count(*) = 2 FROM jsonb_array_elements(v_lista) i), 'E: quem deixou de ser sócia ainda tem destino');
  -- um tentado há 24 horas; o outro nunca tentado, com 6 e depois com 8 dias
  UPDATE private.brizu_comunicado_envios SET reservado_ate = NULL, created_at = now() - interval '6 days',
         primeira_tentativa_em = CASE WHEN user_id = pg_temp.id('dona') THEN now() - interval '24 hours' END
   WHERE comunicado_id = v_k AND estado = 'pendente';
  PERFORM public.brizu_comunicados_a_enviar(0);
  PERFORM pg_temp.confere(pg_temp.fila('K') = 'dona:desistido:prazo,owner:pendente', 'E: prazo de quem já tentou: ' || pg_temp.fila('K'));
  UPDATE private.brizu_comunicado_envios SET created_at = now() - interval '8 days' WHERE comunicado_id = v_k;
  PERFORM public.brizu_comunicados_a_enviar(0);
  PERFORM pg_temp.confere(pg_temp.fila('K') = 'dona:desistido:prazo,owner:desistido:prazo', 'E: repetiu depois do prazo da chave: ' || pg_temp.fila('K'));
END $$;

-- a plataforma vê o alcance: cadastro importado sem dona de verdade não conta
DO $$
DECLARE v_antes jsonb; v_depois jsonb;
BEGIN
  v_antes := pg_temp.super('SELECT public.brizu_comunicado_alcance(''ramo'', ''salao'')::text')::jsonb;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET claim_status = 'claimed' WHERE id = pg_temp.id('importada');
  SET LOCAL session_replication_role = origin;
  v_depois := pg_temp.super('SELECT public.brizu_comunicado_alcance(''ramo'', ''salao'')::text')::jsonb;
  PERFORM pg_temp.confere((v_depois->>'estabelecimentos')::int = (v_antes->>'estabelecimentos')::int + 1
    AND (v_depois->>'emails')::int = (v_antes->>'emails')::int + 1, 'alcance contou cadastro importado');
END $$;

-- P: a posse de verdade, pelo convite. Quem era dona perde o painel e o "Li" na hora; quem recebeu vê
INSERT INTO ids (nome) VALUES ('ex_dona'), ('nova_dona'), ('entregue');
DO $$
DECLARE v_li text; v_antes text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT id, '3469-' || nome || '-' || id || '@teste.invalid', now() FROM ids WHERE nome IN ('ex_dona', 'nova_dona');
  INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, city, ramos, plan, plan_status, claim_status)
  VALUES (pg_temp.id('entregue'), pg_temp.id('ex_dona'), 'Teste 3469 entregue', 'teste-3469-' || pg_temp.id('entregue'), now() + interval '20 days',
          'Prova', ARRAY['barbearia'], 'free', 'active', 'invited');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('entregue'), pg_temp.id('ex_dona'), 'owner');
  SET LOCAL session_replication_role = origin;
  PERFORM private.brizu_recalcular_prontidao(ARRAY[pg_temp.id('entregue')]);
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at) VALUES (pg_temp.id('entregue'), 'prova-3469-posse', 'active', now() + interval '1 day');
  PERFORM pg_temp.confere(pg_temp.painel('ex_dona', 'entregue') NOT LIKE 'ERRO:%', 'P: antes da posse, quem era dona não abria o painel');
  PERFORM pg_temp.confere((SELECT ok FROM public.redeem_shop_claim_invite('prova-3469-posse', pg_temp.id('nova_dona'), ARRAY['barbearia'])), 'P: a posse não valeu');
  SELECT format('SELECT public.brizu_comunicado_li(%L, %L)::text', pg_temp.id('entregue'), id) INTO v_li FROM private.brizu_comunicados WHERE titulo = 'K';
  v_antes := pg_temp.retrato();
  PERFORM pg_temp.confere(pg_temp.painel('ex_dona', 'entregue') = 'ERRO: forbidden', 'P: a ex-dona continua vendo');
  PERFORM pg_temp.confere(pg_temp.como('ex_dona', v_li, 'aal2') = 'ERRO: forbidden', 'P: a ex-dona gravou "Li"');
  PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'P: a recusa da ex-dona mudou alguma coisa');
  PERFORM pg_temp.confere(pg_temp.painel('nova_dona', 'entregue') NOT LIKE 'ERRO:%', 'P: a nova dona não vê');
END $$;

-- D
DO $$
DECLARE v jsonb; v_k uuid := (SELECT id FROM private.brizu_comunicados WHERE titulo = 'K');
BEGIN
  v := public.exportar_dados_do_titular(pg_temp.id('dona'))->'arquivo'->'equipe'->'comunicados_do_brizu';
  PERFORM pg_temp.confere(jsonb_array_length(v) = 2 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v) i WHERE i->>'titulo' = 'K' AND i->>'lido_em' IS NOT NULL)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(v) i WHERE i->>'titulo' = 'Urgente' AND i->>'email_enviado_em' IS NOT NULL), 'D: a cópia do titular veio ' || coalesce(v::text, 'sem a seção'));
  PERFORM pg_temp.confere(public.exportar_dados_do_titular(pg_temp.id('cliente'))->'arquivo'->'equipe'->'comunicados_do_brizu' = '[]'::jsonb, 'D: cliente recebeu aviso alheio');

  -- prazo: a leitura só vence 5 anos depois de encerrado
  UPDATE private.brizu_comunicado_leituras SET lido_em = now() - interval '9 years';
  UPDATE private.brizu_comunicado_envios SET created_at = now() - interval '181 days', estado = 'pendente' WHERE user_id = pg_temp.id('dona');
  v := private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(v->'falhas' = '{}'::jsonb, 'D: o descarte falhou ' || (v->'falhas')::text);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_envios WHERE user_id = pg_temp.id('dona')), 'D: envio vencido ficou');
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_comunicado_leituras WHERE comunicado_id = v_k) = 2, 'D: apagou leitura de comunicado no ar');
  UPDATE private.brizu_comunicados SET encerrado_em = now() - interval '5 years 1 day' WHERE id = v_k;
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_leituras WHERE comunicado_id = v_k), 'D: leitura vencida ficou');

  -- a conta sai: leitura e envio saem juntos, o comunicado fica
  INSERT INTO private.brizu_comunicado_leituras (comunicado_id, user_id) VALUES (v_k, pg_temp.id('ex_membro'));
  INSERT INTO private.brizu_comunicado_envios (comunicado_id, user_id) VALUES (v_k, pg_temp.id('ex_membro'));
  DELETE FROM auth.users WHERE id = pg_temp.id('ex_membro');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_leituras WHERE user_id = pg_temp.id('ex_membro'))
    AND NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_envios WHERE user_id = pg_temp.id('ex_membro'))
    AND EXISTS (SELECT 1 FROM private.brizu_comunicados WHERE id = v_k), 'D: a conta saiu e deixou rastro');
END $$;

-- Permissões: visitante não executa nada; quem está na conta não alcança o que é do servidor, nem as tabelas
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid, p.proname, n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.proname ~ '^brizu_(comunicado|registrar_envio_do_comunicado)' LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f.oid, 'EXECUTE'), 'visitante executa ' || f.proname);
    PERFORM pg_temp.confere(has_function_privilege('authenticated', f.oid, 'EXECUTE')
      = (f.nspname = 'public' AND f.proname NOT IN ('brizu_comunicados_ao_cliente', 'brizu_comunicados_a_enviar', 'brizu_registrar_envio_do_comunicado')),
      'permissão errada em ' || f.proname);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'private.brizu_comunicados', 'SELECT')
    AND NOT has_table_privilege('service_role', 'private.brizu_comunicado_leituras', 'INSERT')
    AND NOT has_table_privilege('service_role', 'private.brizu_comunicado_envios', 'SELECT'), 'tabela aberta');
END $$;

ROLLBACK;
