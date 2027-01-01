-- Exportação completa dos dados do titular (LGPD fase 2, F1, migração
-- 20261124002590): anamnese, fichas técnicas, fotos, conversas do WhatsApp e
-- análises da Sofia. Roda como supabase_admin (scripts/test-db-local.mjs); a
-- função é chamada com o papel service_role, o único que a executa.
--   T (titular): fichas na loja 1 (auth_user_id) e na loja 2 (user_id), uma
--     linha de cada tabela nova em cada ficha (marcadores DADO-T-*);
--   P (outra pessoa, loja 1): uma linha de cada tabela (marcadores ALHEIO-*),
--     nunca aparece no arquivo de T;
--   linha forjada: client_id da ficha de T na loja 1 com shop_id da loja 2
--     (marcador LOJA-ERRADA) não entra (a loja da linha tem de ser a da ficha);
--   fotos de antes e depois: caminho <loja>/<ficha>/ → "arquivo_interno";
--     pasta de outra loja, de outra ficha da mesma loja, ".." ou "//" → sem
--     caminho; foto da ficha → só o
--     registro, sem caminho;
--   conversas: mensagens dos dois lados; mensagem com shop_id de outra loja
--     não entra; etiquetas, responsável, ids e URL do provedor não saem
--     (SEGREDO-*); quem da equipe registrou (uuid da equipe) não sai;
--   formato 2: versão, aviso de dado sensível, explicação das análises, e as
--     categorias novas saíram de "nao_incluido"; registro com contagens.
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
CREATE FUNCTION pg_temp.exporta(_quem text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  v := public.exportar_dados_do_titular(pg_temp.id(_quem), '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  RETURN v;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_t uuid := gen_random_uuid(); v_p uuid := gen_random_uuid(); v_eq uuid := gen_random_uuid();
  v_l1 uuid; v_l2 uuid; v_serv1 uuid; v_prof1 uuid;
  v_ft1 uuid; v_ft2 uuid; v_fp uuid; v_conv uuid; v_conv_p uuid; v_ficha uuid; v_loja uuid; v_tag text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-lgpd-completa-' || u || '@teste.invalid' FROM unnest(ARRAY[v_t, v_p, v_eq]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_eq, 'Prova Completa Loja Um', 'prova-completa-um-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l1;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], gen_random_uuid(), 'Prova Completa Loja Dois', 'prova-completa-dois-' || replace(v_t::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_l2;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_l1, 'Servico Prova', 50, 30) RETURNING id INTO v_serv1;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_l1, 'Prof Prova', true) RETURNING id INTO v_prof1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_l1, 'Titular Um', '11955550001', v_t) RETURNING id INTO v_ft1;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_l2, 'Titular Dois', '11955550002', v_t) RETURNING id INTO v_ft2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_l1, 'PESSOA-ALHEIA', '11966669999', v_p) RETURNING id INTO v_fp;
  INSERT INTO ids VALUES ('t', v_t), ('p', v_p), ('eq', v_eq), ('l1', v_l1), ('l2', v_l2),
    ('ft1', v_ft1), ('ft2', v_ft2), ('fp', v_fp);

  -- uma linha por tabela: T na loja 1, T na loja 2, P na loja 1 e a forjada
  -- (ficha de T na loja 1, mas shop_id da loja 2)
  FOR v_ficha, v_loja, v_tag IN
    SELECT * FROM (VALUES (v_ft1, v_l1, 'DADO-T-UM'), (v_ft2, v_l2, 'DADO-T-DOIS'),
                          (v_fp, v_l1, 'ALHEIO'), (v_ft1, v_l2, 'LOJA-ERRADA')) AS x(f, l, t)
  LOOP
    INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, performed_by)
    VALUES (v_loja, v_ficha, jsonb_build_object('alergia', v_tag || '-ANAMNESE'), v_eq);
    INSERT INTO public.hair_profiles (shop_id, client_id, hair_type, notes, created_by) VALUES (v_loja, v_ficha, 'liso', v_tag || '-CABELO', v_eq);
    INSERT INTO public.lash_profiles (shop_id, client_id, notes, created_by) VALUES (v_loja, v_ficha, v_tag || '-CILIOS', v_eq);
    INSERT INTO public.lash_mappings (shop_id, client_id, mapping, created_by) VALUES (v_loja, v_ficha, jsonb_build_object('m', v_tag || '-MAPA-CILIOS'), v_eq);
    INSERT INTO public.lash_service_records (shop_id, client_id, notes, recorded_by) VALUES (v_loja, v_ficha, v_tag || '-ATEND-CILIOS', v_eq);
    INSERT INTO public.brow_profiles (shop_id, client_id, notes, created_by) VALUES (v_loja, v_ficha, v_tag || '-SOBRANCELHA', v_eq);
    INSERT INTO public.brow_mappings (shop_id, client_id, mapping, created_by) VALUES (v_loja, v_ficha, jsonb_build_object('m', v_tag || '-MAPA-SOBR'), v_eq);
    INSERT INTO public.brow_service_records (shop_id, client_id, notes, recorded_by) VALUES (v_loja, v_ficha, v_tag || '-ATEND-SOBR', v_eq);
    INSERT INTO public.nail_profiles (shop_id, client_id, notes, created_by) VALUES (v_loja, v_ficha, v_tag || '-UNHAS', v_eq);
    INSERT INTO public.nail_service_records (shop_id, client_id, notes, recorded_by) VALUES (v_loja, v_ficha, v_tag || '-ATEND-UNHAS', v_eq);
    INSERT INTO public.nail_extension_records (shop_id, client_id, extension_type, metadata, recorded_by)
    VALUES (v_loja, v_ficha, 'gel', jsonb_build_object('d', v_tag || '-ALONGAMENTO'), v_eq);
    INSERT INTO public.chemical_history (shop_id, client_id, category, product_name, notes, recorded_by)
    VALUES (v_loja, v_ficha, 'coloracao', 'Produto', v_tag || '-QUIMICO', v_eq);
    INSERT INTO public.color_formulas (shop_id, client_id, name, notes, created_by) VALUES (v_loja, v_ficha, 'Formula', v_tag || '-FORMULA', v_eq);
    INSERT INTO public.procedure_records (shop_id, client_id, notes, recorded_by) VALUES (v_loja, v_ficha, v_tag || '-PROCEDIMENTO', v_eq);
    INSERT INTO public.client_photos (shop_id, client_id, kind, storage_path, caption, created_by)
    VALUES (v_loja, v_ficha, 'reference', 'SEGREDO-CAMINHO-FICHA/' || v_tag, v_tag || '-LEGENDA', v_eq);
    INSERT INTO public.recommended_returns (shop_id, client_id, recommended_for, reason, created_by)
    VALUES (v_loja, v_ficha, current_date + 30, v_tag || '-RETORNO', v_eq);
    INSERT INTO public.sofia_customer_profiles (shop_id, customer_id, customer_type, source) VALUES (v_loja, v_ficha, 'loyal', v_tag || '-PERFIL');
    INSERT INTO public.sofia_relationship_health (shop_id, customer_id, relationship_score, relationship_band, source)
    VALUES (v_loja, v_ficha, 70, 'good', v_tag || '-SAUDE');
    INSERT INTO public.sofia_return_predictions (shop_id, customer_id, predicted_return_date, prediction_confidence, source)
    VALUES (v_loja, v_ficha, current_date + 20, 80, v_tag || '-PREVISAO');
    INSERT INTO public.sofia_opportunities (shop_id, customer_id, opportunity_type, band, reason_code)
    VALUES (v_loja, v_ficha, 'beard_combo', 'high', v_tag || '-OPORTUNIDADE');
    INSERT INTO public.sofia_action_recommendations (shop_id, customer_id, action_type, priority, confidence, recommendation_reason, reviewed_by)
    VALUES (v_loja, v_ficha, 'recommend_return_contact', 'high', 80, v_tag || '-RECOMENDACAO', v_eq);
    INSERT INTO public.sofia_actions (shop_id, customer_id, kind, title) VALUES (v_loja, v_ficha, 'custom', 'SEGREDO-ACAO-' || v_tag);
  END LOOP;

  -- fotos de antes e depois de T na loja 1: pasta certa, pasta de outra loja,
  -- subida de pasta e barra dupla; a de P fica na pasta da loja dela
  INSERT INTO public.before_after_photos (shop_id, client_id, phase, storage_path, mime_type, size_bytes, uploaded_by, metadata) VALUES
    (v_l1, v_ft1, 'before', v_l1 || '/' || v_ft1 || '/antes.webp', 'image/webp', 1000, v_eq, '{"x":"SEGREDO-META-FOTO"}'),
    (v_l1, v_ft1, 'after', v_l2 || '/' || v_ft1 || '/depois.webp', 'image/webp', 1000, v_eq, '{}'),
    (v_l1, v_ft1, 'after', v_l1 || '/' || v_fp || '/FOTO-DE-OUTRA-CLIENTE.webp', 'image/webp', 1000, v_eq, '{}'),
    (v_l1, v_ft1, 'after', v_l1 || '/../' || v_l2 || '/x.webp', 'image/webp', 1000, v_eq, '{}'),
    (v_l1, v_ft1, 'after', v_l1 || '//x.webp', 'image/webp', 1000, v_eq, '{}'),
    (v_l1, v_ft1, 'after', v_l1 || '/' || v_ft1 || '/', 'image/webp', 1000, v_eq, '{}'),
    (v_l1, v_fp, 'before', v_l1 || '/ALHEIO-FOTO.webp', 'image/webp', 1000, v_eq, '{}'),
    (v_l2, v_ft1, 'before', v_l2 || '/LOJA-ERRADA-FOTO.webp', 'image/webp', 1000, v_eq, '{}');

  -- conversas: a de T na loja 1, a de P, e uma de T com shop_id da loja 2
  INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, contact_name, status, assigned_to, tags,
                                             ai_score, ai_temperature, ai_tier, ai_memory_summary)
  VALUES (v_l1, v_ft1, '5511955550001', 'Titular Um', 'open', v_eq, ARRAY['SEGREDO-TAG'], 77, 'warm', 'gold', 'DADO-T-RESUMO')
  RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, contact_name, status)
  VALUES (v_l1, v_fp, '5511966669999', 'PESSOA-ALHEIA', 'open') RETURNING id INTO v_conv_p;
  INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, status)
  VALUES (v_l2, v_ft1, '5511900000000', 'open');
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, external_id, media_url, media_type, sent_by, error, created_at) VALUES
    (v_conv, v_l1, 'inbound', 'DADO-T-PERGUNTA', 'read', 'SEGREDO-EXT-1', 'https://SEGREDO-MIDIA-URL.invalid', 'image', NULL, NULL, now() - interval '2 minutes'),
    (v_conv, v_l1, 'outbound', 'DADO-T-RESPOSTA', 'delivered', 'SEGREDO-EXT-2', NULL, NULL, v_eq, 'SEGREDO-ERRO', now() - interval '1 minute'),
    (v_conv, v_l2, 'outbound', 'LOJA-ERRADA-MENSAGEM', 'sent', NULL, NULL, NULL, NULL, NULL, now()),
    (v_conv_p, v_l1, 'inbound', 'ALHEIO-MENSAGEM', 'read', NULL, NULL, NULL, NULL, NULL, now());
  INSERT INTO ids VALUES ('conv', v_conv);
  SET LOCAL session_replication_role = origin;
END $$;

-- conteúdo do titular
DO $$
DECLARE r jsonb; a jsonb; txt text; ft jsonb; k text; f jsonb; c jsonb; s jsonb;
BEGIN
  r := pg_temp.exporta('t');
  PERFORM pg_temp.confere(r->>'situacao' = 'ok', 'exportação de T não saiu: ' || coalesce(left(r::text, 300), 'nulo'));
  a := r->'arquivo';
  txt := a::text;

  -- formato 2 e explicações
  PERFORM pg_temp.confere((a->'sobre'->>'versao')::int = 2, 'versão do formato não é 2');
  PERFORM pg_temp.confere(a->'sobre'->>'aviso_dado_sensivel' IS NOT NULL, 'sem aviso de dado sensível');
  PERFORM pg_temp.confere(a->'sobre'->>'analises_automaticas' LIKE '%art. 20%', 'sem explicação das análises (art. 20)');
  PERFORM pg_temp.confere(
    (SELECT bool_and(a->'sobre'->'secoes' ? x) FROM unnest(ARRAY['anamnese','fichas_tecnicas','fotos','conversas_whatsapp','analises_da_sofia']) x),
    'seções novas sem explicação em sobre.secoes');
  PERFORM pg_temp.confere(NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(a->'sobre'->'nao_incluido') x
       WHERE x->>'categoria' IN ('Anamnese e fichas técnicas', 'Fotos', 'Conversas de WhatsApp', 'Análises da assistente Sofia')),
    'categoria já exportada continua em nao_incluido');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM jsonb_array_elements(a->'sobre'->'nao_incluido') x
      WHERE x->>'categoria' = 'Arquivos de mídia das conversas' AND x->>'como_pedir' IS NOT NULL) = 1,
    'mídia das conversas não está nomeada como fora, com como pedir');

  -- anamnese: uma por ficha de T, nada de P nem da linha forjada
  PERFORM pg_temp.confere(jsonb_array_length(a->'anamnese') = 2, 'anamnese: ' || (a->'anamnese')::text);
  PERFORM pg_temp.confere(txt LIKE '%DADO-T-UM-ANAMNESE%' AND txt LIKE '%DADO-T-DOIS-ANAMNESE%', 'anamnese de T incompleta');

  -- fichas técnicas: cada lista tem as 2 linhas de T (uma por loja)
  ft := a->'fichas_tecnicas';
  FOR k IN SELECT unnest(ARRAY['cabelo','cilios','mapeamentos_de_cilios','atendimentos_de_cilios','sobrancelha',
                               'mapeamentos_de_sobrancelha','atendimentos_de_sobrancelha','unhas','atendimentos_de_unhas',
                               'alongamentos_de_unhas','historico_quimico','formulas_de_cor','procedimentos'])
  LOOP
    PERFORM pg_temp.confere(jsonb_array_length(ft->k) = 2, 'fichas_tecnicas.' || k || ': ' || coalesce((ft->k)::text, 'ausente'));
  END LOOP;
  PERFORM pg_temp.confere(txt LIKE '%DADO-T-UM-PROCEDIMENTO%' AND txt LIKE '%DADO-T-DOIS-QUIMICO%', 'observações das fichas técnicas ausentes');

  -- fotos: 2 da ficha (sem caminho) + 6 de antes e depois de T na loja 1
  PERFORM pg_temp.confere(jsonb_array_length(a->'fotos') = 8, 'fotos: ' || (a->'fotos')::text);
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM jsonb_array_elements(a->'fotos') x
      WHERE x->>'origem' = 'antes_e_depois' AND x->'arquivo_interno'->>'caminho' = pg_temp.id('l1') || '/' || pg_temp.id('ft1') || '/antes.webp'
        AND x->'arquivo_interno'->>'bucket' = 'before-after') = 1,
    'foto na pasta da loja sem arquivo_interno');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM jsonb_array_elements(a->'fotos') x
      WHERE x->>'origem' = 'antes_e_depois' AND x->'arquivo_interno' = 'null'::jsonb) = 5,
    'foto fora da pasta loja/ficha (outra loja, outra ficha, .. ou //) saiu com caminho');
  PERFORM pg_temp.confere(position('FOTO-DE-OUTRA-CLIENTE' IN txt) = 0, 'caminho da foto de outra cliente saiu');
  PERFORM pg_temp.confere(
    (SELECT bool_and(NOT x ? 'arquivo_interno') FROM jsonb_array_elements(a->'fotos') x WHERE x->>'origem' = 'ficha'),
    'foto da ficha saiu com caminho');

  -- conversa: só a de T na loja 1, com as 2 mensagens dela, dos dois lados
  PERFORM pg_temp.confere(jsonb_array_length(a->'conversas_whatsapp') = 1, 'conversas: ' || (a->'conversas_whatsapp')::text);
  c := a->'conversas_whatsapp'->0;
  PERFORM pg_temp.confere(jsonb_array_length(c->'mensagens') = 2
    AND c->'mensagens'->0->>'de' = 'voce' AND c->'mensagens'->0->>'texto' = 'DADO-T-PERGUNTA'
    AND c->'mensagens'->0->>'tipo_de_midia' = 'image'
    AND c->'mensagens'->1->>'de' = 'loja' AND c->'mensagens'->1->>'texto' = 'DADO-T-RESPOSTA',
    'mensagens da conversa: ' || (c->'mensagens')::text);
  PERFORM pg_temp.confere(c->'analise_automatica'->>'resumo' = 'DADO-T-RESUMO'
    AND (c->'analise_automatica'->>'pontuacao')::int = 77, 'análise automática da conversa ausente');

  -- Sofia: cada lista com as 2 linhas de T
  s := a->'analises_da_sofia';
  FOR k IN SELECT unnest(ARRAY['perfis','saude_do_relacionamento','previsoes_de_retorno','oportunidades','recomendacoes','retornos_recomendados'])
  LOOP
    PERFORM pg_temp.confere(jsonb_array_length(s->k) = 2, 'analises_da_sofia.' || k || ': ' || coalesce((s->k)::text, 'ausente'));
  END LOOP;

  -- nada de P, da linha forjada, de segredo técnico, de etiqueta ou da equipe
  PERFORM pg_temp.confere(position('ALHEI' IN upper(txt)) = 0 AND position('11966669999' IN txt) = 0
    AND position(pg_temp.id('fp')::text IN txt) = 0, 'arquivo de T traz dado de P');
  PERFORM pg_temp.confere(position('LOJA-ERRADA' IN txt) = 0 AND position('5511900000000' IN txt) = 0,
    'linha com a loja diferente da ficha entrou: ' || substring(txt FROM position('LOJA-ERRADA' IN txt) - 60 FOR 120));
  PERFORM pg_temp.confere(position('SEGREDO' IN txt) = 0,
    'arquivo vaza etiqueta, id, URL, caminho ou metadado interno: ' || substring(txt FROM position('SEGREDO' IN txt) - 60 FOR 120));
  PERFORM pg_temp.confere(position(pg_temp.id('eq')::text IN txt) = 0, 'arquivo traz quem da equipe registrou');
END $$;

-- registro com contagens das seções novas, sem conteúdo
DO $$
DECLARE m jsonb;
BEGIN
  SELECT metadata INTO m FROM public.platform_audit_log
   WHERE action = 'lgpd.exportacao_dados' AND target_user_id = pg_temp.id('t')
   ORDER BY created_at DESC LIMIT 1;
  PERFORM pg_temp.confere((m->>'versao')::int = 2
    AND (m->'contagens'->>'anamnese')::int = 2 AND (m->'contagens'->>'fotos')::int = 8
    AND (m->'contagens'->>'conversas_whatsapp')::int = 1 AND (m->'contagens'->>'mensagens_whatsapp')::int = 2,
    'contagens do registro: ' || coalesce(m::text, 'nenhum'));
  PERFORM pg_temp.confere(position('DADO-T' IN m::text) = 0 AND position('antes.webp' IN m::text) = 0,
    'registro guarda conteúdo: ' || m::text);
END $$;

-- teto de 2.000 mensagens por conversa: as mais recentes, com o total
DO $$
DECLARE v_conv uuid; r jsonb; c jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, status)
  VALUES (pg_temp.id('l2'), pg_temp.id('ft2'), '5511955550002', 'open') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  SELECT v_conv, pg_temp.id('l2'), 'inbound', 'MSG-' || g, 'read', now() - make_interval(secs => 3000 - g)
    FROM generate_series(1, 2001) AS g;
  SET LOCAL session_replication_role = origin;
  r := pg_temp.exporta('t');
  SELECT x INTO c FROM jsonb_array_elements(r->'arquivo'->'conversas_whatsapp') x
   WHERE x->>'telefone' = '5511955550002';
  PERFORM pg_temp.confere((c->>'mensagens_no_total')::int = 2001 AND jsonb_array_length(c->'mensagens') = 2000,
    'teto de mensagens: total ' || coalesce(c->>'mensagens_no_total', '?') || ', saíram ' || coalesce(jsonb_array_length(c->'mensagens')::text, '?'));
  PERFORM pg_temp.confere(c->'mensagens'->0->>'texto' = 'MSG-2' AND c->'mensagens'->1999->>'texto' = 'MSG-2001',
    'o teto não guardou as mais recentes em ordem');
END $$;

-- P vê só o que é dele (e nenhuma linha de T)
DO $$
DECLARE r jsonb; txt text;
BEGIN
  r := pg_temp.exporta('p');
  txt := (r->'arquivo')::text;
  PERFORM pg_temp.confere(jsonb_array_length(r->'arquivo'->'anamnese') = 1
    AND jsonb_array_length(r->'arquivo'->'conversas_whatsapp') = 1
    AND position('DADO-T' IN txt) = 0 AND position('LOJA-ERRADA' IN txt) = 0,
    'arquivo de P errado: ' || left(txt, 300));
END $$;

ROLLBACK;
