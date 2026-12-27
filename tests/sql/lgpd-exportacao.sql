-- Exportação dos dados do titular (LGPD, migração 20261124002480,
-- public.exportar_dados_do_titular). Roda como supabase_admin (ver
-- scripts/test-db-local.mjs); a função é chamada com o papel service_role, o
-- único que a executa.
--   T (titular): ficha na loja 1 por auth_user_id e na loja 2 por user_id
--     (as duas entram), agendamento feito logado na ficha de P (entra só com
--     os fatos, sem nome nem telefone de P), consentimento, NPS, avaliação,
--     pagamento, pacote, assinatura, fidelidade, fila, push, aparelho, passkey;
--   D (dona da loja 1, cliente da loja 2): recebe a ficha dela e o vínculo de
--     dona; NADA dos clientes da loja dela (P, T);
--   E (conta sem nada): arquivo só com a conta;
--   nenhuma nota interna, credencial, token, id ou URL do provedor de pagamento
--     sai (marcadores SEGREDO-*);
--   espelho do predicado: os agendamentos exportados são exatamente os que
--     eh_agendamento_do_usuario dá à conta;
--   limite: 3 por hora; o 4º devolve 'limite' sem dado; o registro em
--     platform_audit_log não guarda conteúdo;
--   ACL: anon e authenticated não executam a função nem forjam o registro.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- chama a exportação como o servidor (service_role)
CREATE FUNCTION pg_temp.exporta(_quem text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  v := public.exportar_dados_do_titular(pg_temp.id(_quem), '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  RETURN v;
END $f$;
-- tenta um comando com um papel da API; devolve 'ok' ou o SQLSTATE
CREATE FUNCTION pg_temp.tenta_como(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', _papel)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql;
    RESET ROLE;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLSTATE;
  END;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_t uuid := gen_random_uuid(); v_p uuid := gen_random_uuid();
  v_d uuid := gen_random_uuid(); v_e uuid := gen_random_uuid();
  v_l1 uuid; v_l2 uuid; v_prof1 uuid; v_prof2 uuid; v_serv1 uuid; v_serv2 uuid;
  v_ft1 uuid; v_ft2 uuid; v_fp uuid; v_fd uuid; v_pac uuid; v_a uuid;
  v_ini timestamptz := date_trunc('hour', now()) + interval '6 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-lgpd-exportacao-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_t, v_p, v_d, v_e]) AS u;
  INSERT INTO public.profiles (id, full_name, phone)
  VALUES (v_t, 'Titular Da Prova', '11933330001'), (v_d, 'Dona Da Prova', '11933330003')
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, phone, email)
  VALUES (ARRAY['barbearia'], v_d, 'Prova LGPD Loja Um', 'prova-lgpd-um-' || replace(v_d::text, '-', ''),
          now() + interval '10 days', '1130000001', 'loja-um@teste.invalid')
  RETURNING id INTO v_l1;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, phone)
  VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova LGPD Loja Dois', 'prova-lgpd-dois-' || replace(v_t::text, '-', ''),
          now() + interval '10 days', '1130000002')
  RETURNING id INTO v_l2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_l1, v_d, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_l1, 'Prof Um', true) RETURNING id INTO v_prof1;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_l2, 'Prof Dois', true) RETURNING id INTO v_prof2;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_l1, 'Corte Um', 50, 30) RETURNING id INTO v_serv1;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_l2, 'Corte Dois', 60, 45) RETURNING id INTO v_serv2;

  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, notes, stripe_customer_id, default_payment_method_id, reliability_score)
  VALUES (v_l1, 'Titular Ficha Um', '11933330001', v_t, 'SEGREDO-NOTA-FICHA', 'SEGREDO-STRIPE-CUS', 'SEGREDO-PM', 87)
  RETURNING id INTO v_ft1;
  INSERT INTO public.clients (shop_id, name, phone, user_id)
  VALUES (v_l2, 'Titular Ficha Dois', '11933330011', v_t) RETURNING id INTO v_ft2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, notes)
  VALUES (v_l1, 'PESSOA-ALHEIA', '11944449999', v_p, 'SEGREDO-NOTA-ALHEIA') RETURNING id INTO v_fp;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_l2, 'Dona Cliente Na Dois', '11933330003', v_d) RETURNING id INTO v_fd;
  INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto)
  VALUES (v_ft1, v_l1, 'SEGREDO-OBSERVACAO-DA-EQUIPE');
  -- 1904 = ano não informado: o ano não pode sair na exportação (20261124003143)
  UPDATE public.clients SET birthday = '1904-03-05' WHERE id = v_ft1;
  UPDATE public.clients SET birthday = '1990-03-05' WHERE id = v_ft2;
  INSERT INTO ids VALUES ('t', v_t), ('p', v_p), ('d', v_d), ('e', v_e), ('l1', v_l1), ('l2', v_l2),
    ('ft1', v_ft1), ('ft2', v_ft2), ('fp', v_fp), ('fd', v_fd);

  -- agendamentos de T (ficha 1 e ficha 2), de P (feito por P) e o que T fez
  -- logado na ficha de P (agendado_por)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
                                   notes, cancellation_reason, check_in_token, google_event_id)
  VALUES (v_l1, v_prof1, v_serv1, v_ft1, v_ini, v_ini + interval '30 minutes', 'confirmed', 50,
          'SEGREDO-NOTA-AGENDA', 'SEGREDO-MOTIVO', 'SEGREDO-CHECKIN', 'SEGREDO-GOOGLE')
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_t1', v_a);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_l2, v_prof2, v_serv2, v_ft2, v_ini + interval '1 day', v_ini + interval '1 day 45 minutes', 'confirmed', 60)
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_t2', v_a);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_l1, v_prof1, v_serv1, v_fp, v_ini + interval '2 hours', v_ini + interval '150 minutes', 'confirmed', 50)
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_p', v_a);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_l1, v_prof1, v_serv1, v_fp, v_ini + interval '3 hours', v_ini + interval '210 minutes', 'confirmed', 50, v_t)
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_t_na_p', v_a);

  INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, notes, actor_user_id)
  VALUES (v_l1, v_ft1, 'marketing', 'termo-mkt', 'v1', 'accepted', now(), 'SEGREDO-NOTA-CONSENT', v_d),
         (v_l1, v_fp, 'marketing', 'termo-mkt', 'v1', 'accepted', now(), NULL, v_d);
  -- a prova do consentimento (2910): origem e texto aceito; o da outra pessoa não sai
  INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, notes, actor_user_id, origem, texto_apresentado, created_at)
  VALUES (v_l1, v_ft1, 'marketing', 'aceite-no-app', '1', 'accepted', now(), 'SEGREDO-NOTA-CONSENT-APP', v_t, 'app', 'TEXTO-ACEITO-DO-TITULAR', now() + interval '1 second'),
         (v_l1, v_fp, 'marketing', 'aceite-no-link', '1', 'accepted', now(), 'SEGREDO-NOTA-CONSENT-ALHEIA', v_p, 'link', 'TEXTO-ALHEIO-NAO-SAI', now() + interval '1 second');
  INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, revoked_at, notes, origem, texto_apresentado, created_at)
  VALUES (v_l1, v_ft1, 'marketing', 'pedido-por-whatsapp', '1', 'revoked', now() + interval '2 seconds', 'SEGREDO-NOTA-CONSENT-SAIR', 'whatsapp', 'TEXTO-EM-REVOGADO-NAO-SAI', now() + interval '2 seconds');
  INSERT INTO public.nps_responses (shop_id, client_id, score, comment)
  VALUES (v_l1, v_ft1, 9, 'Comentario do titular'), (v_l1, v_fp, 2, 'COMENTARIO-ALHEIO');
  INSERT INTO public.shop_reviews (shop_id, user_id, author_name, rating, comment)
  VALUES (v_l1, v_t, 'Titular', 5, 'Avaliacao do titular'), (v_l1, v_p, 'PESSOA-ALHEIA', 1, 'AVALIACAO-ALHEIA');
  INSERT INTO public.customer_payments (shop_id, client_id, appointment_id, customer_name, service_name, amount_cents, method, status, provider,
                                        provider_payment_id, provider_checkout_session_id, provider_charge_id, provider_checkout_url,
                                        provider_br_code, failure_reason, stripe_destination_account, stripe_checkout_params, idempotency_key, platform_fee_cents)
  VALUES (v_l1, v_ft1, pg_temp.id('apt_t1'), 'Titular Ficha Um', 'Corte Um', 5000, 'PIX', 'PAID', 'WOOVI',
          'SEGREDO-PROV-PAG', 'SEGREDO-PROV-SESSAO', 'SEGREDO-PROV-COBRANCA', 'https://SEGREDO-PROV-URL.invalid',
          'SEGREDO-PROV-BRCODE', 'SEGREDO-FALHA', 'SEGREDO-PROV-DESTINO', '{"x":"SEGREDO-PROV-PARAMS"}', 'SEGREDO-IDEMP', 123),
         (v_l1, v_fp, pg_temp.id('apt_p'), 'PESSOA-ALHEIA', 'Corte Um', 5000, 'PIX', 'PAID', 'WOOVI',
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0);
  INSERT INTO public.service_packages (shop_id, name) VALUES (v_l1, 'Pacote Prova') RETURNING id INTO v_pac;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, price_paid_cents)
  VALUES (v_l1, v_ft1, v_pac, 5, 20000), (v_l1, v_fp, v_pac, 5, 20000);
  INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price_cents, cycle, status)
  VALUES (v_l1, v_ft1, 'Plano Prova', 9900, 'monthly', 'active'), (v_l1, v_fp, 'Plano Alheio', 9900, 'monthly', 'active');
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason, created_by)
  VALUES (v_l1, v_ft1, 'earn_points', 10, 'SEGREDO-NOTA-FIDELIDADE', v_d), (v_l1, v_fp, 'earn_points', 99, NULL, v_d);
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end, status, notes)
  VALUES (v_l1, v_ft1, v_ini, v_ini + interval '2 hours', 'waiting', 'SEGREDO-NOTA-FILA'),
         (v_l1, v_fp, v_ini, v_ini + interval '2 hours', 'waiting', NULL);
  INSERT INTO public.push_subscriptions (user_id, shop_id, endpoint, p256dh, auth, user_agent)
  VALUES (v_t, v_l1, 'https://SEGREDO-PUSH-ENDPOINT.invalid', 'SEGREDO-PUSH-P256', 'SEGREDO-PUSH-AUTH', 'Navegador Prova'),
         (v_p, v_l1, 'https://push-alheio.invalid', 'x', 'y', 'NAVEGADOR-ALHEIO');
  INSERT INTO public.device_tokens (tenant_id, user_id, token, platform)
  VALUES (v_l1, v_t, 'SEGREDO-TOKEN-APARELHO', 'android');
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key, device_name)
  VALUES (v_t, 'SEGREDO-PASSKEY-ID', 'SEGREDO-PASSKEY-CHAVE', 'Celular Prova');
  INSERT INTO public.account_deletion_requests (user_id, tipo, status, desistencia)
  VALUES (v_t, 'pendente', 'cancelada', 'mudei de ideia');
  SET LOCAL session_replication_role = origin;
END $$;

-- ACL: só service_role executa; ninguém da API forja o registro do limite
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.exportar_dados_do_titular(uuid, text, text)', 'EXECUTE'),
    'anon executa exportar_dados_do_titular');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('authenticated', 'public.exportar_dados_do_titular(uuid, text, text)', 'EXECUTE'),
    'authenticated executa exportar_dados_do_titular');
  PERFORM pg_temp.confere(
    has_function_privilege('service_role', 'public.exportar_dados_do_titular(uuid, text, text)', 'EXECUTE'),
    'service_role não executa exportar_dados_do_titular');
  PERFORM pg_temp.confere(
    (SELECT prosecdef AND proconfig @> ARRAY['search_path=""']
       FROM pg_proc WHERE oid = 'public.exportar_dados_do_titular(uuid, text, text)'::regprocedure),
    'exportar_dados_do_titular sem SECURITY DEFINER ou com search_path aberto');
  v := pg_temp.tenta_como('authenticated', pg_temp.id('t'),
         format('SELECT public.exportar_dados_do_titular(%L)', pg_temp.id('p')));
  PERFORM pg_temp.confere(v = '42501', 'authenticated chamou a exportação de outra conta: ' || v);
  v := pg_temp.tenta_como('authenticated', pg_temp.id('t'),
         format('SELECT public.exportar_dados_do_titular(%L)', pg_temp.id('t')));
  PERFORM pg_temp.confere(v = '42501', 'authenticated chamou a exportação direto (pula o servidor): ' || v);
  v := pg_temp.tenta_como('anon', NULL,
         format('SELECT public.exportar_dados_do_titular(%L)', pg_temp.id('t')));
  PERFORM pg_temp.confere(v = '42501', 'anon chamou a exportação: ' || v);
  -- gastar o limite de outra pessoa forjando registros
  v := pg_temp.tenta_como('authenticated', pg_temp.id('p'),
         format($q$INSERT INTO public.platform_audit_log (action, actor_id, target_user_id)
                   VALUES ('lgpd.exportacao_dados', %L, %L)$q$, pg_temp.id('p'), pg_temp.id('t')));
  PERFORM pg_temp.confere(v = '42501', 'authenticated forjou um registro de exportação de outra conta: ' || v);
  PERFORM pg_temp.confere(
    NOT has_table_privilege('authenticated', 'public.platform_audit_log', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.platform_audit_log', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.platform_audit_log', 'DELETE')
    AND NOT has_table_privilege('anon', 'public.platform_audit_log', 'INSERT'),
    'a API ainda tem escrita em platform_audit_log (o contador do limite)');
  PERFORM pg_temp.confere(has_table_privilege('authenticated', 'public.platform_audit_log', 'SELECT'),
    'super_admin perdeu a leitura do registro');
END $$;

-- entrada inválida
DO $$
DECLARE v text;
BEGIN
  BEGIN
    PERFORM public.exportar_dados_do_titular(NULL);
    v := 'passou';
  EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
  PERFORM pg_temp.confere(v = 'titular_obrigatorio', 'titular nulo não recusado: ' || v);
  BEGIN
    PERFORM public.exportar_dados_do_titular(gen_random_uuid());
    v := 'passou';
  EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
  PERFORM pg_temp.confere(v = 'titular_inexistente', 'conta inexistente não recusada: ' || v);
END $$;

-- conteúdo do titular
DO $$
DECLARE
  r jsonb; a jsonb; txt text; v_apts uuid[]; v_espelho uuid[];
BEGIN
  UPDATE public.appointments SET preco_a_confirmar = true WHERE id = pg_temp.id('apt_t1');
  r := pg_temp.exporta('t');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok', 'exportação de T não saiu: ' || coalesce(r::text, 'nulo'));
  a := r->'arquivo';
  txt := a::text;

  PERFORM pg_temp.confere(a->'conta'->>'email' = 'prova-lgpd-exportacao-' || pg_temp.id('t') || '@teste.invalid',
    'conta sem o e-mail do titular');
  PERFORM pg_temp.confere(a->'conta'->>'nome' = 'Titular Da Prova', 'conta sem o nome do perfil');
  PERFORM pg_temp.confere(jsonb_array_length(a->'fichas') = 2, 'fichas pelos dois vínculos: ' || (a->'fichas')::text);
  PERFORM pg_temp.confere(
    (SELECT array_agg((f->>'ficha_id')::uuid ORDER BY f->>'ficha_id') FROM jsonb_array_elements(a->'fichas') f)
      = (SELECT array_agg(x ORDER BY x::text) FROM unnest(ARRAY[pg_temp.id('ft1'), pg_temp.id('ft2')]) x),
    'fichas exportadas não são as do titular');
  PERFORM pg_temp.confere(
    (SELECT (f->>'pontuacao_de_confiabilidade')::int FROM jsonb_array_elements(a->'fichas') f
      WHERE (f->>'ficha_id')::uuid = pg_temp.id('ft1')) = 87,
    'pontuação de confiabilidade ausente (art. 20)');
  PERFORM pg_temp.confere(a->'sobre'->>'pontuacao_de_confiabilidade' IS NOT NULL, 'sem a explicação da pontuação');

  -- agendamentos: os das fichas e o feito na ficha de P, nunca o de P
  SELECT array_agg((x->>'agendamento_id')::uuid ORDER BY x->>'agendamento_id') INTO v_apts
    FROM jsonb_array_elements(a->'agendamentos') x;
  PERFORM pg_temp.confere(
    v_apts = (SELECT array_agg(x ORDER BY x::text)
                FROM unnest(ARRAY[pg_temp.id('apt_t1'), pg_temp.id('apt_t2'), pg_temp.id('apt_t_na_p')]) x),
    'agendamentos do titular errados: ' || coalesce(v_apts::text, 'nenhum'));
  PERFORM pg_temp.confere(
    (SELECT x->>'vinculo' = 'agendado_por_voce' AND x->'ficha_id' = 'null'::jsonb
       FROM jsonb_array_elements(a->'agendamentos') x
      WHERE (x->>'agendamento_id')::uuid = pg_temp.id('apt_t_na_p')),
    'agendamento na ficha alheia sai com vínculo ou id da ficha');
  PERFORM pg_temp.confere(
    (SELECT array_agg((x->>'agendamento_id')::uuid) FROM jsonb_array_elements(a->'agendamentos') x
      WHERE (x->>'preco_a_confirmar')::boolean) = ARRAY[pg_temp.id('apt_t1')],
    'valor ainda a confirmar não sai marcado');

  -- espelho do predicado do /app (eh_agendamento_do_usuario sob o JWT de T)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('t'), 'role', 'authenticated')::text, true);
  SELECT array_agg(ap.id ORDER BY ap.id::text) INTO v_espelho
    FROM public.appointments ap
   WHERE public.eh_agendamento_do_usuario(ap.client_id, ap.agendado_por);
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere(v_apts = v_espelho,
    'exportação diverge de eh_agendamento_do_usuario: ' || coalesce(v_espelho::text, 'nenhum'));

  -- uma linha de cada seção do titular, nenhuma de P
  PERFORM pg_temp.confere(jsonb_array_length(a->'consentimentos') = 3, 'consentimentos: ' || (a->'consentimentos')::text);
  -- prova do consentimento: de onde veio, o texto como foi gravado e a revogação pelo SAIR
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(a->'consentimentos') x
                            WHERE x->>'origem' = 'app' AND x->>'texto_aceito' = 'TEXTO-ACEITO-DO-TITULAR'
                              AND x->>'situacao' = 'accepted') = 1, 'consentimento: origem app e texto aceito: ' || (a->'consentimentos')::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(a->'consentimentos') x
                            WHERE x->>'origem' = 'whatsapp' AND x->>'situacao' = 'revoked'
                              AND x->>'revogado_em' IS NOT NULL AND x->>'texto_aceito' IS NULL) = 1, 'consentimento: revogação pelo SAIR: ' || (a->'consentimentos')::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(a->'consentimentos') x
                            WHERE x->>'origem' IS NULL AND x->>'texto_aceito' IS NULL) = 1, 'consentimento antigo sem origem');
  PERFORM pg_temp.confere(a::text NOT LIKE '%TEXTO-ALHEIO-NAO-SAI%' AND a::text NOT LIKE '%SEGREDO-NOTA-CONSENT-%' AND a::text NOT LIKE '%TEXTO-EM-REVOGADO-NAO-SAI%',
    'exportação vazou texto de outra pessoa ou anotação interna do consentimento');
  PERFORM pg_temp.confere(jsonb_array_length(a->'avaliacoes_nps') = 1, 'nps: ' || (a->'avaliacoes_nps')::text);
  PERFORM pg_temp.confere(jsonb_array_length(a->'avaliacoes_das_lojas') = 1, 'avaliações: ' || (a->'avaliacoes_das_lojas')::text);
  PERFORM pg_temp.confere(jsonb_array_length(a->'pagamentos') = 1, 'pagamentos: ' || (a->'pagamentos')::text);
  PERFORM pg_temp.confere(jsonb_array_length(a->'pacotes') = 1, 'pacotes');
  PERFORM pg_temp.confere(jsonb_array_length(a->'assinaturas') = 1, 'assinaturas');
  PERFORM pg_temp.confere(jsonb_array_length(a->'fidelidade') = 1, 'fidelidade');
  PERFORM pg_temp.confere(jsonb_array_length(a->'fila_de_espera') = 1, 'fila de espera');
  PERFORM pg_temp.confere(jsonb_array_length(a->'canais'->'navegadores_com_aviso') = 1, 'push');
  PERFORM pg_temp.confere(jsonb_array_length(a->'canais'->'aparelhos_com_aviso') = 1, 'aparelhos');
  PERFORM pg_temp.confere(jsonb_array_length(a->'canais'->'chaves_de_acesso') = 1, 'passkeys');
  PERFORM pg_temp.confere(jsonb_array_length(a->'pedidos_de_exclusao') = 1, 'pedidos de exclusão');

  -- aniversário sem ano não sai como 1904; com ano, sai inteiro (20261124003143)
  PERFORM pg_temp.confere(position('1904-03-05' IN txt) = 0 AND position('05/03 (ano não informado)' IN txt) > 0
    AND position('1990-03-05' IN txt) > 0, 'aniversário na exportação');
  -- nada de outra pessoa, de nota interna, de credencial nem do provedor
  PERFORM pg_temp.confere(position('SEGREDO' IN txt) = 0,
    'arquivo vaza nota interna, credencial ou id do provedor: ' || substring(txt FROM position('SEGREDO' IN txt) - 40 FOR 90));
  PERFORM pg_temp.confere(position('PESSOA-ALHEIA' IN txt) = 0 AND position('11944449999' IN txt) = 0
    AND position('ALHEI' IN upper(txt)) = 0 AND position(pg_temp.id('fp')::text IN txt) = 0,
    'arquivo de T traz dado de P (nome, telefone, comentário ou id da ficha)');
  PERFORM pg_temp.confere(position('Plano Alheio' IN txt) = 0, 'arquivo de T traz a assinatura de P');

  -- o que fica de fora vem nomeado, com as lojas para pedir (formato 2,
  -- 20261124002590: anamnese, fotos, conversas e Sofia já entram; ver
  -- tests/sql/lgpd-exportacao-completa.sql)
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM jsonb_array_elements(a->'sobre'->'nao_incluido') x
      WHERE x->>'categoria' IN ('Notas internas da loja', 'Dados de outras pessoas', 'Credenciais e identificadores técnicos')) = 3
    -- vazio (formato 1, depois do rollback da 2590) também vale
    AND (SELECT COALESCE(bool_and(x->>'como_pedir' IS NOT NULL), true) FROM jsonb_array_elements(a->'sobre'->'nao_incluido') x
          WHERE x->>'categoria' LIKE 'Arquivos%'),
    'categorias de fora sem nome ou sem como pedir');
  PERFORM pg_temp.confere(jsonb_array_length(a->'sobre'->'lojas') = 2
    AND txt LIKE '%loja-um@teste.invalid%', 'contatos das lojas ausentes');
END $$;

-- a dona que também é cliente não leva os clientes da loja dela
DO $$
DECLARE r jsonb; txt text;
BEGIN
  r := pg_temp.exporta('d');
  txt := (r->'arquivo')::text;
  PERFORM pg_temp.confere(jsonb_array_length(r->'arquivo'->'fichas') = 1
    AND (r->'arquivo'->'fichas'->0->>'ficha_id')::uuid = pg_temp.id('fd'), 'fichas da dona: ' || (r->'arquivo'->'fichas')::text);
  PERFORM pg_temp.confere(jsonb_array_length(r->'arquivo'->'agendamentos') = 0
    AND jsonb_array_length(r->'arquivo'->'consentimentos') = 0
    AND jsonb_array_length(r->'arquivo'->'pagamentos') = 0
    AND jsonb_array_length(r->'arquivo'->'avaliacoes_nps') = 0,
    'dona recebe agendamento, consentimento, pagamento ou NPS de clientes da loja');
  PERFORM pg_temp.confere(position('PESSOA-ALHEIA' IN txt) = 0 AND position('Titular' IN txt) = 0
    AND position('SEGREDO' IN txt) = 0, 'arquivo da dona traz dado de cliente da loja');
  PERFORM pg_temp.confere(r->'arquivo'->'equipe'->'vinculos'->0->>'papel' = 'owner'
    AND jsonb_array_length(r->'arquivo'->'equipe'->'lojas_de_que_e_dono') = 1, 'vínculo de dona ausente');
END $$;

-- conta sem nada: arquivo só com a conta, sem erro
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.exporta('e');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok' AND r->'arquivo'->'conta'->>'email' IS NOT NULL
    AND jsonb_array_length(r->'arquivo'->'fichas') = 0 AND jsonb_array_length(r->'arquivo'->'agendamentos') = 0,
    'conta vazia: ' || r::text);
END $$;

-- limite de 3 por hora e registro sem conteúdo (T já exportou 1 vez)
DO $$
DECLARE r jsonb; n int; m text;
BEGIN
  r := pg_temp.exporta('t');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok', '2º pedido recusado');
  r := pg_temp.exporta('t');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok', '3º pedido recusado');
  r := pg_temp.exporta('t');
  PERFORM pg_temp.confere(r->>'situacao' = 'limite' AND (r->>'tentar_em_segundos')::int BETWEEN 1 AND 3600
    AND NOT r ? 'arquivo', '4º pedido na hora não foi limitado: ' || left(r::text, 200));
  SELECT count(*), string_agg(metadata::text || coalesce(reason, ''), ' ') INTO n, m
    FROM public.platform_audit_log
   WHERE action = 'lgpd.exportacao_dados' AND target_user_id = pg_temp.id('t');
  PERFORM pg_temp.confere(n = 3, 'registros de exportação de T: ' || n || ' (esperado 3; o limitado não registra)');
  PERFORM pg_temp.confere(m LIKE '%"bytes"%' AND position('Titular' IN m) = 0 AND position('SEGREDO' IN m) = 0
    AND position('Corte' IN m) = 0, 'registro guarda conteúdo do arquivo: ' || left(m, 200));
  PERFORM pg_temp.confere(
    (SELECT bool_and(actor_id = pg_temp.id('t') AND ip_address = '203.0.113.9' AND user_agent = 'teste/1.0')
       FROM public.platform_audit_log WHERE action = 'lgpd.exportacao_dados' AND target_user_id = pg_temp.id('t')),
    'registro sem ator, IP ou navegador');
  -- o limite é por conta: a dona segue exportando
  r := pg_temp.exporta('d');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok', 'limite de T bloqueou outra conta');
END $$;

ROLLBACK;
