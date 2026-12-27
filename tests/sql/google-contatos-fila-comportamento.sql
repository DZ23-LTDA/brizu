-- Contatos do Google: gatilho do cliente, fila, acessos e recuperação, por
-- COMPORTAMENTO no banco em vigor (correção 11). Substitui as conferências de
-- texto da migração 20261124001300 que ficavam em
-- tests/unit/google-contatos.test.ts e tests/unit/google-reconexao.test.ts.
--   gatilho brizu_contato_google (clients):
--     - cliente novo da loja cujo DONO tem Google com Contatos: um pedido
--       CLIENT_UPSERTED na fila google_contacts, com o profissional do dono;
--     - mudar o nome com pedido pendente: não duplica;
--     - mudar coluna que não é nome/telefone/e-mail/arquivado: nada;
--     - mudar durante o processamento: pedido novo (com os dados novos);
--     - arquivado ou sem nome/telefone/e-mail: nada;
--     - profissional que não é o dono, sem escopo de Contatos ou sem token
--       criptografado: nada;
--     - a fila falhando NUNCA impede salvar o cliente;
--   acessos: o vínculo só para o servidor (service_role), nunca anon/authenticated;
--   brizu_enfileirar_contatos_da_loja: põe na fila quem não tem contato em dia,
--     pula quem já tem, e marca a importação como feita;
--   brizu_importar_contatos_pendentes (recuperação de evento preso):
--     - preso há mais de 5 min: encerrado com 'prazo_vencido_recuperado' e o
--       cliente volta para a fila;
--     - encerrar e repor é TUDO OU NADA: se repor falha, o evento continua
--       PROCESSING para a próxima rodada.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- falha sintética da fila, ligada só para a loja da prova (desfeita no fim)
CREATE FUNCTION pg_temp.prova_fila_falha() RETURNS trigger
LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'prova: fila fora do ar';
END;
$f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_dona3 constant uuid := gen_random_uuid();
  v_loja uuid;
  v_loja_sem_dono uuid;
  v_loja_sem_escopo uuid;
  v_prof uuid;
  v_prof2 uuid;
  v_prof3 uuid;
  v_cli uuid;
  v_cli2 uuid;
  v_cli3 uuid;
  v_cli4 uuid;
  v_ev uuid;
  v_n integer;
  v_txt text;
  v_tipo text;
  r record;
  ESCOPO constant text := 'openid https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-contatos-fila-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-contatos-fila-' || v_dona2 || '@teste.invalid'),
    (v_dona3, 'prova-contatos-fila-' || v_dona3 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova contatos fila', 'prova-contatos-fila-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova contatos sem dono', 'prova-contatos-fila-' || replace(v_dona2::text, '-', ''))
  RETURNING id INTO v_loja_sem_dono;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona3, 'Prova contatos sem escopo', 'prova-contatos-fila-' || replace(v_dona3::text, '-', ''))
  RETURNING id INTO v_loja_sem_escopo;
  -- dono com Google + Contatos
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja, 'Prova contatos (dona)', v_dona) RETURNING id INTO v_prof;
  -- loja 2: o profissional conectado NÃO é o dono
  INSERT INTO public.professionals (shop_id, name)
  VALUES (v_loja_sem_dono, 'Prova contatos (funcionário)') RETURNING id INTO v_prof2;
  -- loja 3: dono conectado, mas sem o escopo de Contatos
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja_sem_escopo, 'Prova contatos (sem escopo)', v_dona3) RETURNING id INTO v_prof3;
  SET LOCAL session_replication_role = origin;

  INSERT INTO public.professional_calendar_tokens
    (professional_id, provider, state, scope, email, refresh_token_enc)
  VALUES
    (v_prof, 'google', 'CONNECTED', ESCOPO, 'dona@gmail.com', 'enc-sintetico'),
    (v_prof2, 'google', 'CONNECTED', ESCOPO, 'func@gmail.com', 'enc-sintetico'),
    (v_prof3, 'google', 'CONNECTED', 'openid https://www.googleapis.com/auth/calendar',
     'sem@gmail.com', 'enc-sintetico');

  -- ── gatilho ──────────────────────────────────────────────────────────────
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente prova fila', '11900002222')
  RETURNING id INTO v_cli;
  SELECT count(*), max(payload->>'professional_id'), max(event_type::text)
    INTO v_n, v_txt, v_tipo
    FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
  IF v_n <> 1 OR v_txt IS DISTINCT FROM v_prof::text OR v_tipo IS DISTINCT FROM 'CLIENT_UPSERTED' THEN
    RAISE EXCEPTION 'cliente novo deveria gerar 1 pedido CLIENT_UPSERTED com o profissional do dono (% / % / %)',
      v_n, v_txt, v_tipo;
  END IF;

  UPDATE public.clients SET name = 'Cliente prova fila 2' WHERE id = v_cli;
  SELECT count(*) INTO v_n FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mudar o nome com pedido pendente não pode duplicar (%)', v_n;
  END IF;

  UPDATE public.clients SET updated_at = clock_timestamp() WHERE id = v_cli;
  SELECT count(*) INTO v_n FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mudar coluna fora de nome/telefone/e-mail/arquivado não pode enfileirar (%)', v_n;
  END IF;

  UPDATE public.outbox_events SET status = 'PROCESSING', claimed_at = clock_timestamp()
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli;
  UPDATE public.clients SET phone = '11900003333' WHERE id = v_cli;
  SELECT count(*) INTO v_n FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mudar durante o processamento deveria gerar um pedido novo (%)', v_n;
  END IF;

  -- e-mail, arquivar e desarquivar (sem pedido pendente antes de cada passo)
  DELETE FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli;
  UPDATE public.clients SET email = 'cliente-prova@teste.invalid' WHERE id = v_cli;
  SELECT count(*) INTO v_n FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mudar o e-mail deveria enfileirar (%)', v_n;
  END IF;
  DELETE FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli;
  UPDATE public.clients SET archived_at = clock_timestamp() WHERE id = v_cli;
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli) THEN
    RAISE EXCEPTION 'arquivar não pode enfileirar';
  END IF;
  UPDATE public.clients SET archived_at = NULL WHERE id = v_cli;
  SELECT count(*) INTO v_n FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'desarquivar deveria enfileirar (%)', v_n;
  END IF;

  INSERT INTO public.clients (shop_id, name, phone, archived_at)
  VALUES (v_loja, 'Arquivado prova fila', '11900004444', clock_timestamp()) RETURNING id INTO v_cli2;
  IF EXISTS (SELECT 1 FROM public.outbox_events
              WHERE channel = 'google_contacts' AND aggregate_id = v_cli2) THEN
    RAISE EXCEPTION 'arquivado não pode enfileirar';
  END IF;
  -- sem nome, telefone nem e-mail: desde a 20261124002390 a ficha nem nasce
  -- (telefone_invalido, gatilho a01); nada vai para a fila
  SELECT count(*) INTO v_n FROM public.outbox_events WHERE channel = 'google_contacts';
  BEGIN
    INSERT INTO public.clients (shop_id, name, phone, email) VALUES (v_loja, '  ', '', NULL);
    RAISE EXCEPTION 'ficha sem telefone não deveria nascer (regra da 2390)';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'telefone_invalido' THEN
      RAISE EXCEPTION 'ficha sem telefone recusada com outro erro: %', SQLERRM;
    END IF;
  END;
  IF (SELECT count(*) FROM public.outbox_events WHERE channel = 'google_contacts') <> v_n THEN
    RAISE EXCEPTION 'ficha sem nome/telefone/e-mail recusada não pode enfileirar';
  END IF;

  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_sem_dono, 'Cliente sem dono', '11900005555') RETURNING id INTO v_cli2;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_sem_escopo, 'Cliente sem escopo', '11900006666') RETURNING id INTO v_cli3;
  IF EXISTS (SELECT 1 FROM public.outbox_events
              WHERE channel = 'google_contacts' AND aggregate_id IN (v_cli2, v_cli3)) THEN
    RAISE EXCEPTION 'profissional que não é o dono, ou sem escopo de Contatos, não pode enfileirar';
  END IF;

  -- sem token criptografado: nada
  UPDATE public.professional_calendar_tokens SET refresh_token_enc = NULL WHERE professional_id = v_prof;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente sem token enc', '11900007777') RETURNING id INTO v_cli2;
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli2) THEN
    RAISE EXCEPTION 'sem token criptografado não pode enfileirar';
  END IF;
  UPDATE public.professional_calendar_tokens SET refresh_token_enc = 'enc-sintetico' WHERE professional_id = v_prof;

  -- ── acessos ──────────────────────────────────────────────────────────────
  FOR r IN
    SELECT papel, verbo
      FROM unnest(ARRAY['anon', 'authenticated']) AS papel,
           unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS verbo
  LOOP
    IF has_table_privilege(r.papel, 'public.client_google_contacts', r.verbo) THEN
      RAISE EXCEPTION 'o vínculo dos contatos não pode ter % para % (só o servidor)', r.verbo, r.papel;
    END IF;
  END LOOP;
  IF NOT (has_table_privilege('service_role', 'public.client_google_contacts', 'SELECT')
          AND has_table_privilege('service_role', 'public.client_google_contacts', 'INSERT')
          AND has_table_privilege('service_role', 'public.client_google_contacts', 'UPDATE')
          AND has_table_privilege('service_role', 'public.client_google_contacts', 'DELETE')
          AND has_table_privilege('service_role', 'public.google_oauth_tentativas', 'SELECT')
          AND has_table_privilege('service_role', 'public.google_oauth_tentativas', 'INSERT')
          AND has_table_privilege('service_role', 'public.google_oauth_tentativas', 'UPDATE')
          AND has_table_privilege('service_role', 'public.google_oauth_tentativas', 'DELETE')) THEN
    RAISE EXCEPTION 'o servidor (service_role) precisa gravar o vínculo e as tentativas';
  END IF;
  IF has_function_privilege('authenticated', 'public.brizu_enfileirar_contatos_da_loja(uuid, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_enfileirar_contatos_da_loja(uuid, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'só o servidor importa os contatos da loja';
  END IF;

  -- ── importação dos clientes antigos ─────────────────────────────────────
  DELETE FROM public.outbox_events WHERE channel = 'google_contacts' AND tenant_id = v_loja;
  -- v_cli já tem contato em dia nesta conta; v_cli3 (novo) não tem
  INSERT INTO public.client_google_contacts
    (client_id, shop_id, professional_id, conta_google, resource_name, synced_at)
  VALUES (v_cli, v_loja, v_prof, 'dona@gmail.com', 'people/c-prova', clock_timestamp() + interval '1 minute');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente antigo', '11900008888') RETURNING id INTO v_cli3;
  -- vínculo que existe mas nunca foi criado no Google (resource_name nulo)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente sem contato criado', '11900008889') RETURNING id INTO v_cli4;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.client_google_contacts
    (client_id, shop_id, professional_id, conta_google, resource_name, synced_at)
  VALUES (v_cli4, v_loja, v_prof, 'dona@gmail.com', NULL, clock_timestamp() + interval '1 minute');
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = NULL WHERE professional_id = v_prof;
  v_n := public.brizu_enfileirar_contatos_da_loja(v_prof, 1000);
  IF NOT EXISTS (SELECT 1 FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli3)
     OR EXISTS (SELECT 1 FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli) THEN
    RAISE EXCEPTION 'importação deveria pôr só o cliente sem contato em dia (n=%)', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.outbox_events WHERE channel = 'google_contacts' AND aggregate_id = v_cli4) THEN
    RAISE EXCEPTION 'vínculo sem resource_name (nunca criado no Google) deveria voltar para a fila';
  END IF;
  IF (SELECT contatos_importados_em FROM public.professional_calendar_tokens WHERE professional_id = v_prof) IS NULL THEN
    RAISE EXCEPTION 'importação sem sobra deveria marcar contatos_importados_em';
  END IF;

  -- ── recuperação de evento preso ─────────────────────────────────────────
  DELETE FROM public.outbox_events WHERE channel = 'google_contacts' AND tenant_id = v_loja;
  DELETE FROM public.client_google_contacts WHERE client_id = v_cli;
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = clock_timestamp() WHERE professional_id = v_prof;
  SET LOCAL session_replication_role = replica;
  -- o evento de domínio existe de verdade (a chave estrangeira é reconferida
  -- ao atualizar uma linha criada nesta mesma transação)
  INSERT INTO public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
  VALUES (v_loja, 'client', v_cli, 'CLIENT_UPSERTED', 'db_trigger', jsonb_build_object('client_id', v_cli))
  RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, payload, status, claimed_at, lease_expires_at, created_at)
  VALUES (v_loja, v_ev, 'CLIENT_UPSERTED', v_cli, 'google_contacts',
          jsonb_build_object('client_id', v_cli, 'professional_id', v_prof),
          'PROCESSING', clock_timestamp() - interval '20 minutes',
          clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '20 minutes')
  RETURNING id INTO v_ev;
  SET LOCAL session_replication_role = origin;

  -- tudo ou nada: repor falhando, o evento continua PROCESSING
  EXECUTE format(
    'CREATE TRIGGER prova_fila_falha BEFORE INSERT ON public.domain_events FOR EACH ROW '
    || 'WHEN (NEW.tenant_id = %L) EXECUTE FUNCTION pg_temp.prova_fila_falha()', v_loja);
  PERFORM public.brizu_importar_contatos_pendentes(false);
  SELECT status, last_error INTO r FROM public.outbox_events WHERE id = v_ev;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'o evento preso % sumiu (deveria continuar PROCESSING)', v_ev;
  END IF;
  IF r.status <> 'PROCESSING' THEN
    RAISE EXCEPTION 'repor falhando deveria desfazer o encerramento (tudo ou nada): % %', r.status, r.last_error;
  END IF;

  -- a fila falhando nunca impede salvar o cliente (o gatilho só avisa)
  BEGIN
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente com fila fora', '11900009999') RETURNING id INTO v_cli2;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a fila falhando impediu salvar o cliente: %', SQLERRM;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = v_cli2) THEN
    RAISE EXCEPTION 'o cliente deveria ter sido salvo mesmo com a fila fora';
  END IF;
  DROP TRIGGER prova_fila_falha ON public.domain_events;

  -- com a fila de volta: encerrado com o motivo próprio e o cliente de novo na fila
  PERFORM public.brizu_importar_contatos_pendentes(false);
  SELECT status, last_error INTO r FROM public.outbox_events WHERE id = v_ev;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'o evento preso % sumiu (deveria ser encerrado, não apagado)', v_ev;
  END IF;
  IF r.status <> 'DEAD_LETTER' OR r.last_error <> 'prazo_vencido_recuperado' THEN
    RAISE EXCEPTION 'preso há mais de 5 min deveria sair com prazo_vencido_recuperado: % %', r.status, r.last_error;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.outbox_events
                  WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING') THEN
    RAISE EXCEPTION 'o cliente do evento preso deveria voltar para a fila';
  END IF;

  -- ── um só pendente por cliente (migração 20261124001910) ────────────────
  -- inserir um segundo pendente direto: o índice único barra
  BEGIN
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, payload)
    SELECT tenant_id, event_id, event_type, aggregate_id, channel, payload
      FROM public.outbox_events
     WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
    RAISE EXCEPTION 'um segundo pendente do mesmo cliente não pode entrar';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  -- nova tentativa (PROCESSING -> PENDING) com um pendente MAIS NOVO na fila:
  -- a antiga sai como substituída, sem erro e sem duplicar
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, payload, status, claim_token, claimed_at)
  SELECT tenant_id, event_id, event_type, aggregate_id, channel, payload, 'PROCESSING',
         gen_random_uuid(), clock_timestamp()
    FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING'
  RETURNING id INTO v_ev;
  SET LOCAL session_replication_role = origin;
  UPDATE public.outbox_events SET status = 'PENDING', attempt_count = attempt_count + 1
   WHERE id = v_ev;
  SELECT status, last_error, claim_token INTO r FROM public.outbox_events WHERE id = v_ev;
  IF NOT FOUND OR r.status <> 'DEAD_LETTER' OR r.last_error <> 'substituido_por_pedido_novo'
     OR r.claim_token IS NOT NULL THEN
    RAISE EXCEPTION 'nova tentativa com pendente mais novo deveria sair como substituída: % %', r.status, r.last_error;
  END IF;
  IF (SELECT count(*) FROM public.outbox_events
       WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING') <> 1 THEN
    RAISE EXCEPTION 'deveria sobrar exatamente um pendente do cliente';
  END IF;
  -- sem pendente mais novo: a nova tentativa volta para a fila normalmente
  DELETE FROM public.outbox_events
   WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING';
  UPDATE public.outbox_events SET status = 'PROCESSING', last_error = NULL WHERE id = v_ev;
  UPDATE public.outbox_events SET status = 'PENDING' WHERE id = v_ev;
  IF (SELECT status FROM public.outbox_events WHERE id = v_ev) <> 'PENDING' THEN
    RAISE EXCEPTION 'nova tentativa sem pendente mais novo deveria voltar para PENDING';
  END IF;

  -- ── o pendente que fica leva o profissional mais novo (20261124001960) ────
  -- v_ev é o pendente de v_cli; ele entrou com um profissional que não é mais
  -- o da conexão (o dono trocou)
  -- identidade do pedido antes (id, event_id, created_at e o resto do payload,
  -- com um campo a mais para provar que só o professional_id muda)
  UPDATE public.outbox_events
     SET payload = payload || jsonb_build_object('marca_da_prova', 'fica')
   WHERE id = v_ev;
  SELECT event_id::text || '|' || created_at::text || '|' || (payload - 'professional_id')::text
    INTO v_txt FROM public.outbox_events WHERE id = v_ev;
  FOR v_tipo IN SELECT unnest(ARRAY['recuperacao', 'gatilho', 'importacao', 'importacao-ja-concluida']) LOOP
    UPDATE public.outbox_events
       SET payload = jsonb_set(payload, '{professional_id}', to_jsonb(gen_random_uuid()))
     WHERE id = v_ev;
    IF v_tipo IN ('recuperacao', 'gatilho') THEN
      IF private.brizu_enfileirar_contato_google(v_loja, v_cli, v_prof, v_tipo = 'recuperacao') THEN
        RAISE EXCEPTION 'com pendente na fila, a fila por cliente (%) não pode criar outro', v_tipo;
      END IF;
    ELSE
      UPDATE public.professional_calendar_tokens
         SET contatos_importados_em = CASE WHEN v_tipo = 'importacao' THEN NULL ELSE clock_timestamp() END
       WHERE professional_id = v_prof;
      PERFORM public.brizu_enfileirar_contatos_da_loja(v_prof, 1000);
    END IF;
    IF (SELECT count(*) FROM public.outbox_events
         WHERE channel = 'google_contacts' AND aggregate_id = v_cli AND status = 'PENDING') <> 1 THEN
      RAISE EXCEPTION '(%) não pode duplicar o pendente do cliente', v_tipo;
    END IF;
    IF (SELECT payload->>'professional_id' FROM public.outbox_events WHERE id = v_ev) IS DISTINCT FROM v_prof::text THEN
      RAISE EXCEPTION 'o pendente que fica (%) deveria levar o profissional atual', v_tipo;
    END IF;
    IF (SELECT event_id::text || '|' || created_at::text || '|' || (payload - 'professional_id')::text
          FROM public.outbox_events WHERE id = v_ev) IS DISTINCT FROM v_txt THEN
      RAISE EXCEPTION 'o pendente que fica (%) deveria ser o mesmo pedido, mudando só o professional_id', v_tipo;
    END IF;
  END LOOP;

  -- nova tentativa do consumidor (PROCESSING -> PENDING), feita com o papel
  -- REAL do consumidor (service_role), sem pendente mais novo: volta com o
  -- profissional vigente da loja
  UPDATE public.outbox_events
     SET status = 'PROCESSING',
         payload = jsonb_set(payload, '{professional_id}', to_jsonb(gen_random_uuid()))
   WHERE id = v_ev;
  SET LOCAL ROLE service_role;
  UPDATE public.outbox_events SET status = 'PENDING', attempt_count = attempt_count + 1 WHERE id = v_ev;
  RESET ROLE;
  IF (SELECT status::text || '|' || (payload->>'professional_id') FROM public.outbox_events WHERE id = v_ev)
     IS DISTINCT FROM 'PENDING|' || v_prof::text THEN
    RAISE EXCEPTION 'a nova tentativa deveria voltar para a fila com o profissional vigente';
  END IF;
END;
$$;

ROLLBACK;
