-- Contatos do Google, migração 20261124001980, com duas lojas (A e B):
--   * a fila por cliente recusa profissional de OUTRA loja com o erro próprio
--     'brizu_contatos_profissional_de_outra_loja', sem gravar nada, nos dois
--     modos (recuperação e gatilho);
--   * salvar o cliente segue funcionando (o gatilho usa o profissional vigente,
--     da própria loja, e chama a fila dentro de um bloco de exceção);
--   * a importação chamada para quem não é o profissional dos Contatos da loja
--     (funcionário conectado) não grava nada e NÃO marca a importação como feita;
--     a do profissional da dona importa e marca;
--   * a rotina agendada não marca o funcionário como importado.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona_a constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_func_a constant uuid := gen_random_uuid();
  v_loja_a uuid;
  v_loja_b uuid;
  v_pro_a uuid;
  v_pro_b uuid;
  v_func uuid;
  v_cli_a uuid;
  v_ok boolean;
  v_n integer;
  v_txt text;
  ESCOPO constant text := 'openid https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona_a, 'prova-loja-a-' || v_dona_a || '@teste.invalid'),
    (v_dona_b, 'prova-loja-b-' || v_dona_b || '@teste.invalid'),
    (v_func_a, 'prova-func-a-' || v_func_a || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova loja A', 'prova-loja-a-' || replace(v_dona_a::text, '-', ''))
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova loja B', 'prova-loja-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja_a, 'Dona A', v_dona_a)
  RETURNING id INTO v_pro_a;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja_b, 'Dona B', v_dona_b)
  RETURNING id INTO v_pro_b;
  -- funcionário da loja A, também conectado ao Google com Contatos
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja_a, 'Funcionário A', v_func_a)
  RETURNING id INTO v_func;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_a, 'Cliente da loja A', '11900001111')
  RETURNING id INTO v_cli_a;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.professional_calendar_tokens
    (professional_id, provider, state, scope, email, refresh_token_enc, contatos_importados_em)
  VALUES
    (v_pro_a, 'google', 'CONNECTED', ESCOPO, 'dona-a@gmail.com', 'enc-a', NULL),
    (v_pro_b, 'google', 'CONNECTED', ESCOPO, 'dona-b@gmail.com', 'enc-b', NULL),
    (v_func, 'google', 'CONNECTED', ESCOPO, 'func-a@gmail.com', 'enc-f', NULL);

  -- ── profissional de outra loja: recusado, nada gravado ──────────────────
  FOR v_ok IN SELECT unnest(ARRAY[true, false]) LOOP
    BEGIN
      PERFORM private.brizu_enfileirar_contato_google(v_loja_a, v_cli_a, v_pro_b, v_ok);
      RAISE EXCEPTION 'profissional da loja B não pode receber cliente da loja A (modo %)', v_ok;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'brizu_contatos_profissional_de_outra_loja' THEN
        RAISE EXCEPTION 'erro errado para profissional de outra loja (modo %): %', v_ok, SQLERRM;
      END IF;
    END;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE aggregate_id = v_cli_a)
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE aggregate_id = v_cli_a) THEN
    RAISE EXCEPTION 'a recusa não pode deixar pedido nem evento gravado';
  END IF;
  -- id que não é profissional nenhum: também recusado
  BEGIN
    PERFORM private.brizu_enfileirar_contato_google(v_loja_a, v_cli_a, gen_random_uuid(), true);
    RAISE EXCEPTION 'profissional inexistente não pode receber cliente';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'brizu_contatos_profissional_de_outra_loja' THEN
      RAISE EXCEPTION 'erro errado para profissional inexistente: %', SQLERRM;
    END IF;
  END;
  -- a reserva do vínculo também recusa profissional de outra loja ou
  -- inexistente: 'negado' e nenhum vínculo gravado
  IF public.brizu_reservar_contato_google(v_cli_a, v_loja_a, v_pro_b, 'dona-b@gmail.com') <> 'negado'
     OR public.brizu_reservar_contato_google(v_cli_a, v_loja_a, gen_random_uuid(), 'x@gmail.com') <> 'negado' THEN
    RAISE EXCEPTION 'a reserva não pode aceitar profissional de outra loja ou inexistente';
  END IF;
  IF EXISTS (SELECT 1 FROM public.client_google_contacts WHERE client_id = v_cli_a) THEN
    RAISE EXCEPTION 'a reserva recusada não pode gravar vínculo';
  END IF;
  -- o da própria loja reserva
  IF public.brizu_reservar_contato_google(v_cli_a, v_loja_a, v_pro_a, 'dona-a@gmail.com') NOT LIKE 'criar:%' THEN
    RAISE EXCEPTION 'o profissional da própria loja deveria reservar';
  END IF;
  DELETE FROM public.client_google_contacts WHERE client_id = v_cli_a;
  -- vínculo antigo gravado com a loja B (dado torto): não é reaproveitado;
  -- recomeça (reconciliar) já na loja A
  INSERT INTO public.client_google_contacts
    (client_id, shop_id, professional_id, conta_google, resource_name, synced_at)
  VALUES (v_cli_a, v_loja_b, v_pro_a, 'dona-a@gmail.com', 'people/c-torto', clock_timestamp());
  v_txt := public.brizu_reservar_contato_google(v_cli_a, v_loja_a, v_pro_a, 'dona-a@gmail.com');
  IF v_txt NOT LIKE 'reconciliar:%'
     OR (SELECT shop_id FROM public.client_google_contacts WHERE client_id = v_cli_a) <> v_loja_a
     OR (SELECT resource_name FROM public.client_google_contacts WHERE client_id = v_cli_a) IS NOT NULL THEN
    RAISE EXCEPTION 'vínculo de outra loja deveria recomeçar na loja certa, sem reaproveitar o contato (%, %)',
      v_txt, (SELECT row(shop_id = v_loja_a, resource_name)::text FROM public.client_google_contacts WHERE client_id = v_cli_a);
  END IF;
  DELETE FROM public.client_google_contacts WHERE client_id = v_cli_a;

  -- sem profissional (nulo): nada a fazer, sem erro e sem gravar
  IF private.brizu_enfileirar_contato_google(v_loja_a, v_cli_a, NULL, true) THEN
    RAISE EXCEPTION 'sem profissional não pode enfileirar';
  END IF;
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE aggregate_id = v_cli_a) THEN
    RAISE EXCEPTION 'sem profissional não pode gravar pedido';
  END IF;
  -- o profissional da própria loja: entra
  IF NOT private.brizu_enfileirar_contato_google(v_loja_a, v_cli_a, v_pro_a, true) THEN
    RAISE EXCEPTION 'o profissional da própria loja deveria enfileirar';
  END IF;
  IF (SELECT payload->>'professional_id' FROM public.outbox_events
       WHERE aggregate_id = v_cli_a AND status = 'PENDING') <> v_pro_a::text THEN
    RAISE EXCEPTION 'o pedido deveria levar o profissional da própria loja';
  END IF;

  -- ── importação: só o profissional dos Contatos da loja marca ─────────────
  DELETE FROM public.outbox_events WHERE tenant_id IN (v_loja_a, v_loja_b);
  DELETE FROM public.domain_events WHERE tenant_id IN (v_loja_a, v_loja_b);
  v_n := public.brizu_enfileirar_contatos_da_loja(v_func, 1000);
  IF v_n <> 0 OR EXISTS (SELECT 1 FROM public.outbox_events WHERE tenant_id = v_loja_a) THEN
    RAISE EXCEPTION 'a importação do funcionário não pode enfileirar (n=%)', v_n;
  END IF;
  IF (SELECT contatos_importados_em FROM public.professional_calendar_tokens WHERE professional_id = v_func) IS NOT NULL THEN
    RAISE EXCEPTION 'a importação do funcionário não aconteceu e não pode ficar marcada como feita';
  END IF;
  v_n := public.brizu_enfileirar_contatos_da_loja(v_pro_a, 1000);
  IF v_n <> 1 OR (SELECT contatos_importados_em FROM public.professional_calendar_tokens WHERE professional_id = v_pro_a) IS NULL THEN
    RAISE EXCEPTION 'a importação da dona deveria enfileirar o cliente e marcar (n=%)', v_n;
  END IF;

  -- ── a rotina agendada também não marca o funcionário ───────────────────
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja_a;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja_a;
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = NULL WHERE professional_id = v_pro_a;
  -- a trava da rotina nesta transação: se a rotina agendada estiver rodando,
  -- espera ela acabar (senão a chamada abaixo desistiria e a prova falharia à toa)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-importar-contatos-google', 0));
  PERFORM public.brizu_importar_contatos_pendentes(false);
  IF NOT EXISTS (SELECT 1 FROM public.outbox_events
                  WHERE tenant_id = v_loja_a AND aggregate_id = v_cli_a AND status = 'PENDING'
                    AND payload->>'professional_id' = v_pro_a::text) THEN
    RAISE EXCEPTION 'a rotina deveria pôr o cliente da dona na fila';
  END IF;
  IF (SELECT contatos_importados_em FROM public.professional_calendar_tokens WHERE professional_id = v_func) IS NOT NULL THEN
    RAISE EXCEPTION 'a rotina não pode marcar o funcionário como importado';
  END IF;
  IF (SELECT contatos_importados_em FROM public.professional_calendar_tokens WHERE professional_id = v_pro_a) IS NULL THEN
    RAISE EXCEPTION 'a rotina deveria importar e marcar a dona';
  END IF;

  -- ── salvar o cliente continua funcionando ────────────────────────────────
  UPDATE public.clients SET name = 'Cliente da loja A (editado)' WHERE id = v_cli_a;
  IF (SELECT name FROM public.clients WHERE id = v_cli_a) <> 'Cliente da loja A (editado)' THEN
    RAISE EXCEPTION 'salvar o cliente não pode falhar';
  END IF;
END;
$$;

ROLLBACK;
