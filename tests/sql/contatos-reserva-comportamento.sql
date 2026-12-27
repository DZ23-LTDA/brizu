-- Comportamento das reservas de contato do Google no banco EM VIGOR (correção
-- 11, item 3). O teste TS (tests/unit/google-contatos-sincronizar.test.ts)
-- prova como o servidor reage a cada resposta; aqui as próprias funções são
-- executadas, com dados criados na transação:
--   brizu_reservar_contato_google
--     - cliente de OUTRA loja: 'negado', nada reservado;
--     - primeira vez: 'criar' com a senha da linha nova;
--     - reserva viva (menos de 60 s, sem contato): 'ocupado', senha intacta;
--     - reserva vencida sem contato: 'reconciliar' com senha NOVA;
--     - contato salvo, mesmo profissional e conta: 'atualizar' com a mesma senha;
--     - outra conta (ou outro profissional): 'reconciliar', contato esquecido,
--       senha nova e a conta normalizada (minúsculas, sem espaços);
--   brizu_renovar_reserva_contato
--     - só renova a reserva desta senha e sem contato salvo;
--   só o servidor (service_role) executa as duas.
--
-- Complementa supabase/verificacoes/contatos-google-corrida.sql (gravações
-- condicionadas à senha depois de trocar de conta).
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_outra_loja uuid;
  v_prof uuid;
  v_outro_prof uuid;
  v_cli uuid;
  v_res text;
  v_senha uuid;
  v_senha2 uuid;
  r record;
  v_ok boolean;
  v_fn text;
  v_papel text;
  v_antes timestamptz;
  v_dona constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
BEGIN
  -- Dados PRÓPRIOS, criados aqui e desfeitos no fim (serve também para o banco
  -- descartável do CI, que começa vazio): duas lojas, dois profissionais e um
  -- cliente (gatilhos desligados só aqui).
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-reserva-contato-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova reserva contato', 'prova-reserva-contato-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona2, 'prova-reserva-contato-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova reserva contato (outra)', 'prova-reserva-contato-' || replace(v_dona2::text, '-', ''))
  RETURNING id INTO v_outra_loja;
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja, 'Prova reserva contato (dona)', v_dona)
  RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name)
  VALUES (v_loja, 'Prova reserva contato')
  RETURNING id INTO v_outro_prof;
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'Cliente prova reserva', '11900001111')
  RETURNING id INTO v_cli;
  SET LOCAL session_replication_role = origin;

  -- cliente de OUTRA loja: negado, nada reservado
  v_res := public.brizu_reservar_contato_google(v_cli, v_outra_loja, v_prof, 'a@gmail.com');
  IF v_res IS DISTINCT FROM 'negado'
     OR EXISTS (SELECT 1 FROM public.client_google_contacts WHERE client_id = v_cli) THEN
    RAISE EXCEPTION 'cliente de outra loja deveria dar negado sem reservar: %', v_res;
  END IF;

  -- primeira vez: criar, com a senha da linha nova (conta normalizada)
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, '  A@Gmail.com ');
  SELECT * INTO r FROM public.client_google_contacts WHERE client_id = v_cli;
  IF v_res IS DISTINCT FROM 'criar:' || r.reserva::text
     OR r.shop_id <> v_loja OR r.professional_id <> v_prof
     OR r.conta_google <> 'a@gmail.com' OR r.resource_name IS NOT NULL THEN
    RAISE EXCEPTION 'primeira reserva deveria ser criar com a linha da loja e conta normalizada: % / %',
      v_res, row_to_json(r);
  END IF;
  v_senha := r.reserva;

  -- reserva viva: ocupado, senha intacta e SEM estender o prazo (uma reserva
  -- morta não pode ser mantida viva por quem só pergunta)
  UPDATE public.client_google_contacts
     SET reservado_em = clock_timestamp() - interval '30 seconds'
   WHERE client_id = v_cli
  RETURNING reservado_em INTO v_antes;
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, 'a@gmail.com');
  SELECT * INTO r FROM public.client_google_contacts WHERE client_id = v_cli;
  IF v_res IS DISTINCT FROM 'ocupado' OR r.reserva <> v_senha OR r.reservado_em <> v_antes THEN
    RAISE EXCEPTION 'reserva viva deveria dar ocupado sem trocar a senha nem o prazo: % / %',
      v_res, row_to_json(r);
  END IF;

  -- renovar: só a senha certa e sem contato salvo; a certa estende o prazo
  IF public.brizu_renovar_reserva_contato(v_cli, gen_random_uuid()) THEN
    RAISE EXCEPTION 'renovar com outra senha não pode dar certo';
  END IF;
  IF (SELECT reservado_em FROM public.client_google_contacts WHERE client_id = v_cli) <> v_antes THEN
    RAISE EXCEPTION 'renovar com outra senha mudou o prazo';
  END IF;
  -- (em dois passos: a ordem de avaliação de um OR não é garantida)
  v_ok := public.brizu_renovar_reserva_contato(v_cli, v_senha);
  IF NOT v_ok
     OR (SELECT reservado_em FROM public.client_google_contacts WHERE client_id = v_cli) <= v_antes THEN
    RAISE EXCEPTION 'renovar com a senha certa deveria dar certo e estender o prazo';
  END IF;

  -- reserva vencida sem contato: reconciliar com senha NOVA e prazo renovado
  UPDATE public.client_google_contacts
     SET reservado_em = clock_timestamp() - interval '61 seconds'
   WHERE client_id = v_cli
  RETURNING reservado_em INTO v_antes;
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, 'a@gmail.com');
  SELECT * INTO r FROM public.client_google_contacts WHERE client_id = v_cli;
  v_senha2 := r.reserva;
  IF v_res IS DISTINCT FROM 'reconciliar:' || v_senha2::text OR v_senha2 = v_senha
     OR r.reservado_em <= v_antes THEN
    RAISE EXCEPTION 'reserva vencida deveria dar reconciliar com senha nova e prazo renovado: % (antiga %)',
      v_res, v_senha;
  END IF;
  -- e logo em seguida está viva de novo: outro processador recebe ocupado
  IF public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, 'a@gmail.com') IS DISTINCT FROM 'ocupado' THEN
    RAISE EXCEPTION 'reserva recém-reconciliada deveria estar viva (ocupado)';
  END IF;
  -- a senha antiga perdeu o direito de renovar
  IF public.brizu_renovar_reserva_contato(v_cli, v_senha) THEN
    RAISE EXCEPTION 'a senha antiga não pode renovar depois de reconciliar';
  END IF;
  v_senha := v_senha2;

  -- contato salvo: atualizar com a mesma senha; renovar não vale mais
  UPDATE public.client_google_contacts
     SET resource_name = 'people/prova', etag = 'e1'
   WHERE client_id = v_cli;
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, 'A@gmail.com');
  IF v_res IS DISTINCT FROM 'atualizar:' || v_senha::text THEN
    RAISE EXCEPTION 'contato salvo deveria dar atualizar com a mesma senha: %', v_res;
  END IF;
  IF public.brizu_renovar_reserva_contato(v_cli, v_senha) THEN
    RAISE EXCEPTION 'renovar não pode valer com o contato já salvo';
  END IF;

  -- outra conta: reconciliar, contato esquecido, senha nova
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_prof, 'b@gmail.com');
  SELECT * INTO r FROM public.client_google_contacts WHERE client_id = v_cli;
  IF v_res IS DISTINCT FROM 'reconciliar:' || r.reserva::text OR r.reserva = v_senha
     OR r.conta_google <> 'b@gmail.com' OR r.resource_name IS NOT NULL OR r.etag IS NOT NULL THEN
    RAISE EXCEPTION 'outra conta deveria reconciliar esquecendo o contato: % / %', v_res, row_to_json(r);
  END IF;
  v_senha := r.reserva;

  -- outro profissional (mesma conta): também reconcilia, com o profissional novo
  UPDATE public.client_google_contacts SET resource_name = 'people/prova2' WHERE client_id = v_cli;
  v_res := public.brizu_reservar_contato_google(v_cli, v_loja, v_outro_prof, 'b@gmail.com');
  SELECT * INTO r FROM public.client_google_contacts WHERE client_id = v_cli;
  IF v_res IS DISTINCT FROM 'reconciliar:' || r.reserva::text OR r.reserva = v_senha
     OR r.professional_id <> v_outro_prof OR r.resource_name IS NOT NULL THEN
    RAISE EXCEPTION 'outro profissional deveria reconciliar: % / %', v_res, row_to_json(r);
  END IF;

  -- uma linha por cliente, sempre
  IF (SELECT count(*) FROM public.client_google_contacts WHERE client_id = v_cli) <> 1 THEN
    RAISE EXCEPTION 'o cliente deveria ter exatamente um vínculo';
  END IF;

  -- só o servidor executa
  FOREACH v_fn IN ARRAY ARRAY[
    'public.brizu_reservar_contato_google(uuid, uuid, uuid, text)',
    'public.brizu_renovar_reserva_contato(uuid, uuid)'
  ] LOOP
    FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_papel, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% não pode executar %', v_papel, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role deveria executar %', v_fn;
    END IF;
  END LOOP;

  RAISE NOTICE 'reservas de contato do Google (comportamento) OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-reserva-contato-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-reserva-contato-%')
     OR EXISTS (SELECT 1 FROM public.professionals WHERE name LIKE 'Prova reserva contato%')
     OR EXISTS (SELECT 1 FROM public.clients WHERE name = 'Cliente prova reserva') THEN
    RAISE EXCEPTION 'a prova das reservas de contato deixou dados para trás';
  END IF;
END $$;
