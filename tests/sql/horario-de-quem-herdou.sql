-- Horário de quem herdou o número (20261124003278): marcado há mais de 90 dias numa ficha sem conta, ou mais de
-- 90 dias antes de uma ligação só pelo telefone, não ganha link (nem o já enviado abre), não se confirma pelo "1",
-- não se cancela pelo WhatsApp e a resposta vai para a equipe. Roda numa transação e DESFAZ tudo (ROLLBACK):
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_b constant uuid := gen_random_uuid();   -- herdou o número e ligou só pelo telefone
  v_loja uuid; v_prof uuid; v_serv uuid;
  v_sem uuid; v_rest uuid; v_conv uuid; v_conv_b uuid;
  v_velho uuid; v_novo uuid; v_antes_lig uuid; v_perto uuid; v_dela uuid;
  v_r text;
  h_velho constant text := repeat('a1', 32);
  h_novo constant text := repeat('b2', 32);
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'hh-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_b]) u;
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (v_b, 'phone', '11966665555');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio HH', 'prova-hh-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem Conta', '11977770000') RETURNING id INTO v_sem;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Antiga', '11966665555') RETURNING id INTO v_rest;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_sem, now() + interval '2 days', now() + interval '2 days 1 hour', 'confirmed', 80,
          now() - interval '91 days') RETURNING id INTO v_velho;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_sem, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', 80,
          now() - interval '89 days') RETURNING id INTO v_novo;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_rest, now() + interval '4 days', now() + interval '4 days 1 hour', 'confirmed', 80,
          now() - interval '100 days') RETURNING id INTO v_antes_lig;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_rest, now() + interval '5 days', now() + interval '5 days 1 hour', 'confirmed', 80,
          now() - interval '30 days') RETURNING id INTO v_perto;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_rest, now() + interval '6 days', now() + interval '6 days 1 hour', 'confirmed', 80,
          now() - interval '100 days', v_b) RETURNING id INTO v_dela;
  -- links já enviados antes da regra
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id)
  VALUES (decode(h_velho, 'hex'), v_velho), (decode(h_novo, 'hex'), v_novo);
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status) VALUES (v_loja, '5511977770000', 'open')
  RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status) VALUES (v_loja, '5511966665555', 'open')
  RETURNING id INTO v_conv_b;
  SET LOCAL session_replication_role = origin;
  UPDATE public.clients SET auth_user_id = v_b WHERE id = v_rest;

  IF (SELECT string_agg(x::text, ',' ORDER BY x::text)
        FROM public.brizu_horarios_a_conferir(ARRAY[v_velho, v_novo, v_antes_lig, v_perto, v_dela]) x)
     IS DISTINCT FROM (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(ARRAY[v_velho, v_antes_lig]) x) THEN
    RAISE EXCEPTION 'conjunto a conferir errado';
  END IF;

  -- link: não nasce e o antigo não abre nem age; o recente segue
  IF public.brizu_criar_link_do_horario(v_velho, repeat('c3', 32)) THEN RAISE EXCEPTION 'criou link'; END IF;
  IF NOT public.brizu_criar_link_do_horario(v_perto, repeat('d4', 32)) THEN RAISE EXCEPTION 'recente sem link'; END IF;
  IF public.brizu_horario_pelo_link(h_velho) IS NOT NULL THEN RAISE EXCEPTION 'link antigo abre'; END IF;
  IF public.brizu_link_cancelar(h_velho) <> 'invalido' THEN RAISE EXCEPTION 'link antigo cancela'; END IF;
  IF public.brizu_link_confirmar_presenca(h_velho) THEN RAISE EXCEPTION 'link antigo confirma'; END IF;
  IF public.brizu_horario_pelo_link(h_novo) IS NULL THEN RAISE EXCEPTION 'link recente não abre'; END IF;

  -- WhatsApp: não cancela, não confirma pelo "1", vai para a equipe
  v_r := public.brizu_whatsapp_cancelar(v_loja, '5511977770000', v_velho);
  IF v_r <> 'nao_encontrado' THEN RAISE EXCEPTION 'Sofia cancelou: %', v_r; END IF;
  UPDATE public.appointments SET reminder_24h_sent_at = now() WHERE id = v_velho;
  IF public.brizu_confirmar_presenca(v_loja, '5511977770000') ->> 'resultado' <> 'nada'
     OR (SELECT client_confirmed_at FROM public.appointments WHERE id = v_velho) IS NOT NULL THEN
    RAISE EXCEPTION '"1" confirmou';
  END IF;
  IF NOT public.brizu_resposta_a_conferir(v_loja, '5511977770000', v_conv) THEN RAISE EXCEPTION 'não encaminhou'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_conversations WHERE id = v_conv AND human_requested
                    AND aviso_para_equipe LIKE 'Conferir identidade:%'
                    AND aviso_para_equipe_em >= human_requested_at - interval '1 minute') THEN
    RAISE EXCEPTION 'sem a marca para a equipe';
  END IF;
  -- conversa de outro número não é marcada
  IF public.brizu_resposta_a_conferir(v_loja, '5511977770000', v_conv_b) THEN RAISE EXCEPTION 'marcou outra'; END IF;
  -- sem lembrete de horário a conferir, segue normal
  UPDATE public.appointments SET reminder_24h_sent_at = now() WHERE id = v_perto;
  IF public.brizu_resposta_a_conferir(v_loja, '5511966665555', v_conv_b) THEN RAISE EXCEPTION 'encaminhou à toa'; END IF;
  IF public.brizu_confirmar_presenca(v_loja, '5511966665555') ->> 'resultado' <> 'confirmado' THEN
    RAISE EXCEPTION 'o recente não se confirma';
  END IF;

  -- confirmada pelo estabelecimento: a ficha volta inteira
  UPDATE private.brizu_ficha_ligada SET confirmada_em = now() WHERE client_id = v_rest AND user_id = v_b;
  IF EXISTS (SELECT 1 FROM public.brizu_horarios_a_conferir(ARRAY[v_antes_lig])) THEN
    RAISE EXCEPTION 'confirmada segue restrita';
  END IF;

  IF has_function_privilege('authenticated', 'public.brizu_horarios_a_conferir(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_resposta_a_conferir(uuid, text, uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_horario_a_conferir(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'aberto para a API';
  END IF;
END $$;

ROLLBACK;
