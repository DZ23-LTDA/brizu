-- R66 (20261124003600): a chave do emissor de nota por papel, por estabelecimento e pela API.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: com is_shop_manager no lugar de is_shop_owner, sem o "e.versao = _versao", sem o "s.shop_id = _shop_id" do
-- serviço, ou com EXECUTE para authenticated, este arquivo REPROVA.
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();   -- com ficha no estabelecimento
  v_estranho constant uuid := gen_random_uuid();   -- conta sem vínculo nenhum
  v_outra constant uuid := gen_random_uuid();   -- dona de outro estabelecimento
  v_loja uuid; v_outra_loja uuid; v_serv uuid; v_serv_da_outra uuid;
  v_versao uuid; v_velha uuid; v_j jsonb; v_r text; v_papel text; p record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'emissor-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_outra]) AS u;
  INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
  VALUES (v_dona, 'Estúdio NF', 'prova-nf-' || replace(v_dona::text, '-', ''), '11.222.333/0001-81', ARRAY['salao']) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_outra, 'Outro', 'prova-nf-' || replace(v_outra::text, '-', ''), ARRAY['salao']) RETURNING id INTO v_outra_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Cliente NF', '11955550002');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes)
  VALUES (v_outra_loja, 'Barba', 40, 30) RETURNING id INTO v_serv_da_outra;
  SET LOCAL session_replication_role = origin;

  -- sem cadastro: quem configura vê vazio
  v_j := public.brizu_emissor_ver(v_loja, v_admin);
  IF v_j->'emissor' IS DISTINCT FROM 'null'::jsonb OR (v_j->>'pode_remover')::boolean IS NOT FALSE OR (v_j->>'tem_cnpj')::boolean IS NOT TRUE
     OR jsonb_array_length(v_j->'servicos') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: visão da administração sem cadastro: %', v_j;
  END IF;

  -- cadastrar, e quem chega com a tela velha (versao nula) não sobrescreve
  IF public.brizu_emissor_gravar(v_loja, v_admin, 'motor_brizu', 'enc1:primeira', '1111', NULL) IS DISTINCT FROM 'ok'
     OR public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:intrusa', '9999', NULL) IS DISTINCT FROM 'mudou' THEN
    RAISE EXCEPTION 'FALHOU: cadastro ou cadastro por cima';
  END IF;
  v_j := public.brizu_emissor_ver(v_loja, v_dona);
  v_velha := (v_j->'emissor'->>'versao')::uuid;
  IF v_j::text LIKE '%enc1:%' OR v_j->'emissor'->>'final' IS DISTINCT FROM '1111' OR (v_j->>'pode_remover')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: a visão da dona traz a chave ou está errada: %', v_j;
  END IF;

  -- cada papel em cada função. Com uma versão que não existe, quem pode recebe 'mudou' e nada é gravado
  FOR p IN
    SELECT * FROM (VALUES
      ('dona', v_dona, true, true), ('sócia', v_socia, true, true), ('administração', v_admin, true, false),
      ('gerência', v_gerente, false, false), ('recepção', v_recepcao, false, false), ('profissional', v_prof, false, false),
      ('cliente', v_cliente, false, false), ('estranho', v_estranho, false, false),
      ('dona de outro estabelecimento', v_outra, false, false), ('sem conta', NULL::uuid, false, false)
    ) AS t(papel, conta, configura, remove) LOOP
    IF (public.brizu_emissor_ver(v_loja, p.conta) IS NOT NULL) IS DISTINCT FROM p.configura
       OR (public.brizu_emissor_ver(v_loja, p.conta)->>'pode_remover')::boolean IS DISTINCT FROM (CASE WHEN p.configura THEN p.remove END) THEN
      RAISE EXCEPTION 'FALHOU: ver, %', p.papel;
    END IF;
    IF public.brizu_emissor_gravar(v_loja, p.conta, 'motor_brizu', 'enc1:x', 'aaaa', gen_random_uuid())
       IS DISTINCT FROM (CASE WHEN p.configura THEN 'mudou' ELSE 'sem_permissao' END) THEN
      RAISE EXCEPTION 'FALHOU: gravar, %', p.papel;
    END IF;
    IF EXISTS (SELECT 1 FROM public.brizu_emissor_para_testar(v_loja, p.conta)) IS DISTINCT FROM p.configura THEN
      RAISE EXCEPTION 'FALHOU: ler a chave cifrada, %', p.papel;
    END IF;
    IF public.brizu_emissor_testado(v_loja, p.conta, v_velha, 'conta_parada', NULL, NULL) IS DISTINCT FROM p.configura THEN
      RAISE EXCEPTION 'FALHOU: gravar o teste, %', p.papel;
    END IF;
    IF public.brizu_emissor_remover(v_loja, p.conta, gen_random_uuid())
       IS DISTINCT FROM (CASE WHEN p.remove THEN 'mudou' ELSE 'sem_permissao' END) THEN
      RAISE EXCEPTION 'FALHOU: remover, %', p.papel;
    END IF;
    IF public.brizu_servico_na_nota_gravar(v_loja, p.conta, v_serv, NULL, NULL)
       IS DISTINCT FROM (CASE WHEN p.configura THEN 'ok' ELSE 'sem_permissao' END) THEN
      RAISE EXCEPTION 'FALHOU: serviço na nota, %', p.papel;
    END IF;
  END LOOP;
  IF (SELECT t.chave_cifrada || t.cnpj FROM public.brizu_emissor_para_testar(v_loja, v_socia) t)
     IS DISTINCT FROM 'enc1:primeira11222333000181' THEN
    RAISE EXCEPTION 'FALHOU: a sócia não consegue testar';
  END IF;

  -- teste certo; o CNPJ muda depois e a tela fica sabendo
  IF public.brizu_emissor_testado(v_loja, v_gerente, v_velha, NULL, '11222333000181', '060101') IS NOT FALSE
     OR public.brizu_emissor_testado(v_loja, v_socia, v_velha, NULL, '11222333000181', '060101') IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: o teste não foi gravado';
  END IF;
  v_j := public.brizu_emissor_ver(v_loja, v_dona)->'emissor';
  IF v_j->>'codigo' IS DISTINCT FROM '060101' OR (v_j->>'cnpj_mudou')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'FALHOU: teste certo: %', v_j; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET cnpj = '11444777000161' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'cnpj_mudou')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: trocar o CNPJ não derrubou a conferência';
  END IF;

  -- trocar: nasce sem teste, e o resultado do teste da chave antiga não vale para a nova
  IF public.brizu_emissor_gravar(v_loja, v_socia, 'motor_brizu', 'enc1:segunda', '2222', v_velha) IS DISTINCT FROM 'ok'
     OR public.brizu_emissor_gravar(v_loja, v_admin, 'motor_brizu', 'enc1:atrasada', '3333', v_velha) IS DISTINCT FROM 'mudou'
     OR public.brizu_emissor_testado(v_loja, v_dona, v_velha, NULL, '11444777000161', '060101') IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: troca';
  END IF;
  v_j := public.brizu_emissor_ver(v_loja, v_dona)->'emissor';
  v_versao := (v_j->>'versao')::uuid;
  IF v_j->>'final' IS DISTINCT FROM '2222' OR v_j->>'testada_em' IS NOT NULL OR v_j->>'codigo' IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: a chave trocada herdou o teste: %', v_j;
  END IF;

  -- remover: administração não; versão velha não; sócia sim, e o registro fica
  IF public.brizu_emissor_remover(v_loja, v_admin, v_versao) IS DISTINCT FROM 'sem_permissao'
     OR public.brizu_emissor_remover(v_loja, v_outra, v_versao) IS DISTINCT FROM 'sem_permissao'
     OR public.brizu_emissor_remover(v_loja, v_dona, v_velha) IS DISTINCT FROM 'mudou'
     OR public.brizu_emissor_remover(v_outra_loja, v_outra, v_versao) IS DISTINCT FROM 'mudou'
     OR public.brizu_emissor_remover(v_loja, v_socia, v_versao) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: remoção';
  END IF;
  SELECT string_agg(h->>'acao', ',') INTO v_r FROM jsonb_array_elements(public.brizu_emissor_ver(v_loja, v_dona)->'historico') h;
  IF v_r IS DISTINCT FROM 'removeu,trocou,cadastrou' THEN RAISE EXCEPTION 'FALHOU: histórico: %', v_r; END IF;

  -- serviço: o de outro estabelecimento não entra; os dois vazios voltam ao padrão
  IF public.brizu_servico_na_nota_gravar(v_loja, v_dona, v_serv_da_outra, 'x', NULL) IS DISTINCT FROM 'nao_encontrado'
     OR public.brizu_servico_na_nota_gravar(v_loja, v_admin, v_serv, 'Serviço de beleza', '060101') IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: serviço na nota';
  END IF;
  IF public.brizu_emissor_ver(v_loja, v_dona)->'servicos'->0->>'texto' IS DISTINCT FROM 'Serviço de beleza' THEN
    RAISE EXCEPTION 'FALHOU: o texto do serviço não ficou';
  END IF;
  PERFORM public.brizu_servico_na_nota_gravar(v_loja, v_admin, v_serv, NULL, NULL);
  IF EXISTS (SELECT 1 FROM private.brizu_servico_na_nota n WHERE n.service_id = v_serv) THEN
    RAISE EXCEPTION 'FALHOU: vazio não voltou ao padrão';
  END IF;

  -- pela API: nem a dona executa as funções nem lê as tabelas
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel, 'public.brizu_emissor_ver(uuid,uuid)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'public.brizu_emissor_gravar(uuid,uuid,text,text,text,uuid)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'public.brizu_emissor_para_testar(uuid,uuid)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'public.brizu_emissor_testado(uuid,uuid,uuid,text,text,text,uuid)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'public.brizu_emissor_remover(uuid,uuid,uuid)', 'EXECUTE')
       OR has_function_privilege(v_papel, 'public.brizu_servico_na_nota_gravar(uuid,uuid,uuid,text,text)', 'EXECUTE')
       OR has_table_privilege(v_papel, 'private.brizu_emissor_da_loja', 'SELECT') THEN
      RAISE EXCEPTION 'FALHOU: % alcança o emissor pela API', v_papel;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
