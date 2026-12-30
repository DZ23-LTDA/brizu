-- A gestão importa clientes por planilha, com prévia e desfazer (20261124003597).
--
-- Como a API vê: session_user = authenticator. Prova:
--   * dona, sócia, administração e gerência importam; recepção, profissional, cliente, estranho, ex-membro, a dona de OUTRA
--     loja e quem não tem sessão recebem forbidden, nas quatro funções;
--   * cada situação da prévia, inclusive o número que só existe em ficha em conciliação, e a gravação igual à prévia;
--   * a ficha que já existe não muda; nada de aceite de ofertas nem mensagem; a falha no meio não deixa nada;
--   * o mesmo envio repetido não importa de novo; plano vencido não importa, mas desfaz;
--   * desfazer apaga só a ficha intocada: ficam a com agendamento, a com pagamento (sem chave estrangeira), a com linha numa
--     tabela criada agora, a editada, a arquivada e a com conta; depois de 30 dias não desfaz.
-- NÃO prova duas importações em conexões diferentes ao mesmo tempo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- tabela que não existia quando a migração foi escrita: desfazer tem de enxergar
CREATE TABLE public.prova_3325_futura (id serial PRIMARY KEY, dono uuid REFERENCES public.clients (id) ON DELETE CASCADE);

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'authenticated')
         ELSE json_build_object('sub', _uid, 'role', 'authenticated') END::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.confere(_uid uuid, _loja uuid, _linhas jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_conferir_importacao_de_clientes(%L, %L)', _loja, _linhas));
$f$;
CREATE FUNCTION pg_temp.importa(_uid uuid, _loja uuid, _chave uuid, _linhas jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_importar_clientes(%L, %L, ''2026-12-27'', %L)', _loja, _chave, _linhas));
$f$;
CREATE FUNCTION pg_temp.desfaz(_uid uuid, _loja uuid, _id uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_desfazer_importacao_de_clientes(%L, %L)', _loja, _id));
$f$;
CREATE FUNCTION pg_temp.feitas(_uid uuid, _loja uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format(
    'SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]'') FROM public.brizu_importacoes_de_clientes(%L) x', _loja));
$f$;
-- "linha:situacao[/motivo][>repete]" de cada linha, numa frase só
CREATE FUNCTION pg_temp.resumo(_r jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg((x ->> 'linha') || ':' || (x ->> 'situacao') || coalesce('/' || (x ->> 'motivo'), '')
                    || coalesce('>' || (x ->> 'repete'), ''), ' ' ORDER BY (x ->> 'linha')::int)
    FROM jsonb_array_elements(_r) x;
$f$;
CREATE FUNCTION pg_temp.quebra() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.name = 'Quebra 3325' THEN RAISE EXCEPTION 'falha no meio'; END IF;
  RETURN NEW;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_exmembro constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_chave2 constant uuid := gen_random_uuid();
  v_chave constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_id uuid; v_quem uuid;
  v_res jsonb; v_txt text; v_antes text; v_n integer;
  v_uma constant jsonb := '[{"linha": 2, "nome": "Um", "telefone": "11955550001"}]';
  v_linhas constant jsonb := '[
    {"linha": 2,  "nome": "  Nova   Um ", "telefone": "(11) 95555-0001", "email": " NOVA@Teste.invalid ", "aniversario": "1904-02-29"},
    {"linha": 3,  "nome": "Repetida", "telefone": "+55 11 95555-0001"},
    {"linha": 4,  "nome": "Já cliente", "telefone": "(11) 95555-0002"},
    {"linha": 5,  "nome": "Arquivada", "telefone": "11955550003"},
    {"linha": 6,  "nome": "Em conciliação", "telefone": "11955550004"},
    {"linha": 7,  "nome": " ", "telefone": "11955550005"},
    {"linha": 8,  "nome": "Sem telefone", "telefone": ""},
    {"linha": 9,  "nome": "Curto", "telefone": "1234"},
    {"linha": 10, "nome": "Estrangeiro", "telefone": "+7 999 123 4567"},
    {"linha": 11, "nome": "E-mail ruim", "telefone": "11955550006", "email": "sem-arroba"},
    {"linha": 12, "nome": "Dia que não existe", "telefone": "11955550007", "aniversario": "1990-02-31"},
    {"linha": 13, "nome": "Do futuro", "telefone": "11955550008", "aniversario": "2999-01-01"},
    {"linha": 14, "nome": "=HYPERLINK(1)", "telefone": "11955550006"},
    {"linha": 15, "nome": "De outra loja", "telefone": "11955550009", "aniversario": ""}]';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3325-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_exmembro, v_dona2]) u;
  INSERT INTO public.profiles (id, full_name) VALUES (v_gerente, 'Gerente 3325')
  ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3325 A', 'prova-3325-a-' || replace(v_dona::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona2, 'Prova 3325 B', 'prova-3325-b-' || replace(v_dona2::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  -- o ex-membro não tem linha aqui: sair da equipe apaga a linha
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id, archived_at, telefone_em_conciliacao) VALUES
    (v_loja, 'Já existe', '11955550002', 'antigo@teste.invalid', v_cliente, NULL, false),
    (v_loja, 'Já arquivada', '11955550003', NULL, NULL, now(), false),
    (v_loja, 'Já em conciliação', '11955550004', NULL, NULL, NULL, true),
    (v_loja2, 'Da outra loja', '11955550009', NULL, NULL, NULL, false);
  SET LOCAL session_replication_role = origin;
  SELECT string_agg(c::text, '|' ORDER BY c.id) INTO v_antes FROM public.clients c WHERE c.shop_id IN (v_loja, v_loja2);

  -- quem não pode, nas quatro funções
  FOREACH v_quem IN ARRAY ARRAY[v_recepcao, v_prof, v_cliente, v_estranho, v_exmembro, v_dona2, NULL::uuid] LOOP
    FOREACH v_res IN ARRAY ARRAY[pg_temp.confere(v_quem, v_loja, v_uma), pg_temp.importa(v_quem, v_loja, v_chave, v_uma),
                                 pg_temp.desfaz(v_quem, v_loja, v_chave), pg_temp.feitas(v_quem, v_loja)] LOOP
      IF v_res ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'recusa esperada para %, veio %', v_quem, v_res; END IF;
    END LOOP;
  END LOOP;

  -- quem pode vê a mesma prévia, e ela não grava nada
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_admin, v_gerente] LOOP
    v_res := pg_temp.confere(v_quem, v_loja, v_linhas);
    IF v_res ? 'erro' THEN RAISE EXCEPTION 'a prévia falhou: %', v_res; END IF;
    v_txt := pg_temp.resumo(v_res);
    IF v_txt IS DISTINCT FROM '2:nova 3:repetida>2 4:ja_cadastrada 5:arquivada 6:em_conciliacao 7:erro/sem_nome 8:erro/sem_telefone '
         || '9:erro/telefone_invalido 10:erro/telefone_invalido 11:erro/email_invalido 12:erro/aniversario_invalido '
         || '13:erro/aniversario_invalido 14:nova 15:nova' THEN
      RAISE EXCEPTION 'prévia diferente: %', v_txt;
    END IF;
  END LOOP;
  IF v_res::text ~ 'Já existe|antigo@' THEN RAISE EXCEPTION 'a prévia mostrou dado de ficha existente'; END IF;
  IF (SELECT string_agg(c::text, '|' ORDER BY c.id) FROM public.clients c WHERE c.shop_id IN (v_loja, v_loja2)) IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'a prévia gravou';
  END IF;

  -- limites
  FOREACH v_res IN ARRAY ARRAY['[]'::jsonb, (SELECT jsonb_agg(v_uma -> 0) FROM generate_series(1, 2001))] LOOP
    v_res := pg_temp.importa(v_dona, v_loja, v_chave, v_res);
    IF v_res ->> 'erro' IS DISTINCT FROM 'planilha_fora_do_limite' THEN RAISE EXCEPTION 'passou do limite: %', v_res; END IF;
  END LOOP;

  -- falha no meio: nenhuma ficha e nenhum registro
  CREATE TRIGGER quebra_3325 BEFORE INSERT ON public.clients FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
  v_res := pg_temp.importa(v_dona, v_loja, v_chave, v_uma || '[{"linha": 3, "nome": "Quebra 3325", "telefone": "11955550011"}]');
  DROP TRIGGER quebra_3325 ON public.clients;
  IF v_res ->> 'erro' IS DISTINCT FROM 'falha no meio' OR pg_temp.feitas(v_dona, v_loja) <> '[]'
     OR EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja AND phone = '11955550001') THEN
    RAISE EXCEPTION 'a falha no meio deixou resto: %', v_res;
  END IF;

  -- importa: entram as três novas; as de antes seguem iguais
  v_res := pg_temp.importa(v_gerente, v_loja, v_chave, v_linhas);
  IF v_res IS DISTINCT FROM '{"criadas": 3, "ja_feita": false}' THEN RAISE EXCEPTION 'importação errada: %', v_res; END IF;
  SELECT string_agg(concat_ws(',', c.name, c.phone, coalesce(c.email, '-'), coalesce(c.birthday::text, '-')), ' | ' ORDER BY c.phone) INTO v_txt
    FROM public.clients c JOIN private.brizu_fichas_importadas f ON f.client_id = c.id WHERE c.shop_id = v_loja;
  IF v_txt IS DISTINCT FROM 'Nova Um,11955550001,nova@teste.invalid,1904-02-29 | =HYPERLINK(1),11955550006,-,- | De outra loja,11955550009,-,-' THEN
    RAISE EXCEPTION 'fichas erradas: %', v_txt;
  END IF;
  IF (SELECT string_agg(c::text, '|' ORDER BY c.id) FROM public.clients c
       WHERE c.shop_id IN (v_loja, v_loja2) AND NOT EXISTS (SELECT 1 FROM private.brizu_fichas_importadas f WHERE f.client_id = c.id))
     IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'a importação mexeu em ficha que já existia';
  END IF;

  -- nenhum aceite, nenhuma conta, nenhuma mensagem: só a fila de contatos do Google pode ter ganho linha
  IF EXISTS (SELECT 1 FROM public.clients c JOIN private.brizu_fichas_importadas f ON f.client_id = c.id
              WHERE c.auth_user_id IS NOT NULL OR c.email_informado_pelo_cliente
                 OR private.dz23_has_active_marketing_consent(c.shop_id, c.id, clock_timestamp())
                 OR EXISTS (SELECT 1 FROM public.client_consents x WHERE x.client_id = c.id)
                 OR EXISTS (SELECT 1 FROM public.whatsapp_conversations w WHERE w.client_id = c.id)
                 OR EXISTS (SELECT 1 FROM public.outbox_events o WHERE o.aggregate_id = c.id AND o.channel <> 'google_contacts')) THEN
    RAISE EXCEPTION 'importar deu aceite, conta ou mensagem';
  END IF;

  -- o mesmo envio de novo, e outro envio da mesma planilha: ninguém entra duas vezes
  v_res := pg_temp.importa(v_gerente, v_loja, v_chave, v_linhas);
  IF v_res IS DISTINCT FROM '{"criadas": 3, "ja_feita": true}' THEN RAISE EXCEPTION 'repetir a chave: %', v_res; END IF;
  v_res := pg_temp.importa(v_dona, v_loja, gen_random_uuid(), v_linhas);
  IF v_res IS DISTINCT FROM '{"criadas": 0, "ja_feita": false}' THEN RAISE EXCEPTION 'repetir a planilha: %', v_res; END IF;
  v_res := pg_temp.feitas(v_dona, v_loja);
  IF jsonb_array_length(v_res) <> 1 OR v_res -> 0 ->> 'quem' IS DISTINCT FROM 'Gerente 3325'
     OR v_res -> 0 -> 'criadas' <> '3' OR v_res -> 0 -> 'pode_desfazer' <> 'true' THEN
    RAISE EXCEPTION 'lista de importações errada: %', v_res;
  END IF;

  -- a importação de uma loja não se desfaz pela outra, nem por quem é dona da outra
  v_id := (v_res -> 0 ->> 'id')::uuid;
  IF pg_temp.desfaz(v_dona2, v_loja2, v_id) ->> 'erro' IS DISTINCT FROM 'importacao_nao_encontrada' THEN
    RAISE EXCEPTION 'desfez a importação de outra loja';
  END IF;

  -- outra importação, com dez: uma livre e nove com algum motivo para ficar
  v_res := pg_temp.importa(v_admin, v_loja, v_chave2, (SELECT jsonb_agg(jsonb_build_object('linha', n, 'nome', 'Uso ' || n,
             'telefone', '119666600' || lpad(n::text, 2, '0'))) FROM generate_series(1, 10) n));
  IF v_res -> 'criadas' IS DISTINCT FROM '10' THEN RAISE EXCEPTION 'segunda importação: %', v_res; END IF;
  SELECT f.importacao_id INTO v_id FROM private.brizu_fichas_importadas f JOIN public.clients c ON c.id = f.client_id
   WHERE c.shop_id = v_loja AND c.name = 'Uso 1';
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at)
  SELECT v_loja, gen_random_uuid(), gen_random_uuid(), c.id, now(), now() + interval '1 hour' FROM public.clients c WHERE c.name = 'Uso 2' AND c.shop_id = v_loja;
  INSERT INTO public.customer_payments (shop_id, client_id, amount_cents, method, provider)
  SELECT v_loja, c.id, 100, 'PIX', 'LOCAL' FROM public.clients c WHERE c.name = 'Uso 3' AND c.shop_id = v_loja;
  INSERT INTO public.prova_3325_futura (dono) SELECT c.id FROM public.clients c WHERE c.name = 'Uso 4' AND c.shop_id = v_loja;
  -- aqui a transação é uma só, e now() não anda: o carimbo da edição vai à mão
  UPDATE public.clients SET updated_at = updated_at + interval '1 second' WHERE name = 'Uso 5' AND shop_id = v_loja;
  UPDATE public.clients SET auth_user_id = v_estranho WHERE name = 'Uso 6' AND shop_id = v_loja;
  UPDATE public.clients SET archived_at = now() WHERE name = 'Uso 7' AND shop_id = v_loja;
  INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
  SELECT v_loja, c.id, 'marketing', 'prova', '1', 'accepted', now() FROM public.clients c WHERE c.name = 'Uso 8' AND c.shop_id = v_loja;
  -- alguém abriu a ficha de saúde: o registro de leitura prende o cadastro
  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao)
  SELECT v_loja, c.id, v_dona, 'gestao', 'ler' FROM public.clients c WHERE c.name = 'Uso 9' AND c.shop_id = v_loja;
  -- está em Possíveis duplicadas, e o grupo guarda os ids numa lista
  INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids)
  SELECT v_loja, 'duplicada', ARRAY[c.id] FROM public.clients c WHERE c.name = 'Uso 10' AND c.shop_id = v_loja;
  -- contato no Google não é uso: o da ficha apagada vai para a fila, o da ficha que fica não. A fila espera uma hora: um
  -- contato que ainda estava sendo criado (cada chamada ao Google cai em 8 s) já existe quando ela o procura pela marca
  INSERT INTO public.client_google_contacts (client_id, shop_id, professional_id, resource_name, conta_google)
  SELECT c.id, v_loja, v_prof, CASE c.name WHEN 'Uso 1' THEN 'people/c1' ELSE 'people/c2' END, 'dona@teste.invalid'
    FROM public.clients c WHERE c.name IN ('Uso 1', 'Uso 2') AND c.shop_id = v_loja;
  -- vencido: não importa mais, mas desfaz
  UPDATE public.shops SET trial_ends_at = now() - interval '60 days' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF pg_temp.importa(v_dona, v_loja, gen_random_uuid(), v_uma) ->> 'erro' IS DISTINCT FROM 'shop_is_read_only'
     OR pg_temp.confere(v_dona, v_loja, v_uma) ->> 'erro' IS DISTINCT FROM 'shop_is_read_only' THEN
    RAISE EXCEPTION 'importou com o plano vencido';
  END IF;
  v_res := pg_temp.desfaz(v_socia, v_loja, v_id);
  IF v_res IS DISTINCT FROM '{"apagadas": 1, "mantidas": 9, "ja_desfeita": false}' THEN RAISE EXCEPTION 'desfazer errado: %', v_res; END IF;
  SELECT string_agg(name, ' ' ORDER BY name) INTO v_txt FROM public.clients WHERE shop_id = v_loja AND name LIKE 'Uso %';
  IF v_txt IS DISTINCT FROM 'Uso 10 Uso 2 Uso 3 Uso 4 Uso 5 Uso 6 Uso 7 Uso 8 Uso 9' THEN RAISE EXCEPTION 'ficaram as erradas: %', v_txt; END IF;
  -- pagamento não tem chave estrangeira: a ficha que tem um foi poupada, e nenhum aponta para ficha apagada
  IF (SELECT count(*) FROM public.customer_payments p JOIN public.clients c ON c.id = p.client_id
       WHERE p.shop_id = v_loja AND c.name = 'Uso 3') <> 1
     OR EXISTS (SELECT 1 FROM public.customer_payments p WHERE p.shop_id = v_loja AND p.client_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p.client_id)) THEN
    RAISE EXCEPTION 'o pagamento ficou sem a ficha';
  END IF;
  SELECT string_agg(concat_ws(' ', f.tipo, f.motivo, f.referencia, f.conta = private.brizu_conta_em_codigo('dona@teste.invalid'),
                              f.professional_id = v_prof, f.proxima_em > now() + interval '50 minutes'), ',')
    INTO v_txt FROM private.brizu_fora_a_apagar f WHERE f.shop_id = v_loja;
  IF v_txt IS DISTINCT FROM 'google_contato importacao_desfeita people/c1 t t t' THEN RAISE EXCEPTION 'fila do Google errada: %', v_txt; END IF;
  v_res := pg_temp.desfaz(v_socia, v_loja, v_id);
  IF v_res IS DISTINCT FROM '{"apagadas": 1, "mantidas": 9, "ja_desfeita": true}' THEN RAISE EXCEPTION 'desfazer duas vezes: %', v_res; END IF;

  -- repetir o envio de uma importação já desfeita não finge sucesso
  UPDATE public.shops SET trial_ends_at = now() + interval '7 days' WHERE id = v_loja;
  IF pg_temp.importa(v_admin, v_loja, v_chave2, v_uma) ->> 'erro' IS DISTINCT FROM 'importacao_desfeita' THEN
    RAISE EXCEPTION 'repetiu uma importação desfeita como se tivesse entrado';
  END IF;

  -- a primeira, com 31 dias: tarde demais
  SELECT f.importacao_id INTO v_id FROM private.brizu_fichas_importadas f JOIN public.clients c ON c.id = f.client_id
   WHERE c.shop_id = v_loja AND c.name = 'Nova Um';
  UPDATE private.brizu_importacoes_de_clientes SET criada_em = criada_em - interval '31 days' WHERE id = v_id;
  IF pg_temp.desfaz(v_dona, v_loja, v_id) ->> 'erro' IS DISTINCT FROM 'prazo_do_desfazer' THEN RAISE EXCEPTION 'desfez depois do prazo'; END IF;

  -- por dentro, ninguém da API alcança
  SELECT count(*) INTO v_n FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) q
   WHERE has_table_privilege(q, 'private.brizu_importacoes_de_clientes', 'SELECT, INSERT, UPDATE, DELETE')
      OR has_table_privilege(q, 'private.brizu_fichas_importadas', 'SELECT, INSERT, UPDATE, DELETE')
      OR has_function_privilege(q, 'private.brizu_conferir_linhas_de_clientes(uuid, jsonb)', 'EXECUTE');
  IF v_n > 0 THEN RAISE EXCEPTION 'tabela ou função de dentro aberta'; END IF;

  RAISE NOTICE 'importar-clientes OK';
END $$;

ROLLBACK;
