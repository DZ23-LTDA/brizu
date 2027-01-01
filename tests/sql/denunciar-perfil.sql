-- "Denunciar este perfil" (20261124003466): envio, fila, esconder, aviso ao estabelecimento e guarda, por papel.
--   * só o servidor envia e só a super administração age; a resposta do envio é a mesma para perfil inexistente,
--     repetido; volume não esconde nem descarta nada;
--   * esconder tira da vitrine e voltar devolve; as duas exigem motivo e ficam registradas;
--   * o estabelecimento (dona, sócia, administração, gerência) lê o que a plataforma escreveu e nada de quem
--     denunciou; recepção, profissional, ex-membro, estranho e outra loja não leem;
--   * o contato sai antes, a denúncia encerrada sai depois de 12 meses; a LGPD acha e apaga pelo contato.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- a denúncia dentro da fila agrupada (quem chama já é a super administração)
CREATE FUNCTION pg_temp.na_fila(_id uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT d FROM jsonb_array_elements(public.brizu_denuncias_listar(false)->'perfis') p,
                jsonb_array_elements(p->'denuncias') d
   WHERE d->>'id' = _id::text
$f$;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_adm constant uuid := gen_random_uuid();
  v_gerencia constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_profissional constant uuid := gen_random_uuid();
  v_ex constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_fora constant uuid := gen_random_uuid();
  v_super constant uuid := gen_random_uuid();
  v_slug text; v_loja uuid; v_outra uuid; v_id uuid; v_j jsonb; v_quem uuid; v_n int;
  v_perfil uuid; v_grupo jsonb; v_pagina jsonb; v_fechada uuid; v_vistos uuid[]; v_nova uuid;
  v_pro uuid := gen_random_uuid(); v_servico uuid := gen_random_uuid(); v_motivo text;
  v_h timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '3 days 10 hours')
                     AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'den-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_ex, v_estranho, v_fora, v_super]) u;
  v_slug := 'prova-denuncia-' || replace(v_dona::text, '-', '');
  INSERT INTO public.shops (owner_id, name, slug, plan_status, business_type, claim_status, marketplace_visible, ramos)
  VALUES (v_dona, 'Estúdio Denunciado', v_slug, 'active', 'barbearia', 'claimed', true, ARRAY['barbearia'])
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, plan_status, ramos)
  VALUES (v_fora, 'Outra Loja', 'prova-outra-' || replace(v_fora::text, '-', ''), 'active', ARRAY['barbearia'])
  RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'), (v_loja, v_gerencia, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_profissional, 'professional');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_super, 'super_admin');
  -- loja pronta para receber agendamento: é o que o bloqueio tem de tirar
  UPDATE public.shops SET city = 'São Paulo', timezone = 'America/Sao_Paulo', bookings_enabled = true,
         trial_ends_at = now() + interval '20 days' WHERE id = v_loja;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_pro, v_loja, 'Ana', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible, preco_tipo)
  VALUES (v_servico, v_loja, 'Corte', 50, 30, true, true, 'fixo');
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_pro, v_servico);
  SET LOCAL session_replication_role = origin;

  -- só o servidor envia
  IF has_function_privilege('anon', 'public.brizu_denunciar_perfil(text,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_denunciar_perfil(text,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_denuncias_listar(boolean,timestamptz,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_denuncias_do_perfil(uuid,boolean,timestamptz,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_perfis_escondidos(timestamptz,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_denuncias_pagina(uuid,boolean,timestamptz,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_denuncia_agir(uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_perfil_esconder(uuid,boolean,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_perfil_mostrar(uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.lgpd_denuncias_do_contato(text,boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.brizu_perfil_esconder(uuid,boolean,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_aviso_do_perfil(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.denuncias_de_perfil', 'SELECT')
     OR has_table_privilege('service_role', 'private.denuncias_de_perfil', 'SELECT') THEN
    RAISE EXCEPTION 'permissão sobrando';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'o perfil de prova não está na vitrine';
  END IF;

  IF public.brizu_denunciar_perfil('nao-existe-este-perfil', 'golpe', NULL, NULL, 'c1') <> '{"ok": true}'::jsonb THEN
    RAISE EXCEPTION 'perfil inexistente respondeu diferente';
  END IF;
  BEGIN
    PERFORM public.brizu_denunciar_perfil(v_slug, 'inventado', NULL, NULL, 'c1');
    RAISE EXCEPTION 'aceitou motivo inventado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.brizu_denunciar_perfil(v_slug, 'golpe', 'TEXTO DE QUEM DENUNCIOU', 'quem@teste.invalid', 'c1');
  PERFORM public.brizu_denunciar_perfil(v_slug, 'golpe', 'TEXTO DE QUEM DENUNCIOU', 'quem@teste.invalid', 'c1');
  IF (SELECT count(*) FROM private.denuncias_de_perfil WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION 'a repetida foi gravada';
  END IF;
  -- mesma rede no dia, outra pessoa: outro texto ou outro contato é outra denúncia
  PERFORM public.brizu_denunciar_perfil(v_slug, 'golpe', 'de novo', NULL, 'c1');
  IF (SELECT count(*) FROM private.denuncias_de_perfil WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'a segunda pessoa da mesma rede se perdeu';
  END IF;
  FOR v_n IN 1..30 LOOP
    PERFORM public.brizu_denunciar_perfil(v_slug, 'endereco', NULL, NULL, 'volume' || v_n);
  END LOOP;
  -- 2 de golpe + 30 de endereço: nada é descartado, e acima de 20 a resposta diz que está em análise
  IF (SELECT count(*) FROM private.denuncias_de_perfil WHERE shop_id = v_loja) <> 32 THEN
    RAISE EXCEPTION 'o volume descartou denúncia';
  END IF;
  -- em duas instruções: a consulta não vê a linha gravada pela função na mesma instrução
  v_j := public.brizu_denunciar_perfil(v_slug, 'golpe', 'grave, depois do volume', NULL, 'tarde');
  IF v_j <> '{"ok": true, "em_analise": true}'::jsonb
     OR NOT EXISTS (SELECT 1 FROM private.denuncias_de_perfil WHERE texto = 'grave, depois do volume') THEN
    RAISE EXCEPTION 'a denúncia depois do volume sumiu';
  END IF;
  SELECT reason INTO v_motivo
    FROM public.dz23_validate_public_booking(v_loja, v_pro, v_servico, v_h, v_h + interval '30 minutes');
  IF v_motivo IS NOT NULL THEN RAISE EXCEPTION 'a loja de prova não aceita agendamento: %', v_motivo; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE slug = v_slug)
     OR public.brizu_perfil_indisponivel(v_slug) THEN
    RAISE EXCEPTION 'o volume escondeu o perfil';
  END IF;
  SELECT id, profile_id INTO v_id, v_perfil FROM private.denuncias_de_perfil
   WHERE shop_id = v_loja AND texto = 'TEXTO DE QUEM DENUNCIOU';
  -- dentro da transação todas nascem no mesmo instante: a de prova passa a ser a mais antiga
  UPDATE private.denuncias_de_perfil SET criada_em = now() - interval '1 hour' WHERE id = v_id;

  -- só a super administração age, e só com o segundo fator
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_ex, v_estranho] LOOP
    PERFORM pg_temp.como(v_quem);
    BEGIN
      PERFORM public.brizu_perfil_esconder(v_id, true, 'corrija o nome do estabelecimento');
      RAISE EXCEPTION '% escondeu o perfil', v_quem;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.brizu_denuncias_listar(false);
      RAISE EXCEPTION '% leu a fila', v_quem;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.brizu_denuncias_do_perfil(v_perfil, false, NULL, NULL);
      RAISE EXCEPTION '% leu as denúncias do perfil', v_quem;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.brizu_perfis_escondidos();
      RAISE EXCEPTION '% leu os escondidos', v_quem;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.brizu_perfil_mostrar(v_perfil, 'quero voltar a aparecer');
      RAISE EXCEPTION '% voltou o perfil', v_quem;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.brizu_denuncias_listar(false);
    RAISE EXCEPTION 'super administração sem segundo fator leu a fila';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  -- daqui em diante age a super administração logada com o segundo fator
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  BEGIN
    PERFORM public.brizu_perfil_esconder(v_id, true, 'curto');
    RAISE EXCEPTION 'escondeu sem motivo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- a fila agrupa por perfil: o volume ocupa um lugar só, com a contagem
  INSERT INTO private.denuncias_de_perfil (profile_id, shop_id, slug, motivo, chave)
  VALUES (gen_random_uuid(), v_outra, 'outro', 'golpe', 'z1');
  v_j := public.brizu_denuncias_listar(false);
  SELECT p INTO v_grupo FROM jsonb_array_elements(v_j->'perfis') p WHERE p->>'profile_id' = v_perfil::text;
  IF (SELECT count(*) FROM jsonb_array_elements(v_j->'perfis') p WHERE p->>'slug' IN (v_slug, 'outro')) <> 2
     OR (v_grupo->>'total')::int <> 33 OR jsonb_array_length(v_grupo->'denuncias') <> 20
     OR v_grupo->'proxima'->>'id' IS NULL THEN
    RAISE EXCEPTION 'a fila agrupada veio errada: %', v_grupo - 'denuncias';
  END IF;
  -- cursor, não salto: encerrar uma já vista no meio da leitura não faz pular nenhuma das seguintes
  SELECT array_agg((d->>'id')::uuid) INTO v_vistos FROM jsonb_array_elements(v_grupo->'denuncias') d;
  SELECT x INTO v_fechada FROM unnest(v_vistos) x WHERE x <> v_id LIMIT 1;
  PERFORM public.brizu_denuncia_agir(v_fechada, 'encerrar_improcedente', NULL);
  v_pagina := public.brizu_denuncias_do_perfil(v_perfil, false, (v_grupo->'proxima'->>'em')::timestamptz,
                                                (v_grupo->'proxima'->>'id')::uuid);
  IF jsonb_array_length(v_pagina->'denuncias') <> 13 OR v_pagina->>'proxima' IS NOT NULL
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_pagina->'denuncias') d WHERE (d->>'id')::uuid = ANY (v_vistos)) THEN
    RAISE EXCEPTION 'o cursor pulou ou repetiu: %', jsonb_array_length(v_pagina->'denuncias');
  END IF;
  -- o cursor dos perfis continua do último
  IF jsonb_array_length(public.brizu_denuncias_listar(false, now() + interval '1 day', gen_random_uuid())->'perfis') <> 0 THEN
    RAISE EXCEPTION 'o cursor dos perfis não anda';
  END IF;

  IF pg_temp.na_fila(v_id)->>'contato' IS DISTINCT FROM 'quem@teste.invalid' THEN
    RAISE EXCEPTION 'a fila não trouxe a denúncia';
  END IF;

  -- nunca encerrada: o contato tem prazo, e a fila só avisa nos 30 dias finais
  IF NOT EXISTS (SELECT 1 FROM private.denuncias_de_perfil_contatos
                  WHERE denuncia_id = v_id AND apagar_apos = now() + interval '12 months') THEN
    RAISE EXCEPTION 'o contato de denúncia aberta ficou sem prazo';
  END IF;
  IF pg_temp.na_fila(v_id)->>'contato_apaga_em' IS NOT NULL THEN
    RAISE EXCEPTION 'avisou cedo demais';
  END IF;
  UPDATE private.denuncias_de_perfil_contatos SET apagar_apos = now() + interval '29 days' WHERE denuncia_id = v_id;
  IF pg_temp.na_fila(v_id)->>'contato_apaga_em' IS NULL THEN
    RAISE EXCEPTION 'não avisou que o contato vai sair';
  END IF;
  PERFORM public.brizu_denuncia_agir(v_id, 'pedir_correcao', 'confira o nome e a foto do perfil');
  PERFORM public.brizu_perfil_esconder(v_id, true, 'use o nome do seu estabelecimento');
  IF EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE slug = v_slug)
     OR EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja)
     OR NOT public.brizu_perfil_indisponivel(v_slug) THEN
    RAISE EXCEPTION 'escondido continua na vitrine';
  END IF;
  SELECT reason INTO v_motivo
    FROM public.dz23_validate_public_booking(v_loja, v_pro, v_servico, v_h, v_h + interval '30 minutes');
  IF v_motivo IS DISTINCT FROM 'shop_not_ready_for_booking' THEN
    RAISE EXCEPTION 'o perfil escondido com bloqueio ainda recebe agendamento: %', v_motivo;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.brizu_perfis_escondidos()->'perfis') p
                  WHERE p->>'profile_id' = v_perfil::text AND p->>'slug' = v_slug
                    AND p->>'o_que_corrigir' = 'use o nome do seu estabelecimento') THEN
    RAISE EXCEPTION 'o escondido não está na lista';
  END IF;
  -- escondido sem bloqueio: sai da vitrine e continua recebendo por quem tem o link
  PERFORM public.brizu_perfil_esconder(v_id, false, 'use o nome do seu estabelecimento');
  SELECT reason INTO v_motivo
    FROM public.dz23_validate_public_booking(v_loja, v_pro, v_servico, v_h, v_h + interval '30 minutes');
  IF v_motivo IS NOT NULL THEN RAISE EXCEPTION 'sem bloqueio e recusou: %', v_motivo; END IF;

  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_gerencia] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_aviso_do_perfil(v_loja);
    RESET ROLE;
    IF v_j->'escondido'->>'o_que_corrigir' <> 'use o nome do seu estabelecimento'
       OR jsonb_array_length(v_j->'correcoes') <> 1 THEN
      RAISE EXCEPTION '% leu o aviso errado: %', v_quem, v_j;
    END IF;
    IF v_j::text ~ 'TEXTO DE QUEM|quem@teste|volume|chave|contato' THEN
      RAISE EXCEPTION 'o aviso entregou dado de quem denunciou: %', v_j;
    END IF;
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY[v_recepcao, v_profissional, v_ex, v_estranho, v_fora] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_aviso_do_perfil(v_loja);
    RESET ROLE;
    IF v_j IS NOT NULL THEN RAISE EXCEPTION '% leu o aviso', v_quem; END IF;
  END LOOP;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  BEGIN
    PERFORM public.brizu_perfil_mostrar(v_perfil, '');
    RAISE EXCEPTION 'voltou sem motivo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- outra marca do mesmo estabelecimento sai junto
  INSERT INTO private.perfis_escondidos (profile_id, shop_id, slug, bloqueia_agendamento, motivo, o_que_corrigir,
                                         escondido_por)
  VALUES (gen_random_uuid(), v_loja, v_slug, false, 'golpe', 'outro perfil do mesmo lugar', v_super);
  PERFORM public.brizu_perfil_mostrar(v_perfil, 'o nome foi corrigido');
  IF public.brizu_perfil_mostrar(v_perfil, 'o nome foi corrigido')->>'erro' IS DISTINCT FROM 'ja_visivel' THEN
    RAISE EXCEPTION 'voltar duas vezes não avisou';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'não voltou à vitrine';
  END IF;
  IF (SELECT array_agg(ato ORDER BY id) FROM private.denuncias_de_perfil_atos WHERE denuncia_id = v_id)
     IS DISTINCT FROM ARRAY['pedir_correcao', 'esconder', 'esconder', 'mostrar'] THEN
    RAISE EXCEPTION 'o registro dos atos está errado';
  END IF;

  -- encerrar, pedido LGPD e guarda
  PERFORM public.brizu_denuncia_agir(v_id, 'encerrar_procedente', NULL);
  IF public.brizu_perfil_esconder(v_id, true, 'use o nome do seu estabelecimento')->>'erro' IS DISTINCT FROM 'denuncia_encerrada'
     OR public.brizu_perfil_indisponivel(v_slug) THEN
    RAISE EXCEPTION 'denúncia encerrada escondeu o perfil';
  END IF;
  v_j := public.lgpd_denuncias_do_contato('QUEM@teste.invalid', false);
  IF jsonb_array_length(v_j) <> 1 THEN RAISE EXCEPTION 'não achou pelo contato: %', v_j; END IF;
  IF (SELECT apagar_apos FROM private.denuncias_de_perfil_contatos WHERE denuncia_id = v_id)
       IS DISTINCT FROM now() + interval '90 days' THEN
    RAISE EXCEPTION 'encerrar não passou o prazo para 90 dias';
  END IF;
  -- apagar pelo contato tira contato, texto e chave
  PERFORM public.brizu_denunciar_perfil(v_slug, 'conteudo_improprio', 'texto a apagar', 'apagar@teste.invalid', 'c9');
  PERFORM public.lgpd_denuncias_do_contato('apagar@teste.invalid', true);
  IF EXISTS (SELECT 1 FROM private.denuncias_de_perfil_contatos WHERE contato = 'apagar@teste.invalid')
     OR NOT EXISTS (SELECT 1 FROM private.denuncias_de_perfil
                     WHERE shop_id = v_loja AND motivo = 'conteudo_improprio' AND texto IS NULL AND chave LIKE 'apagada:%') THEN
    RAISE EXCEPTION 'o pedido LGPD não apagou';
  END IF;

  UPDATE private.denuncias_de_perfil_contatos SET apagar_apos = now() - interval '1 minute' WHERE denuncia_id = v_id;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.denuncias_de_perfil_contatos WHERE denuncia_id = v_id)
     OR NOT EXISTS (SELECT 1 FROM private.denuncias_de_perfil WHERE id = v_id) THEN
    RAISE EXCEPTION 'o contato não saiu antes da denúncia';
  END IF;
  UPDATE private.denuncias_de_perfil SET encerrada_em = now() - interval '13 months' WHERE id = v_id;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.denuncias_de_perfil WHERE id = v_id) THEN
    RAISE EXCEPTION 'a denúncia vencida ficou';
  END IF;

  -- o prazo vale sempre: a denúncia que escondeu sai aos 12 meses e o perfil volta pela lista de escondidos
  PERFORM public.brizu_denunciar_perfil(v_slug, 'golpe', 'a que esconde', NULL, 'c10');
  SELECT id INTO v_nova FROM private.denuncias_de_perfil WHERE texto = 'a que esconde';
  PERFORM public.brizu_perfil_esconder(v_nova, true, 'use o nome do seu estabelecimento');
  PERFORM public.brizu_denuncia_agir(v_nova, 'encerrar_procedente', NULL);
  UPDATE private.denuncias_de_perfil SET encerrada_em = now() - interval '13 months' WHERE id = v_nova;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.denuncias_de_perfil WHERE id = v_nova)
     OR NOT public.brizu_perfil_indisponivel(v_slug)
     OR NOT EXISTS (SELECT 1 FROM private.perfis_escondidos WHERE profile_id = v_perfil AND denuncia_id IS NULL) THEN
    RAISE EXCEPTION 'escondido segurou a denúncia vencida, ou voltou sozinho';
  END IF;
  SELECT reason INTO v_motivo
    FROM public.dz23_validate_public_booking(v_loja, v_pro, v_servico, v_h, v_h + interval '30 minutes');
  IF v_motivo IS DISTINCT FROM 'shop_not_ready_for_booking' THEN
    RAISE EXCEPTION 'o bloqueio saiu junto com a denúncia: %', v_motivo;
  END IF;
  -- em duas instruções: a consulta não vê o que a função apagou na mesma instrução
  v_j := public.brizu_perfil_mostrar(v_perfil, 'o nome foi corrigido');
  IF v_j <> '{"ok": true}'::jsonb
     OR public.brizu_perfil_indisponivel(v_slug)
     OR NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'não voltou pela lista de escondidos';
  END IF;
  SELECT reason INTO v_motivo
    FROM public.dz23_validate_public_booking(v_loja, v_pro, v_servico, v_h, v_h + interval '30 minutes');
  IF v_motivo IS NOT NULL THEN RAISE EXCEPTION 'voltou e não aceita agendamento: %', v_motivo; END IF;
END $$;

ROLLBACK;
