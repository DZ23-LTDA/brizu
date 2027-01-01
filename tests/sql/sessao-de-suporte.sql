-- Item 1.165 (20261124003453): a sessão aberta pela equipe do Brizu na conta de outra pessoa. O que ela alcança,
-- o que é recusado, quando acaba, e a sessão comum sem nenhuma barreira nova.
-- O Auth de verdade (link, session_id, renovação, troca de senha) é provado por scripts/db/prova-suporte-no-auth.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

CREATE TEMP TABLE s425 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO s425 (chave) VALUES ('equipe'), ('equipe_s'), ('dona'), ('dona_s'), ('dona_antiga_s'), ('cliente'),
  ('colega'), ('loja_a'), ('loja_b'), ('ficha_a'), ('ficha_b'), ('ficha_dela'), ('prof'), ('serv'), ('horario'), ('pedido'), ('estranha_s'), ('espera_a'), ('espera_b');
GRANT SELECT ON s425 TO anon, authenticated, service_role;
CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS 'SELECT id FROM s425 WHERE chave = _c';

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, encrypted_password, last_sign_in_at, created_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', chave || '.s425@prova.invalid',
       now(), 'resumo-antigo', now() - interval '3 days', now() - interval '30 days'
  FROM s425 WHERE chave IN ('equipe', 'dona', 'cliente', 'colega');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2'),
       (pg_temp.id('dona_s'), pg_temp.id('dona'), now(), now(), 'aal2'),
       (pg_temp.id('dona_antiga_s'), pg_temp.id('dona'), now() - interval '1 day', now(), 'aal1');
-- a dona usa o segundo fator (003414): a sessão dela passou por ele, e a do suporte entra sem pedir o dela
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES (gen_random_uuid(), pg_temp.id('dona'), 'totp', 'verified', now(), now());
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (ramos, id, name, slug, owner_id)
VALUES (ARRAY['barbearia'], pg_temp.id('loja_a'), 'Prova A', 'prova-s425-a', pg_temp.id('dona')),
       (ARRAY['barbearia'], pg_temp.id('loja_b'), 'Prova B', 'prova-s425-b', pg_temp.id('dona'));
INSERT INTO public.shop_members (shop_id, user_id, role)
VALUES (pg_temp.id('loja_a'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja_b'), pg_temp.id('dona'), 'owner')
ON CONFLICT DO NOTHING;
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id('ficha_a'), pg_temp.id('loja_a'), 'Ficha A', '11900000421'),
       (pg_temp.id('ficha_b'), pg_temp.id('loja_b'), 'Ficha B', '11900000422');
INSERT INTO public.barber_waiting_list (id, shop_id, client_id, window_start, window_end, notes)
VALUES (pg_temp.id('espera_a'), pg_temp.id('loja_a'), pg_temp.id('ficha_a'), now(), now() + interval '1 day', 'alergia'),
       (pg_temp.id('espera_b'), pg_temp.id('loja_b'), pg_temp.id('ficha_b'), now(), now() + interval '1 day', 'alergia');
INSERT INTO public.professionals (shop_id, user_id, name, active)
VALUES (pg_temp.id('loja_a'), pg_temp.id('dona'), 'Atende A', true), (pg_temp.id('loja_b'), pg_temp.id('dona'), 'Atende B', true);
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
VALUES (pg_temp.id('loja_a'), pg_temp.id('ficha_a'), 'procedure', 'prova', '1', 'accepted', now());

CREATE FUNCTION pg_temp.falha(_o text) RETURNS void LANGUAGE plpgsql AS
  $f$ BEGIN RAISE EXCEPTION 'FALHOU: %', _o; END $f$;
CREATE FUNCTION pg_temp.confere(_o text, _certo boolean) RETURNS void LANGUAGE plpgsql AS
  $f$ BEGIN IF _certo IS NOT TRUE THEN PERFORM pg_temp.falha(_o); END IF; END $f$;
-- roda como a sessão pedida, pelo gancho da API, e devolve o valor ou o código do erro; sem caminho, não passa pelo
-- gancho, como o Realtime e o Storage
CREATE FUNCTION pg_temp.como(_sessao uuid, _sub uuid, _caminho text, _metodo text, _sql text, _amr jsonb DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', _sub, 'session_id', _sessao, 'amr', _amr)::text, true);
  PERFORM set_config('request.path', coalesce(_caminho, ''), true), set_config('request.method', coalesce(_metodo, ''), true);
  SET LOCAL ROLE authenticated;
  BEGIN
    IF _caminho IS NOT NULL THEN PERFORM public.brizu_barrar_sessao_revogada(); END IF;
    EXECUTE _sql INTO r;
  EXCEPTION WHEN OTHERS THEN
    r := 'erro ' || SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $f$;
CREATE FUNCTION pg_temp.recusa(_o text, _sql text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%' || _quer || '%' THEN RETURN; END IF;
    PERFORM pg_temp.falha(_o || ': erro inesperado ' || SQLERRM);
  END;
  PERFORM pg_temp.falha(_o || ': passou');
END $f$;

-- 1) A entrada só abre com as três travas no lugar
ALTER ROLE authenticator RESET pgrst.db_pre_request;
SELECT pg_temp.recusa('gancho desligado', format('SELECT public.brizu_suporte_preparar(%L,%L,%L,%L,%L)',
  pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja_a'), 'prova'), 'suporte_sem_trava');
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
ALTER TABLE auth.mfa_factors DISABLE TRIGGER aa_brizu_guarda_segundo_fator;
SELECT pg_temp.confere('sem a trava do segundo fator a entrada fica fechada', NOT private.brizu_suporte_protegido());
ALTER TABLE auth.mfa_factors ENABLE TRIGGER aa_brizu_guarda_segundo_fator;
ALTER TABLE auth.identities DISABLE TRIGGER aa_brizu_guarda_identidade;
SELECT pg_temp.confere('sem a trava da identidade a entrada fica fechada', NOT private.brizu_suporte_protegido());
ALTER TABLE auth.identities ENABLE TRIGGER aa_brizu_guarda_identidade;
ALTER TABLE auth.users DISABLE TRIGGER aa_brizu_guarda_credencial;
SELECT pg_temp.confere('sem a trava da senha a entrada fica fechada', NOT private.brizu_suporte_protegido());
ALTER TABLE auth.users ENABLE TRIGGER aa_brizu_guarda_credencial;
-- o que a 20261124003514 fecha: se a leitura reabrir, ninguém abre suporte
GRANT SELECT (notes) ON public.barber_waiting_list TO authenticated;
SELECT pg_temp.confere('com a observação da fila aberta a entrada fica fechada', NOT private.brizu_suporte_protegido());
REVOKE SELECT (notes) ON public.barber_waiting_list FROM authenticated;
SELECT pg_temp.confere('com tudo no lugar a entrada abre', private.brizu_suporte_protegido());

-- 2) Quem pode entrar, e em quem
CREATE FUNCTION pg_temp.preparar(_ator text, _sessao text, _usuario text, _loja text) RETURNS text LANGUAGE sql AS $f$
  SELECT format('SELECT public.brizu_suporte_preparar(%L,%L,%L,%L,%L)',
    pg_temp.id(_ator), pg_temp.id(_sessao), pg_temp.id(_usuario), pg_temp.id(_loja), 'prova') $f$;
SELECT pg_temp.recusa('ATAQUE: quem não é da plataforma', pg_temp.preparar('colega', 'equipe_s', 'dona', 'loja_a'), 'suporte_sem_papel');
SELECT pg_temp.recusa('ATAQUE: sessão que não é de quem pede', pg_temp.preparar('equipe', 'dona_s', 'dona', 'loja_a'), 'suporte_sem_papel');
UPDATE auth.sessions SET aal = 'aal1' WHERE id = pg_temp.id('equipe_s');
SELECT pg_temp.recusa('ATAQUE: sem o segundo fator', pg_temp.preparar('equipe', 'equipe_s', 'dona', 'loja_a'), 'suporte_sem_papel');
UPDATE auth.sessions SET aal = 'aal2' WHERE id = pg_temp.id('equipe_s');
SELECT pg_temp.recusa('a própria conta', pg_temp.preparar('equipe', 'equipe_s', 'equipe', NULL), 'suporte_conta_da_plataforma');
SELECT pg_temp.recusa('quem é da equipe exige o estabelecimento', pg_temp.preparar('equipe', 'equipe_s', 'dona', NULL), 'suporte_escolha_a_loja');
SELECT pg_temp.recusa('estabelecimento de outra pessoa', pg_temp.preparar('equipe', 'equipe_s', 'cliente', 'loja_a'), 'suporte_loja_de_outra_pessoa');
UPDATE auth.users SET banned_until = now() + interval '1 hour' WHERE id = pg_temp.id('cliente');
SELECT pg_temp.recusa('conta bloqueada', pg_temp.preparar('equipe', 'equipe_s', 'cliente', NULL), 'suporte_conta_indisponivel');
UPDATE auth.users SET banned_until = NULL, email_confirmed_at = NULL WHERE id = pg_temp.id('cliente');
SELECT pg_temp.recusa('e-mail não confirmado', pg_temp.preparar('equipe', 'equipe_s', 'cliente', NULL), 'suporte_conta_indisponivel');

-- 3) Abre e liga
CREATE TEMP TABLE aberta AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'),
                                        pg_temp.id('loja_a'), 'horário não salva') ->> 'id')::uuid AS id,
         gen_random_uuid() AS sessao;
SELECT pg_temp.recusa('uma por vez', pg_temp.preparar('equipe', 'equipe_s', 'dona', 'loja_a'), 'suporte_ja_aberto');
SELECT pg_temp.recusa('ATAQUE: ligar a uma sessão antiga da própria pessoa', format('SELECT public.brizu_suporte_ligar(%L,%L)',
  (SELECT id FROM aberta), pg_temp.id('dona_antiga_s')), 'suporte_nao_ligou');
SELECT pg_temp.recusa('ATAQUE: ligar à sessão de outra conta', format('SELECT public.brizu_suporte_ligar(%L,%L)',
  (SELECT id FROM aberta), pg_temp.id('equipe_s')), 'suporte_nao_ligou');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
SELECT sessao, pg_temp.id('dona'), now(), now(), 'aal1' FROM aberta;
-- no mesmo momento, alguém entra na conta da dona em outro aparelho
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('estranha_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT pg_temp.confere('o Auth pôs na fila os dois avisos de aparelho novo', (SELECT count(*) FROM private.brizu_avisos_por_email a
  WHERE a.tipo = 'conta.entrada_nova' AND a.user_id = pg_temp.id('dona')
    AND a.dados ->> 'sessao' IN ((SELECT sessao::text FROM aberta), pg_temp.id('estranha_s')::text)) = 2);
SELECT pg_temp.confere('ATAQUE: antes de ligada, a sessão deve o segundo fator', pg_temp.como(sessao, pg_temp.id('dona'), NULL, NULL,
  'SELECT public.brizu_estado_da_sessao()') = 'falta_fator') FROM aberta;
SELECT pg_temp.confere('vale 30 minutos', public.brizu_suporte_ligar(id, sessao) = now() + interval '30 minutes') FROM aberta;
SELECT pg_temp.confere('ATAQUE: o suporte não conta como sessão conferida pela pessoa', NOT EXISTS (
  SELECT 1 FROM private.brizu_sessao_confirmada c WHERE c.user_id = pg_temp.id('dona')));
SELECT pg_temp.confere('um e-mail só: o do suporte', NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email a
  WHERE a.tipo = 'conta.entrada_nova' AND a.dados ->> 'sessao' = (SELECT sessao::text FROM aberta)));
SELECT pg_temp.confere('ATAQUE: a entrada estranha do mesmo momento continua avisada', EXISTS (SELECT 1 FROM private.brizu_avisos_por_email a
  WHERE a.user_id = pg_temp.id('dona') AND a.tipo = 'conta.entrada_nova' AND a.dados ->> 'sessao' = pg_temp.id('estranha_s')::text));
SELECT pg_temp.confere('ficou na auditoria com quem abriu e o motivo', EXISTS (
  SELECT 1 FROM public.platform_audit_log l WHERE l.action = 'support.session_opened' AND l.actor_id = pg_temp.id('equipe')
     AND l.target_user_id = pg_temp.id('dona') AND l.target_shop_id = pg_temp.id('loja_a') AND l.reason = 'horário não salva'));

-- o último acesso mostrado é o da pessoa, não o do suporte, e uma segunda entrada não herda o da primeira
UPDATE auth.users SET last_sign_in_at = now() + interval '3 seconds' WHERE id = pg_temp.id('dona');
SELECT pg_temp.confere('o acesso do suporte não conta como da pessoa',
         a.ultimo_acesso IS NOT DISTINCT FROM s.ultimo_acesso_antes
         AND private.brizu_acesso_da_pessoa(s.user_id, now() + interval '3 seconds') IS NOT DISTINCT FROM s.ultimo_acesso_antes
         AND private.brizu_acesso_da_pessoa(s.user_id, now() + interval '1 hour') = now() + interval '1 hour')
  FROM private.brizu_sessoes_de_suporte s JOIN public.brizu_acessos_sem_o_suporte() a ON a.user_id = s.user_id
 WHERE s.id = (SELECT id FROM aberta);
SELECT pg_temp.confere('só a conta em que o suporte entrou', (SELECT count(*) FROM public.brizu_acessos_sem_o_suporte()
  WHERE user_id IN (pg_temp.id('dona'), pg_temp.id('equipe'), pg_temp.id('colega'), pg_temp.id('cliente'))) = 1);

-- 4) O que a sessão de suporte vê e faz; a da dona, ao lado, igual a antes
DO $$
DECLARE
  s uuid := (SELECT sessao FROM aberta);
  d uuid := pg_temp.id('dona');
  ds uuid := pg_temp.id('dona_s');
  conta constant text := 'SELECT count(*) FROM public.clients WHERE id IN (pg_temp.id(''ficha_a''), pg_temp.id(''ficha_b''))';
  exportar constant text := 'SELECT public.brizu_exportar_clientes(pg_temp.id(''loja_a''), false) ->> ''quantidade''';
  agora constant jsonb := jsonb_build_array(jsonb_build_object('method', 'otp', 'timestamp', floor(extract(epoch FROM clock_timestamp()))));
  plano constant text := 'SELECT (SELECT count(*) FROM public.dz23_plan_state(pg_temp.id(''loja_a''))) || '' e '' ||
    (SELECT count(*) FROM public.dz23_plan_state(pg_temp.id(''loja_b'')))';
  nome text;
  porta record;
BEGIN
  PERFORM pg_temp.confere('estado: suporte', pg_temp.como(s, d, '/rpc/brizu_estado_da_sessao', 'POST', 'SELECT public.brizu_estado_da_sessao()') = 'suporte');
  PERFORM pg_temp.confere('estado: a dona segue viva', pg_temp.como(ds, d, '/rpc/brizu_estado_da_sessao', 'POST', 'SELECT public.brizu_estado_da_sessao()') = 'viva');
  PERFORM pg_temp.confere('a faixa sabe o estabelecimento', pg_temp.como(s, d, '/rpc/brizu_suporte_situacao', 'POST', 'SELECT loja FROM public.brizu_suporte_situacao()') = 'Prova A');
  PERFORM pg_temp.confere('ATAQUE: só o estabelecimento escolhido', pg_temp.como(s, d, '/clients', 'GET', conta) = '1');
  PERFORM pg_temp.confere('a dona vê os dois', pg_temp.como(ds, d, '/clients', 'GET', conta) = '2');
  PERFORM pg_temp.confere('ATAQUE: o outro estabelecimento some', pg_temp.como(s, d, '/shops', 'GET',
    'SELECT string_agg(name, '','') FROM public.shops WHERE owner_id = auth.uid()') = 'Prova A');
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('ATAQUE: o cadastro de profissional no outro estabelecimento', pg_temp.como(s, d, '/rpc/my_professional_records', 'POST',
    'SELECT string_agg(name, '','') FROM public.my_professional_records()') = 'Atende A');
  PERFORM pg_temp.confere('a dona vê os dois cadastros', pg_temp.como(ds, d, '/rpc/my_professional_records', 'POST',
    'SELECT string_agg(name, '','' ORDER BY name) FROM public.my_professional_records()') = 'Atende A,Atende B');
  -- a situação do plano responde a tudo para a manutenção do banco: aqui a conexão é a da API
  SET SESSION AUTHORIZATION authenticator;
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('ATAQUE: a situação do plano do outro estabelecimento', pg_temp.como(s, d, '/rpc/dz23_plan_state', 'POST', plano) = '1 e 0');
  PERFORM pg_temp.confere('a dona vê os dois planos', pg_temp.como(ds, d, '/rpc/dz23_plan_state', 'POST', plano) = '1 e 1');
  RESET SESSION AUTHORIZATION;
  FOREACH nome IN ARRAY ARRAY['is_shop_member', 'is_shop_owner', 'is_shop_manager', 'is_shop_staff',
                              'is_shop_primary_owner', 'brizu_dona_da_loja'] LOOP
    -- como num pedido em conexão nova: nenhuma marca de antes. Nulo não serve: "IF NOT is_shop_owner(...)" deixaria passar
    PERFORM set_config('brizu.sem_suporte', '', true);
    PERFORM pg_temp.confere('ATAQUE: ' || nome || ' no outro estabelecimento', pg_temp.como(s, d, '/rpc/' || nome, 'POST',
      format('SELECT public.%I(pg_temp.id(''loja_b''), auth.uid())', nome)) = 'false');
    PERFORM pg_temp.confere(nome || ' no escolhido', pg_temp.como(s, d, '/rpc/' || nome, 'POST',
      format('SELECT public.%I(pg_temp.id(''loja_a''), auth.uid())', nome)) = 'true');
    PERFORM pg_temp.confere(nome || ': a dona segue mandando nos dois', pg_temp.como(ds, d, '/rpc/' || nome, 'POST',
      format('SELECT public.%I(pg_temp.id(''loja_b''), auth.uid())', nome)) = 'true');
  END LOOP;
  PERFORM pg_temp.confere('ATAQUE: ficha de saúde', pg_temp.como(s, d, '/client_consents', 'GET',
    'SELECT count(*) FROM public.client_consents WHERE client_id = pg_temp.id(''ficha_a'')') = '0');
  PERFORM pg_temp.confere('a dona vê o consentimento', pg_temp.como(ds, d, '/client_consents', 'GET',
    'SELECT count(*) FROM public.client_consents WHERE client_id = pg_temp.id(''ficha_a'')') = '1');

  -- a porta que nasce fora da lista é recusada
  FOR porta IN SELECT * FROM (VALUES
      ('/rpc/dz23_close_comanda', 'POST'), ('/rpc/brizu_cancelar_e_devolver', 'POST'), ('/rpc/brizu_salvar_ficha', 'POST'),
      ('/rpc/brizu_dominios_da_loja', 'POST'), ('/rpc/brizu_dominio_cadastrar', 'POST'), ('/rpc/brizu_dominio_remover', 'POST'),
      ('/rpc/brizu_resumo_das_unidades', 'POST'), ('/rpc/brizu_salvar_horario_do_profissional', 'POST'), ('/rpc/brizu_salvar_dia_especial', 'POST'),
      ('/rpc/brizu_vender_pacote', 'POST'), ('/rpc/brizu_passar_o_caixa', 'POST'), ('/rpc/brizu_contar_caixa', 'POST'),
      ('/rpc/graphql', 'POST'), ('/rpc/porta_que_ainda_nao_existe', 'POST'), ('/rpc/porta_que_ainda_nao_existe', 'GET'),
      ('/shop_members', 'DELETE'), ('/services', 'DELETE'), ('/shops', 'PATCH'), ('/clients', 'POST'), ('/shop_secrets', 'PATCH'), ('/', 'GET'),
      ('/rpc/has_role/x', 'POST'), ('/rpc/%68as_role', 'POST'), ('', 'POST')) v (caminho, metodo)
  LOOP
    PERFORM pg_temp.confere(format('ATAQUE: %s %s', porta.metodo, porta.caminho),
      pg_temp.como(s, d, porta.caminho, porta.metodo, 'SELECT 1') = 'erro PT403 suporte_nao_pode');
    PERFORM pg_temp.confere(format('sessão comum: %s %s', porta.metodo, porta.caminho),
      pg_temp.como(ds, d, porta.caminho, porta.metodo, 'SELECT 1') = '1');
  END LOOP;
  -- a observação da fila (20261124003514): o suporte vê quem espera, não o que foi escrito sobre a pessoa
  PERFORM pg_temp.confere('ATAQUE: observação da fila pela tabela', pg_temp.como(s, d, '/barber_waiting_list', 'GET',
    'SELECT notes FROM public.barber_waiting_list WHERE id = pg_temp.id(''espera_a'')') LIKE 'erro 42501 %');
  PERFORM pg_temp.confere('ATAQUE: observação da fila pela visão', pg_temp.como(s, d, '/fila_de_espera', 'GET',
    'SELECT count(*) || ''/'' || count(notes) FROM public.fila_de_espera WHERE id IN (pg_temp.id(''espera_a''), pg_temp.id(''espera_b''))') = '1/0');
  PERFORM pg_temp.confere('ATAQUE: adivinhar a observação pelo filtro', pg_temp.como(s, d, '/fila_de_espera', 'GET',
    'SELECT count(*) FROM public.fila_de_espera WHERE notes ILIKE ''%alergia%''') = '0');
  PERFORM pg_temp.confere('a dona lê a observação', pg_temp.como(ds, d, '/fila_de_espera', 'GET',
    'SELECT count(*) || ''/'' || count(notes) FROM public.fila_de_espera WHERE id IN (pg_temp.id(''espera_a''), pg_temp.id(''espera_b''))') = '2/2');
  -- exportar clientes: o login do suporte é de agora, e mesmo assim não vale como o da pessoa
  PERFORM pg_temp.confere('ATAQUE: exportar clientes pela tela', pg_temp.como(s, d, '/rpc/brizu_exportar_clientes', 'POST', exportar, agora)
    = 'erro PT403 suporte_nao_pode');
  PERFORM pg_temp.confere('ATAQUE: exportar clientes chamando a função por dentro',
    pg_temp.como(s, d, '/clients', 'GET', exportar, agora) = 'erro P0001 LOGIN_RECENTE_NECESSARIO');
  PERFORM pg_temp.confere('a dona, com login de agora, exporta',
    pg_temp.como(ds, d, '/rpc/brizu_exportar_clientes', 'POST', exportar, agora) = '1');
  -- a confirmação extra da nota fiscal, das chaves e dos convites: o mesmo login de agora vale para a dona, não para o suporte
  PERFORM pg_temp.confere('ATAQUE: confirmação extra com o login do suporte',
    pg_temp.como(s, d, '/clients', 'GET', 'SELECT public.brizu_confirmacao_recente()', agora) = 'false');
  PERFORM pg_temp.confere('a dona, com login de agora, confirma',
    pg_temp.como(ds, d, '/rpc/brizu_confirmacao_recente', 'POST', 'SELECT public.brizu_confirmacao_recente()', agora) = 'true');
  PERFORM pg_temp.confere('configuração passa', pg_temp.como(s, d, '/services', 'PATCH', 'SELECT 1') = '1');
END $$;

-- o caixa e os turnos (20261124003539 e 20261124003574): o suporte lê os números, nunca o que a equipe escreveu, e não conta,
-- não confere, não passa nem fecha
INSERT INTO s425 (chave) VALUES ('caixa_a'), ('caixa_b');
INSERT INTO public.cash_register_sessions (id, shop_id, opened_by, opened_at, opening_amount_cents, status, closed_by, closed_at,
                                           closing_amount_cents, expected_amount_cents, difference_cents, notes)
SELECT pg_temp.id(x.caixa), pg_temp.id(x.loja), pg_temp.id('dona'), now() - interval '2 hours', 1000, 'closed', pg_temp.id('dona'),
       now() - interval '1 hour', 500, 1000, -500, 'faltou por causa da Maria'
  FROM (VALUES ('caixa_a', 'loja_a'), ('caixa_b', 'loja_b')) x (caixa, loja);
INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents, explicacao)
VALUES (pg_temp.id('caixa_a'), 'passagem', pg_temp.id('dona'), 500, 1000, 'a Maria pegou emprestado');
INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, reason, created_by)
SELECT pg_temp.id(x.loja), pg_temp.id(x.caixa), 'sangria', 300, 'adiantamento da Maria', pg_temp.id('dona')
  FROM (VALUES ('caixa_a', 'loja_a'), ('caixa_b', 'loja_b')) x (caixa, loja);
DO $$
DECLARE
  s uuid := (SELECT sessao FROM aberta);
  d uuid := pg_temp.id('dona');
  ds uuid := pg_temp.id('dona_s');
  n text;
  v_numeros constant text := 'SELECT string_agg(difference_cents::text, '','') FROM public.cash_register_sessions '
                             || 'WHERE id IN (pg_temp.id(''caixa_a''), pg_temp.id(''caixa_b''))';
  v_textos constant text := 'SELECT coalesce(t ->> ''explicacao'', ''vazio'') || ''/'' || coalesce(t ->> ''observacao'', ''vazio'') || ''/'' || '
                            || 'coalesce((SELECT string_agg(m.value, '','') FROM jsonb_each_text(t -> ''motivos'') m), ''vazio'') '
                            || 'FROM jsonb_array_elements(public.brizu_turnos_do_caixa(pg_temp.id(''loja_a'')) -> ''turnos'') t '
                            || 'WHERE t ->> ''id'' = pg_temp.id(''caixa_a'')::text';
  v_lidos constant text := 'a Maria pegou emprestado/faltou por causa da Maria/adiantamento da Maria';
  v_sangrias constant text := 'SELECT string_agg(kind || '':'' || amount_cents, '','') FROM public.cash_movements '
                              || 'WHERE session_id IN (pg_temp.id(''caixa_a''), pg_temp.id(''caixa_b''))';
BEGIN
  -- como num pedido em conexão nova: nenhuma marca de antes
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('o suporte lê as sangrias, só do escolhido', pg_temp.como(s, d, '/cash_movements', 'GET', v_sangrias) = 'sangria:300');
  PERFORM pg_temp.confere('a dona lê as sangrias dos dois', pg_temp.como(ds, d, '/cash_movements', 'GET', v_sangrias) = 'sangria:300,sangria:300');
  FOREACH n IN ARRAY ARRAY['SELECT max(reason) FROM public.cash_movements', 'SELECT to_jsonb(m)::text FROM (SELECT * FROM public.cash_movements LIMIT 1) m',
                           'SELECT count(*) FROM public.cash_movements WHERE reason ILIKE ''%Maria%'''] LOOP
    PERFORM set_config('brizu.sem_suporte', '', true);
    PERFORM pg_temp.confere('ATAQUE: o motivo pela tabela: ' || n, pg_temp.como(s, d, '/cash_movements', 'GET', n) LIKE 'erro 42501 %');
  END LOOP;
  PERFORM pg_temp.confere('o suporte lê os números, só do escolhido', pg_temp.como(s, d, '/cash_register_sessions', 'GET', v_numeros) = '-500');
  PERFORM pg_temp.confere('a dona lê os números dos dois', pg_temp.como(ds, d, '/cash_register_sessions', 'GET', v_numeros) = '-500,-500');
  FOREACH n IN ARRAY ARRAY['SELECT max(notes) FROM public.cash_register_sessions',
                           'SELECT to_jsonb(c)::text FROM (SELECT * FROM public.cash_register_sessions LIMIT 1) c',
                           'SELECT count(*) FROM public.cash_register_sessions WHERE notes ILIKE ''%Maria%'''] LOOP
    PERFORM pg_temp.confere('ATAQUE: a observação pela tabela: ' || n, pg_temp.como(s, d, '/cash_register_sessions', 'GET', n) LIKE 'erro 42501 %');
  END LOOP;
  PERFORM pg_temp.confere('ATAQUE: as contagens pela tabela',
    pg_temp.como(s, d, '/cash_movements', 'GET', 'SELECT count(*) FROM private.brizu_contagens_do_caixa') LIKE 'erro 42501 %');
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('ATAQUE: os textos pelos turnos', pg_temp.como(s, d, '/rpc/brizu_turnos_do_caixa', 'POST', v_textos) = 'vazio/vazio/vazio');
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('ATAQUE: os textos pelos turnos, sem o gancho', pg_temp.como(s, d, NULL, NULL, v_textos) = 'vazio/vazio/vazio');
  PERFORM pg_temp.confere('ATAQUE: os turnos do outro estabelecimento', pg_temp.como(s, d, '/rpc/brizu_turnos_do_caixa', 'POST',
    'SELECT public.brizu_turnos_do_caixa(pg_temp.id(''loja_b''))::text') = 'erro 42501 forbidden');
  PERFORM pg_temp.confere('a dona lê os três textos', pg_temp.como(ds, d, '/rpc/brizu_turnos_do_caixa', 'POST', v_textos) = v_lidos);
  FOREACH n IN ARRAY ARRAY['brizu_abrir_caixa', 'brizu_movimentar_caixa', 'brizu_contar_caixa', 'brizu_conferir_o_caixa', 'brizu_passar_o_caixa',
                           'dz23_close_cash_session', 'brizu_gorjetas_do_caixa'] LOOP
    PERFORM pg_temp.confere('a função existe: ' || n, EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = n));
    PERFORM pg_temp.confere('ATAQUE: o suporte chama ' || n, pg_temp.como(s, d, '/rpc/' || n, 'POST', 'SELECT 1') = 'erro PT403 suporte_nao_pode');
    PERFORM pg_temp.confere('a dona chama ' || n, pg_temp.como(ds, d, '/rpc/' || n, 'POST', 'SELECT 1') = '1');
  END LOOP;
  -- contraprova: sem o trecho, o suporte lê os três
  BEGIN
    EXECUTE replace(pg_get_functiondef('public.brizu_turnos_do_caixa(uuid)'::regprocedure), ' AND NOT (SELECT private.brizu_em_suporte())', '');
    RAISE EXCEPTION 'desfaz %', pg_temp.como(s, d, '/rpc/brizu_turnos_do_caixa', 'POST', v_textos);
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere('contraprova dos turnos: ' || SQLERRM, SQLERRM = 'desfaz ' || v_lidos);
  END;
END $$;

-- a ficha do cliente, no estabelecimento ESCOLHIDO. Primeira camada: o gancho. As da ficha e do registro pelo
-- nome, e mais toda função aberta ao app que toque numa tabela de saúde
CREATE FUNCTION pg_temp.portas_de_saude() RETURNS SETOF text LANGUAGE sql AS $f$
  SELECT unnest(ARRAY['brizu_ficha_ler', 'brizu_ficha_gravar', 'brizu_ficha_sinais', 'brizu_ficha_config_ler',
                      'brizu_ficha_config_gravar', 'brizu_registro_ler', 'brizu_registro_gravar', 'brizu_salvar_ficha'])
  UNION
  SELECT p.proname FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
     AND p.prosrc ~ ('\m(brizu_ficha_papel|' || array_to_string(private.brizu_suporte_portas('saude'), '|') || ')\M')
$f$;
DO $$
DECLARE
  s uuid := (SELECT sessao FROM aberta);
  d uuid := pg_temp.id('dona');
  n text;
  v_abertas text;
  v_def text := pg_get_functiondef('private.brizu_suporte_portas(text)'::regprocedure);
BEGIN
  FOR n IN SELECT pg_temp.portas_de_saude() LOOP
    PERFORM pg_temp.confere('ATAQUE: o suporte chama ' || n,
      pg_temp.como(s, d, '/rpc/' || n, 'POST', 'SELECT 1') = 'erro PT403 suporte_nao_pode');
  END LOOP;
  -- contraprova: com as portas na lista, a mesma chamada passa. É a lista que as fecha
  BEGIN
    EXECUTE replace(v_def, '''has_role'',', '''has_role'', ''brizu_ficha_ler'', ''brizu_registro_ler'',');
    SELECT string_agg(pg_temp.como(s, d, '/rpc/' || q, 'POST', 'SELECT 1'), ',') INTO v_abertas
      FROM unnest(ARRAY['brizu_ficha_ler', 'brizu_registro_ler']) q;
    RAISE EXCEPTION 'desfaz %', v_abertas;
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere('contraprova da lista: ' || SQLERRM, SQLERRM = 'desfaz 1,1');
  END;
  PERFORM pg_temp.confere('ATAQUE: a lista voltou a fechar',
    pg_temp.como(s, d, '/rpc/brizu_ficha_ler', 'POST', 'SELECT 1') = 'erro PT403 suporte_nao_pode');
END $$;

-- segunda camada: sem o gancho (caminho nulo), a ficha continua fechada, porque quem decide o papel recusa
DO $$
DECLARE
  s uuid := (SELECT sessao FROM aberta);
  d uuid := pg_temp.id('dona');
  ds uuid := pg_temp.id('dona_s');
  f record;
  v_ler constant text := 'SELECT public.brizu_ficha_ler(pg_temp.id(''ficha_a'')) ->> ''ok''';
  v_registro constant text := 'SELECT public.brizu_registro_ler(pg_temp.id(''ficha_a'')) ->> ''ok''';
BEGIN
  PERFORM pg_temp.confere('existe quem decide o papel na ficha', EXISTS (
    SELECT 1 FROM pg_proc WHERE pronamespace = 'private'::regnamespace AND proname = 'brizu_ficha_papel'));
  PERFORM set_config('brizu.sem_suporte', '', true);
  PERFORM pg_temp.confere('a dona lê a ficha', pg_temp.como(ds, d, NULL, NULL, v_ler) = 'true');
  PERFORM pg_temp.confere('a dona lê os registros', pg_temp.como(ds, d, NULL, NULL, v_registro) = 'true');
  PERFORM pg_temp.confere('ATAQUE: ficha sem o gancho', pg_temp.como(s, d, NULL, NULL, v_ler) = 'false');
  PERFORM pg_temp.confere('ATAQUE: registros sem o gancho', pg_temp.como(s, d, NULL, NULL, v_registro) = 'false');
  -- contraprova: sem o trecho, o suporte lê
  FOR f IN SELECT pg_get_functiondef(oid) AS def FROM pg_proc
            WHERE pronamespace = 'private'::regnamespace AND proname = 'brizu_ficha_papel' LOOP
    BEGIN
      EXECUTE replace(f.def, 'private.brizu_em_suporte() OR ', '');
      RAISE EXCEPTION 'desfaz %', pg_temp.como(s, d, NULL, NULL, v_ler);
    EXCEPTION WHEN raise_exception THEN
      PERFORM pg_temp.confere('contraprova da ficha: ' || SQLERRM, SQLERRM = 'desfaz true');
    END;
  END LOOP;
END $$;

-- o suporte não aceita os termos pela pessoa (003449) nem faz do computador dele um aparelho provado da conta (003479)
DO $$
DECLARE
  s uuid := (SELECT sessao FROM aberta);
  d uuid := pg_temp.id('dona');
  ds uuid := pg_temp.id('dona_s');
  v_def text;
  c record;
  v_falta constant text := 'SELECT public.brizu_meus_termos() ->> ''falta_eu''';
  v_aceita constant text := 'SELECT public.brizu_aceitar_termos((public.brizu_meus_termos() ->> ''versao'')::int, ''versao_nova'', '
                            || 'pg_temp.id(''loja_a''))::text';
  v_aparelho constant text := 'SELECT public.brizu_reconhecer_aparelho(repeat(''a'', 64))::text';
BEGIN
  FOREACH v_def IN ARRAY ARRAY['brizu_meus_termos', 'brizu_aceitar_termos', 'brizu_publicar_termos', 'brizu_reconhecer_aparelho',
                               'brizu_meu_aparelho', 'brizu_responder_aparelho', 'brizu_codigo_deste_aparelho',
                               'brizu_confirmar_pelo_codigo', 'brizu_liberar_credencial', 'brizu_apagar_deste_aparelho'] LOOP
    PERFORM pg_temp.confere('ATAQUE: o suporte chama ' || v_def,
      pg_temp.como(s, d, '/rpc/' || v_def, 'POST', 'SELECT 1') = 'erro PT403 suporte_nao_pode');
  END LOOP;
  -- sem o gancho
  PERFORM pg_temp.confere('falta o aceite da dona', pg_temp.como(ds, d, NULL, NULL, v_falta) = 'true');
  PERFORM pg_temp.confere('o suporte não vê pedido de aceite', pg_temp.como(s, d, NULL, NULL, v_falta) = 'false');
  PERFORM pg_temp.confere('ATAQUE: aceitar os termos sem o gancho', pg_temp.como(s, d, NULL, NULL, v_aceita) LIKE 'erro 42501 termos:%');
  PERFORM pg_temp.confere('nada foi aceito', NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites a WHERE a.user_id = d));
  PERFORM pg_temp.confere('ATAQUE: apresentar o aparelho sem o gancho', pg_temp.como(s, d, NULL, NULL, v_aparelho) = 'erro 42501 sem sessão');
  PERFORM pg_temp.confere('nenhum aparelho entrou na conta', NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos a WHERE a.user_id = d));
  -- contraprova: sem o trecho da 003453, as duas passam, e o aparelho do suporte sai provado
  FOR c IN SELECT * FROM (VALUES
      ('private.brizu_sessao_pode_aceitar()', ' AND NOT private.brizu_em_suporte()', v_aceita,
       'SELECT count(*) FROM private.brizu_termos_aceites a WHERE a.shop_id = pg_temp.id(''loja_a'')'),
      ('public.brizu_reconhecer_aparelho(text)', ' OR private.brizu_em_suporte()', v_aparelho,
       'SELECT count(*) FROM private.brizu_aparelhos a WHERE a.user_id = pg_temp.id(''dona'') AND a.provado_em IS NOT NULL')
    ) x (funcao, trecho, chamada, conta) LOOP
    BEGIN
      EXECUTE replace(pg_get_functiondef(c.funcao::regprocedure), c.trecho, '');
      PERFORM pg_temp.como(s, d, NULL, NULL, c.chamada);
      EXECUTE c.conta INTO v_def;
      RAISE EXCEPTION 'desfaz %', v_def;
    EXCEPTION WHEN raise_exception THEN
      PERFORM pg_temp.confere('contraprova de ' || c.funcao || ': ' || SQLERRM, SQLERRM = 'desfaz 1');
    END;
  END LOOP;
END $$;

-- fora do suporte, cada papel recebe de is_shop_* exatamente a resposta de antes da 003453: a definição de antes é a
-- em vigor sem o trecho que ela pôs (o resumo do corpo, conferido na migração, prova que é a mesma)
INSERT INTO s425 (chave) VALUES ('p_socia'), ('p_admin'), ('p_gerencia'), ('p_recepcao'), ('p_profissional'), ('p_cliente'),
  ('p_estranho'), ('loja_c');
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT id, chave || '.s425@prova.invalid', now() FROM s425 WHERE chave LIKE 'p\_%';
INSERT INTO public.shops (ramos, id, name, slug, owner_id) VALUES (ARRAY['barbearia'], pg_temp.id('loja_c'), 'Prova C', 'prova-s425-c', pg_temp.id('p_estranho'));
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id('loja_a'), pg_temp.id('p_socia'), 'owner'), (pg_temp.id('loja_a'), pg_temp.id('p_admin'), 'admin'),
  (pg_temp.id('loja_a'), pg_temp.id('p_gerencia'), 'manager'), (pg_temp.id('loja_a'), pg_temp.id('p_recepcao'), 'reception'),
  (pg_temp.id('loja_a'), pg_temp.id('p_profissional'), 'professional'), (pg_temp.id('loja_c'), pg_temp.id('p_estranho'), 'owner');
INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id('loja_a'), 'Cliente', '11900000423', pg_temp.id('p_cliente'));
-- o suporte na conta de quem não é da equipe de nenhum estabelecimento
INSERT INTO s425 (chave) VALUES ('p_cliente_s');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('p_cliente_s'), pg_temp.id('p_cliente'), now(), now(), 'aal1');
INSERT INTO private.brizu_sessoes_de_suporte (user_id, ator, ator_sessao, motivo, session_id, vale_ate)
VALUES (pg_temp.id('p_cliente'), pg_temp.id('equipe'), pg_temp.id('equipe_s'), 'prova', pg_temp.id('p_cliente_s'), now() + interval '30 minutes');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.confere('ATAQUE: suporte sem estabelecimento lê ' || t || ' de estabelecimento',
         pg_temp.como(pg_temp.id('p_cliente_s'), pg_temp.id('p_cliente'), '/' || t, 'GET', q) = '0')
  FROM (VALUES
    ('clients', 'SELECT count(*) FROM public.clients WHERE id IN (pg_temp.id(''ficha_a''), pg_temp.id(''ficha_b''))'),
    ('shop_members', 'SELECT count(*) FROM public.shop_members WHERE user_id <> auth.uid()'),
    ('comandas', 'SELECT count(*) FROM public.comandas'),
    ('customer_payments', 'SELECT count(*) FROM public.customer_payments')) x (t, q);
SELECT pg_temp.confere('ATAQUE: suporte sem estabelecimento manda em algum',
         pg_temp.como(pg_temp.id('p_cliente_s'), pg_temp.id('p_cliente'), '/rpc/is_shop_member', 'POST',
           'SELECT public.is_shop_member(pg_temp.id(''loja_a''), auth.uid())') = 'false');
DO $$
DECLARE
  f record;
  v_def text;
  v_antes text := '';
  v_depois text := '';
  r record;
  v_lido text;
  v_velho text;
BEGIN
  FOR f IN SELECT n, a, format('public.%s(%s)', n, a)::regprocedure AS oid, o FROM (VALUES
      (1, 'is_shop_member', 'uuid,uuid'), (2, 'is_shop_owner', 'uuid,uuid'), (3, 'is_shop_manager', 'uuid,uuid'),
      (4, 'is_shop_staff', 'uuid,uuid'), (5, 'is_shop_primary_owner', 'uuid,uuid'),
      (6, 'brizu_dona_da_loja', 'uuid,uuid'), (7, 'can_manage_inventory', 'uuid')) l (o, n, a) ORDER BY o
  LOOP
    v_def := replace(replace(pg_get_functiondef(f.oid),
      '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND ', ''),
      'FUNCTION public.' || f.n || '(', 'FUNCTION public.s425_antes_' || f.n || '(');
    PERFORM pg_temp.confere('a definição de antes não saiu limpa: ' || f.n, v_def NOT LIKE '%suporte%' AND v_def LIKE '%s425_antes_%');
    EXECUTE v_def;
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.s425_antes_%s(%s) TO authenticated', f.n, f.a);
    v_depois := v_depois || format(' || left(coalesce(public.%s(%%1$s%s)::text, ''?''), 1)', f.n, CASE WHEN f.a = 'uuid' THEN '' ELSE ', %2$s' END);
    v_antes := v_antes || format(' || left(coalesce(public.s425_antes_%s(%%1$s%s)::text, ''?''), 1)', f.n, CASE WHEN f.a = 'uuid' THEN '' ELSE ', %2$s' END);
  END LOOP;
  -- na ordem: membro, dona ou administração, gestão, balcão, dona principal, dona ou sócia, estoque
  FOR r IN SELECT * FROM (VALUES
      ('dona', 'ttttttt'), ('p_socia', 'ttttftt'), ('p_admin', 'ttttfft'), ('p_gerencia', 'tfttfft'),
      ('p_recepcao', 'tfftfff'), ('p_profissional', 'tffffff'), ('p_cliente', 'fffffff'), ('p_estranho', 'fffffff')) l (papel, quer),
      -- pelo gancho e sem ele (Realtime), no próprio estabelecimento e no de outra pessoa
      (VALUES ('/clients'), (NULL)) c (caminho), (VALUES ('loja_a'), ('loja_c')) j (loja)
  LOOP
    v_lido := pg_temp.como(CASE WHEN r.papel = 'dona' THEN pg_temp.id('dona_s') END, pg_temp.id(r.papel), r.caminho, 'GET',
      'SELECT ''''' || format(v_depois, quote_literal(pg_temp.id(r.loja)) || '::uuid', quote_literal(pg_temp.id(r.papel)) || '::uuid'));
    v_velho := pg_temp.como(CASE WHEN r.papel = 'dona' THEN pg_temp.id('dona_s') END, pg_temp.id(r.papel), r.caminho, 'GET',
      'SELECT ''''' || format(v_antes, quote_literal(pg_temp.id(r.loja)) || '::uuid', quote_literal(pg_temp.id(r.papel)) || '::uuid'));
    PERFORM pg_temp.confere(format('%s em %s (%s): antes %s, agora %s', r.papel, r.loja, coalesce(r.caminho, 'sem gancho'), v_velho, v_lido),
      v_lido = v_velho AND (r.loja = 'loja_c' OR v_lido = r.quer)
      AND (r.loja = 'loja_a' OR v_lido = CASE WHEN r.papel = 'p_estranho' THEN 'ttttttt' ELSE 'fffffff' END));
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure AS oid FROM pg_proc p WHERE p.proname LIKE 's425\_antes\_%' LOOP
    EXECUTE format('DROP FUNCTION %s', f.oid);
  END LOOP;
END $$;

-- 5) Nenhum arquivo guardado
INSERT INTO storage.buckets (id, name, public) VALUES ('prova-s425', 'prova-s425', false);
INSERT INTO storage.objects (bucket_id, name) VALUES ('prova-s425', 'foto.txt');
CREATE POLICY "prova s425" ON storage.objects FOR ALL TO authenticated USING (bucket_id = 'prova-s425');
SELECT pg_temp.confere('ATAQUE: arquivo pelo suporte', pg_temp.como(sessao, pg_temp.id('dona'), '/x', 'GET',
  'SELECT count(*) FROM storage.objects WHERE bucket_id = ''prova-s425''') = '0') FROM aberta;
SELECT pg_temp.confere('a dona lê o arquivo', pg_temp.como(pg_temp.id('dona_s'), pg_temp.id('dona'), '/x', 'GET',
  'SELECT count(*) FROM storage.objects WHERE bucket_id = ''prova-s425''') = '1');

-- 6) Credenciais paradas com o suporte aberto; o login da pessoa, não
SELECT pg_temp.recusa('ATAQUE: ' || o, format('UPDATE auth.users SET %s WHERE id = %L', o, pg_temp.id('dona')), 'suporte_aberto')
  FROM unnest(ARRAY['encrypted_password = ''outro''', 'email = ''x@prova.invalid''', 'phone = ''5511900000425''',
                    'email_change = ''x@prova.invalid''', 'phone_change = ''5511900000425''']) o;
SELECT pg_temp.recusa('ATAQUE: excluir a conta', format('DELETE FROM auth.users WHERE id = %L', pg_temp.id('dona')), 'suporte_aberto');
SELECT pg_temp.recusa('ATAQUE: segundo fator novo', format(
  'INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) VALUES (%L, %L, ''totp'', ''unverified'', now(), now())',
  gen_random_uuid(), pg_temp.id('dona')), 'suporte_aberto');
SELECT pg_temp.recusa('ATAQUE: passar o segundo fator para outra conta',
  format('UPDATE auth.mfa_factors SET user_id = %L WHERE user_id = %L', pg_temp.id('colega'), pg_temp.id('dona')), 'suporte_aberto');
SELECT pg_temp.recusa('ATAQUE: ligar um login do Google', format(
  'INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (%L, %L, ''google'', ''s425-novo'', ''{}'')',
  gen_random_uuid(), pg_temp.id('dona')), 'suporte_aberto');
INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data)
  VALUES (gen_random_uuid(), pg_temp.id('colega'), 'google', 's425-colega', '{}');
SELECT pg_temp.recusa('ATAQUE: passar o login de outra conta para esta', format(
  'UPDATE auth.identities SET user_id = %L WHERE provider_id = ''s425-colega''', pg_temp.id('dona')), 'suporte_aberto');
-- o que o Auth faz em todo login: regrava a linha inteira com os mesmos valores
UPDATE auth.users SET last_sign_in_at = now(), encrypted_password = encrypted_password, email = email, phone = phone,
       email_change = coalesce(email_change, ''), phone_change = coalesce(phone_change, '') WHERE id = pg_temp.id('dona');
UPDATE auth.users SET encrypted_password = 'livre' WHERE id = pg_temp.id('colega');

-- 7) Quem vê e quem encerra
SELECT pg_temp.confere('a dona vê, com o motivo', (SELECT l.aberta AND l.na_minha_conta AND l.motivo = 'horário não salva'
  FROM public.brizu_suporte_da_conta(pg_temp.id('dona')) l));
SELECT pg_temp.confere('ATAQUE: outra pessoa não vê', NOT EXISTS (SELECT 1 FROM public.brizu_suporte_da_conta(pg_temp.id('colega'))));
SELECT pg_temp.recusa('ATAQUE: outra pessoa não encerra', format('SELECT public.brizu_suporte_encerrar(%L,%L)',
  (SELECT id FROM aberta), pg_temp.id('colega')), 'suporte_nao_encontrado');

-- 8) Cai sozinha: papel perdido, quem abriu saiu, prazo vencido
CREATE FUNCTION pg_temp.estado() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(sessao, pg_temp.id('dona'), '/clients', 'GET', 'SELECT 1') FROM aberta $f$;
SELECT pg_temp.confere('ainda vale', pg_temp.estado() = '1');
SAVEPOINT caso;
DELETE FROM public.user_roles WHERE user_id = pg_temp.id('equipe');
SELECT pg_temp.confere('ATAQUE: perdeu o papel', pg_temp.estado() = 'erro PT401 sessao_encerrada');
ROLLBACK TO caso;
DELETE FROM auth.sessions WHERE id = pg_temp.id('equipe_s');
SELECT pg_temp.confere('ATAQUE: quem abriu saiu', pg_temp.estado() = 'erro PT401 sessao_encerrada');
ROLLBACK TO caso;
UPDATE auth.users SET banned_until = now() + interval '1 hour' WHERE id = pg_temp.id('equipe');
SELECT pg_temp.confere('ATAQUE: quem abriu foi bloqueado', pg_temp.estado() = 'erro PT401 sessao_encerrada');
ROLLBACK TO caso;
UPDATE private.brizu_sessoes_de_suporte SET vale_ate = now() - interval '1 second' WHERE id = (SELECT id FROM aberta);
SELECT pg_temp.confere('vencida: acabou, e não falta o segundo fator', pg_temp.como(sessao, pg_temp.id('dona'), NULL, NULL,
         'SELECT public.brizu_estado_da_sessao()') = 'encerrada'
         AND pg_temp.como(sessao, pg_temp.id('dona'), '/clients', 'GET', 'SELECT 1') LIKE '%sessao_encerrada%') FROM aberta;
SELECT pg_temp.confere('ATAQUE: venceu', pg_temp.estado() = 'erro PT401 sessao_encerrada');
SELECT pg_temp.confere('a rotina apaga a vencida', private.brizu_suporte_derrubar_vencidas() = 1);
SELECT pg_temp.confere('a sessão saiu do Auth', NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = (SELECT sessao FROM aberta)));
SELECT pg_temp.confere('a sessão da dona ficou', EXISTS (SELECT 1 FROM auth.sessions WHERE id = pg_temp.id('dona_s')));
UPDATE auth.users SET encrypted_password = 'nova' WHERE id = pg_temp.id('dona');
ROLLBACK TO caso;

-- 9) A dona encerra: cai na hora, inclusive para quem copiou o token, e a senha volta a poder mudar
INSERT INTO storage.objects (bucket_id, name) VALUES ('shop-assets', pg_temp.id('loja_a') || '/prova-s425.webp');
CREATE FUNCTION pg_temp.sem_gancho(_sessao uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_sessao, pg_temp.id('dona'), NULL, NULL,
    'SELECT concat_ws(''/'', (SELECT count(*) FROM public.clients WHERE id = pg_temp.id(''ficha_a'')),
       (SELECT count(*) FROM public.shops WHERE id IN (pg_temp.id(''loja_a''), pg_temp.id(''loja_b''))),
       public.is_shop_owner(pg_temp.id(''loja_a''), pg_temp.id(''dona'')),
       (SELECT count(*) FROM storage.objects WHERE name LIKE ''%/prova-s425.webp''))') $f$;
SELECT pg_temp.confere('sem o gancho, aberta: só o estabelecimento escolhido e nenhum arquivo', pg_temp.sem_gancho(sessao) = '1/1/t/0') FROM aberta;
SELECT pg_temp.confere('sem o gancho, a dona vê tudo', pg_temp.sem_gancho(pg_temp.id('dona_s')) LIKE '1/2/t/%');
SELECT pg_temp.confere('ATAQUE: o Realtime entrega tabela sem a regra do estabelecimento', NOT EXISTS (
  SELECT 1 FROM pg_publication_tables t WHERE t.pubname = 'supabase_realtime' AND NOT EXISTS (
    SELECT 1 FROM pg_policies p WHERE p.schemaname = t.schemaname AND p.tablename = t.tablename
       AND p.policyname = 'brizu_no_suporte' AND p.permissive = 'RESTRICTIVE')));
CREATE FUNCTION pg_temp.marcada() RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT private.brizu_sem_suporte()';
-- o caminho barato só vale para o token que o gancho conferiu, no mesmo pedido
SELECT pg_temp.confere('conferida pelo gancho: não consulta a tabela',
  pg_temp.como(pg_temp.id('dona_s'), pg_temp.id('dona'), '/clients', 'GET', 'SELECT pg_temp.marcada()') = 'true');
SELECT pg_temp.confere('ATAQUE: a marca de outro token não serve para o do suporte',
  pg_temp.como(sessao, pg_temp.id('dona'), NULL, NULL, 'SELECT pg_temp.marcada()') IS DISTINCT FROM 'true'
  AND pg_temp.como(sessao, pg_temp.id('dona'), '/clients', 'GET', 'SELECT pg_temp.marcada()') IS DISTINCT FROM 'true'
  AND pg_temp.sem_gancho(sessao) = '1/1/t/0') FROM aberta;

-- ninguém escreve a marca por fora
CREATE FUNCTION pg_temp.com_marca(_marca text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  PERFORM set_config('brizu.sem_suporte', _marca, true);
  r := (SELECT pg_temp.sem_gancho(sessao) FROM aberta);
  PERFORM set_config('brizu.sem_suporte', '', true);
  RETURN r;
END $f$;
SELECT pg_temp.confere('ATAQUE: marca torta não libera: ' || m, pg_temp.com_marca(m) = '1/1/t/0')
  FROM unnest(ARRAY['', 'true', 't', '*', '{}', 'null', '{"role": "authenticated"}']) m;
-- o PostgREST entrega cabeçalho e cookie como texto dentro de request.*, e parâmetro e corpo como argumento da função
SELECT set_config('request.headers', '{"brizu.sem_suporte": "true", "prefer": "brizu.sem_suporte=true"}', true) <> ''
   AND set_config('request.cookies', '{"brizu.sem_suporte": "true"}', true) <> '' AS pedido_montado;
SELECT pg_temp.confere('ATAQUE: cabeçalho ou cookie com o nome da marca', pg_temp.como(sessao, pg_temp.id('dona'), '/clients', 'GET',
  'SELECT coalesce(current_setting(''brizu.sem_suporte'', true), '''') || pg_temp.marcada()::text') = 'false') FROM aberta;
SELECT pg_temp.confere('ATAQUE: função que escreve configuração com nome escolhido por quem chama, ou que mexe na marca: ' || coalesce(v, ''), v IS NULL)
  FROM (SELECT string_agg(p.oid::regprocedure::text, ', ') AS v
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname IN ('public', 'private') AND p.prokind <> 'a'
           AND (p.prosrc ~* 'set_config\s*\(\s*[^''[:space:]]'
                OR p.prosrc ~* '\mexecute\M[^;]*\mset\s+(local|session)\M'
                OR EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'brizu.%')
                OR (p.prosrc LIKE '%brizu.sem_suporte%'
                    AND p.oid NOT IN ('private.brizu_sem_suporte()'::regprocedure,
                                      'private.brizu_barrar_porta_no_suporte(text,text)'::regprocedure)))) x;
-- as duas que mexem nela ficam num esquema que a API não publica
SELECT pg_temp.confere('ATAQUE: a API publica o esquema das funções internas', NOT EXISTS (
  SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) c WHERE c ~ '^pgrst\.db_schemas=.*\mprivate\M'));

-- com o suporte aberto numa conta, a faxina e a exclusão das outras seguem
SELECT pg_temp.confere('a faxina roda com suporte aberto', private.brizu_descartar_vencidos() -> 'falhas' = '{}'::jsonb);
SAVEPOINT faxina;
DELETE FROM auth.users WHERE id = pg_temp.id('cliente');
ROLLBACK TO faxina;
SELECT pg_temp.confere('encerrou', public.brizu_suporte_encerrar(id, pg_temp.id('dona'))) FROM aberta;
SELECT pg_temp.confere('ATAQUE: usar depois de encerrada', pg_temp.estado() = 'erro PT401 sessao_encerrada');
SELECT pg_temp.confere('ATAQUE: token copiado, sem passar pelo gancho', pg_temp.sem_gancho(sessao) = '0/0/f/0') FROM aberta;
SELECT pg_temp.confere('ATAQUE: token copiado, no servidor', pg_temp.como(sessao, pg_temp.id('dona'), NULL, NULL,
  'SELECT public.brizu_estado_da_sessao()') = 'encerrada') FROM aberta;
SELECT pg_temp.confere('encerrar de novo não é erro', NOT public.brizu_suporte_encerrar(id, pg_temp.id('dona'))) FROM aberta;
UPDATE auth.users SET encrypted_password = 'nova', email = 'nova.s425@prova.invalid' WHERE id = pg_temp.id('dona');
-- a pessoa apaga a própria conta depois de um suporte já encerrado
INSERT INTO private.brizu_sessoes_de_suporte (user_id, ator, ator_sessao, motivo, vale_ate, encerrada_em)
VALUES (pg_temp.id('cliente'), pg_temp.id('equipe'), pg_temp.id('equipe_s'), 'prova', now() + interval '30 minutes', now());
INSERT INTO public.account_deletion_requests (id, user_id, tipo)
VALUES (pg_temp.id('pedido'), pg_temp.id('cliente'), 'imediata');
SELECT pg_temp.confere('a pessoa exclui a própria conta',
  public.excluir_conta_de_cliente(pg_temp.id('cliente'), pg_temp.id('pedido')) = 'excluida');
SELECT pg_temp.confere('a conta saiu do Auth', NOT EXISTS (SELECT 1 FROM auth.users WHERE id = pg_temp.id('cliente')));

-- o arquivo da pessoa traz junto o que cinco migrações acrescentaram na mesma função
SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id('prof'), pg_temp.id('loja_a'), 'Prova', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes)
VALUES (pg_temp.id('serv'), pg_temp.id('loja_a'), 'Prova', 50, 30);
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id('ficha_dela'), pg_temp.id('loja_b'), 'A própria', '11900000424', pg_temp.id('dona'));
INSERT INTO private.brizu_ficha_ligada (client_id, user_id, so_telefone)
VALUES (pg_temp.id('ficha_dela'), pg_temp.id('dona'), false) ON CONFLICT DO NOTHING;
INSERT INTO private.brizu_ficha_numero (client_id, confirmado_em, confirmado_por)
VALUES (pg_temp.id('ficha_dela'), now(), pg_temp.id('colega'));
INSERT INTO private.brizu_conta_guardada (user_id, telefone) VALUES (pg_temp.id('dona'), '11900000425');
INSERT INTO private.brizu_email_a_confirmar (user_id, email, codigo_hash)
VALUES (pg_temp.id('dona'), 'a-confirmar.s425@prova.invalid', 'resumo');
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
                                 agendado_por, atendido_nome, atendido_declaracao_em, atendido_declaracao_versao)
VALUES (pg_temp.id('horario'), pg_temp.id('loja_a'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha_a'),
        now() + interval '40 days', now() + interval '40 days 30 minutes', 'confirmed', 50,
        pg_temp.id('dona'), 'Outra', now(), 'r61-v1');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.confere('número confirmado, telefone guardado, e-mail a confirmar e quem agendou, no mesmo arquivo',
         EXISTS (SELECT 1 FROM jsonb_path_query(a, '$.**.numero_confirmado_pelo_estabelecimento_em') v WHERE v <> 'null')
         AND EXISTS (SELECT 1 FROM jsonb_path_query(a, '$.**.telefone_guardado') v WHERE v = '"11900000425"')
         AND EXISTS (SELECT 1 FROM jsonb_path_query(a, '$.**.email_a_confirmar') v WHERE v = '"a-confirmar.s425@prova.invalid"')
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(a -> 'agendamentos') e
                      WHERE e ->> 'agendamento_id' = pg_temp.id('horario')::text AND e ->> 'atendido_confirmacao_versao' = 'r61-v1'))
  FROM (SELECT public.exportar_dados_do_titular(pg_temp.id('dona'), NULL, NULL) -> 'arquivo' AS a) x;
SELECT pg_temp.confere('a pessoa leva o acesso no arquivo dos dados dela',
         jsonb_array_length(a->'acessos_do_suporte') = 1 AND a #>> '{acessos_do_suporte,0,terminou_em}' IS NOT NULL
         AND length(a #>> '{sobre,secoes,acessos_do_suporte}') > 20)
  FROM (SELECT public.exportar_dados_do_titular(pg_temp.id('dona'), NULL, NULL) -> 'arquivo' AS a) x;

-- 10) Toda tabela com RLS tem a política ou está na lista de leitura comum, e nenhuma visão fura a regra
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
     AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive)
     AND c.relname <> ALL (private.brizu_suporte_portas('leitura_sem_loja'))
     AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'brizu_no_suporte');
  PERFORM pg_temp.confere('tabela sem decisão (rode private.brizu_suporte_fechar_tabelas na sua migração): ' || coalesce(v, ''), v IS NULL);

  -- tabela que o suporte lê tem de estar escrita na lista, e a de saúde nunca
  SELECT string_agg(c.relname, ', ') INTO v
    FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'brizu_no_suporte'
   WHERE c.relnamespace = 'public'::regnamespace AND pg_get_expr(p.polqual, p.polrelid) LIKE '%brizu_loja_do_suporte%'
     AND (c.relname <> ALL (private.brizu_suporte_portas('leitura_da_loja') || ARRAY['shops'])
          OR c.relname = ANY (private.brizu_suporte_portas('saude')));
  PERFORM pg_temp.confere('o suporte lê sem decisão escrita (private.brizu_suporte_portas): ' || coalesce(v, ''), v IS NULL);
  SELECT string_agg(n, ', ') INTO v FROM unnest(private.brizu_suporte_portas('saude')) n
   WHERE n = ANY (private.brizu_suporte_portas('leitura_da_loja') || private.brizu_suporte_portas('leitura_sem_loja')
                  || private.brizu_suporte_portas('gravacao'));
  PERFORM pg_temp.confere('tabela de saúde numa lista que abre: ' || coalesce(v, ''), v IS NULL);
  -- tabela nova do estabelecimento nasce fechada, mesmo com a migração dela chamando a função
  CREATE TABLE public.s425_nova (shop_id uuid);
  ALTER TABLE public.s425_nova ENABLE ROW LEVEL SECURITY;
  CREATE POLICY equipe ON public.s425_nova FOR SELECT TO authenticated USING (true);
  PERFORM private.brizu_suporte_fechar_tabelas();
  PERFORM pg_temp.confere('ATAQUE: tabela nova nasce aberta ao suporte', (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy
    WHERE polrelid = 'public.s425_nova'::regclass AND polname = 'brizu_no_suporte') NOT LIKE '%brizu_loja_do_suporte%');
  DROP TABLE public.s425_nova;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v FROM pg_proc p
   WHERE p.pronamespace = 'private'::regnamespace AND p.proname = 'brizu_ficha_papel'
     AND p.prosrc NOT LIKE '%IF private.brizu_em_suporte() OR %';
  PERFORM pg_temp.confere('a ficha responde ao suporte sem o gancho: ' || coalesce(v, ''), v IS NULL);

  -- visão com os direitos de quem a criou não passa pela regra das tabelas: só as públicas, que todo visitante já lê
  SELECT string_agg(c.relname, ', ') INTO v FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
     AND has_table_privilege('authenticated', c.oid, 'SELECT') AND NOT has_table_privilege('anon', c.oid, 'SELECT')
     AND NOT coalesce(c.reloptions::text, '') ~ 'security_invoker=(true|on)'
     AND pg_get_viewdef(c.oid) NOT LIKE '%private.brizu_em_suporte()%';
  PERFORM pg_temp.confere('visão fechada ao visitante que fura a regra do suporte: ' || coalesce(v, ''), v IS NULL);

  -- cada função aberta ao suporte confere o estabelecimento, ou não devolve dado de nenhum
  SELECT string_agg(n, ', ') INTO v
    FROM unnest(private.brizu_suporte_portas('funcao')) n
    LEFT JOIN pg_proc p ON p.pronamespace = 'public'::regnamespace AND p.proname = n
   WHERE p.oid IS NULL
      OR (p.prosecdef AND p.prosrc !~ 'is_shop_|brizu_suporte_na_loja|brizu_dona_da_loja|can_manage'
          -- dz23_can_write só diz sim ou não, pela dz23_plan_state; dz23_shop_ready_for_booking é da vitrine, que todo visitante lê
          AND n NOT IN ('dz23_can_write', 'dz23_shop_ready_for_booking', 'brizu_estado_da_sessao', 'brizu_sessao_viva', 'brizu_segundo_fator_pendente', 'brizu_suporte_situacao', 'has_role',
                        'is_super_admin', 'brizu_feriados_nacionais', 'brizu_ramos_texto'));
  PERFORM pg_temp.confere('função aberta ao suporte sem conferir o estabelecimento: ' || coalesce(v, ''), v IS NULL);
END $$;

-- 11) Nenhuma das funções de abrir, ligar e encerrar é chamável pelo navegador
SELECT pg_temp.confere('ATAQUE: ' || p.proname || ' aberta ao navegador',
         NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('brizu_suporte_preparar', 'brizu_suporte_ligar', 'brizu_suporte_encerrar', 'brizu_suporte_da_conta',
                     'brizu_acessos_sem_o_suporte');

SELECT 'ok: a sessão de suporte só alcança o que foi liberado' AS resultado;
ROLLBACK;
