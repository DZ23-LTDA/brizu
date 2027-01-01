-- G4 (parte 3), migração 20261124002200: pedido de remoção de estabelecimento
-- NÃO reivindicado do catálogo, executando o banco em vigor com dados PRÓPRIOS
-- criados nesta transação:
--   1. só o service_role chama as funções; ele só LÊ a tabela de pedidos;
--   2. o pedido tira o perfil da vitrine NA HORA (visão, busca e sitemap) e
--      grava removal_requested_at; repetir não duplica e devolve o mesmo id;
--   3. contato sem consentimento é recusado; com consentimento é gravado;
--   4. perfil reivindicado e slug fora da vitrine são recusados (sem revelar
--      pré-cadastro oculto);
--   5. a retenção apaga contato e motivo em 6 meses e mantém o pedido;
--   6. com pg_cron, a rotina brizu-retencao-remocoes está ativa;
--   7. com a retenção quebrada, não se coleta contato novo;
--   8. com pedido em vigor o perfil não volta à vitrine; resolver: manter fora
--      ou restaurar (motivo obrigatório, trilha no pedido); depois de
--      restaurado, um pedido novo vale;
--   9. tetos por cidade e por dia contra remoção em massa;
--  10. o pedido sobrevive à exclusão do pré-cadastro (prova).
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_u uuid;
  v_import uuid;
  v_loja uuid;
  r record;
  v_id uuid;
BEGIN
  SELECT u.id INTO v_u FROM auth.users u ORDER BY u.created_at LIMIT 1;
  IF v_u IS NULL THEN
    RAISE EXCEPTION 'pré-condição: é preciso um usuário no banco local';
  END IF;
  SELECT s.id INTO v_loja FROM public.shops s
   WHERE NOT EXISTS (SELECT 1 FROM public.pre_registered_businesses p WHERE p.claimed_shop_id = s.id)
   ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'pré-condição: é preciso uma loja sem pré-cadastro no banco local';
  END IF;
  -- uma segunda loja, para a reivindicação depois da remoção (seção 11)
  PERFORM set_config('brizu_teste.loja2', (
    SELECT s.id FROM public.shops s
     WHERE s.id <> v_loja
       AND NOT EXISTS (SELECT 1 FROM public.pre_registered_businesses p WHERE p.claimed_shop_id = s.id)
     ORDER BY s.created_at LIMIT 1)::text, true);
  IF nullif(current_setting('brizu_teste.loja2'), '') IS NULL THEN
    RAISE EXCEPTION 'pré-condição: são precisas duas lojas sem pré-cadastro no banco local';
  END IF;
  PERFORM set_config('brizu_teste.usuario', v_u::text, true);

  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_u, 'teste-remocao.csv', 'BARBER', 'manual') RETURNING id INTO v_import;

  FOR r IN SELECT * FROM (VALUES
    ('livre',   'Teste Remocao Livre',   'teste-remocao-livre-zz',   true),
    ('contato', 'Teste Remocao Contato', 'teste-remocao-contato-zz', true),
    ('oculto',  'Teste Remocao Oculto',  'teste-remocao-oculto-zz',  false),
    ('dono',    'Teste Remocao Dono',    'teste-remocao-dono-zz',    true),
    ('falha_com', 'Teste Remocao Falha Com', 'teste-remocao-falha-com-zz', true),
    ('falha_sem', 'Teste Remocao Falha Sem', 'teste-remocao-falha-sem-zz', true),
    ('teto',    'Teste Remocao Teto',    'teste-remocao-teto-zz',    true),
    ('reivindica', 'Teste Remocao Reivindica', 'teste-remocao-reivindica-zz', true)
  ) AS t(chave, nome, slug, visivel)
  LOOP
    INSERT INTO public.pre_registered_businesses (
      import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, city, state, services,
      catalog_classification, provenance_status, catalog_visible, seo_indexable, vertical
    ) VALUES (
      v_import, 'teste', 'https://teste.invalid/remocao/' || r.chave, r.slug, 'INVITED', 'READY', 'UNIQUE',
      encode(sha256(convert_to('teste-remocao-' || r.chave, 'UTF8')), 'hex'), r.nome, lower(r.nome),
      'Cidade Teste Remocao', 'ZZ', '[{"nome":"Corte Teste"}]',
      'READY_FOR_CATALOG', 'APPROVED', r.visivel, r.visivel, 'BARBER'
    ) RETURNING id INTO v_id;
    PERFORM set_config('brizu_teste.rem_' || r.chave, v_id::text, true);
  END LOOP;
  -- o "dono" é um perfil já reivindicado (tem loja)
  UPDATE public.pre_registered_businesses SET claimed_shop_id = v_loja
   WHERE id = current_setting('brizu_teste.rem_dono')::uuid;
END $$;

-- ===== 12. paridade: "aparece na busca anon" = "a remoção aceita" =====
-- (condição do orquestrador: uma regra só; a remoção lê a mesma projeção da
-- busca). Um pré-cadastro por estado, lido pela busca COMO anon e pedido pela
-- função; cada pedido roda numa subtransação desfeita (não muda nada).
DO $$
DECLARE
  v_import uuid;
  r record;
BEGIN
  SELECT import_id INTO v_import FROM public.pre_registered_businesses
   WHERE id = current_setting('brizu_teste.rem_livre')::uuid;
  FOR r IN SELECT * FROM (VALUES
    -- chave,          status,       classificação,       procedência,      visível
    ('rascunho',      'IMPORTED',   'NOT_REVIEWED',      'PENDING_REVIEW', false),
    ('nao_aprovado',  'INVITED',    'READY_FOR_CATALOG', 'PENDING_REVIEW', false),
    ('oculto',        'INVITED',    'READY_FOR_CATALOG', 'APPROVED',       false),
    ('suspenso',      'SUSPENDED',  'READY_FOR_CATALOG', 'APPROVED',       false),
    ('nao_publicado', 'INVITED',    'READY_FOR_CATALOG', 'APPROVED',       true),
    ('publicado',     'PUBLISHED',  'READY_FOR_CATALOG', 'APPROVED',       true)
  ) AS t(chave, status, classificacao, procedencia, visivel)
  LOOP
    INSERT INTO public.pre_registered_businesses (
      import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, city, state, services,
      catalog_classification, provenance_status, catalog_visible, vertical
    ) VALUES (
      v_import, 'teste', 'https://teste.invalid/paridade/' || r.chave, 'teste-paridade-' || replace(r.chave, '_', '-') || '-zz',
      r.status, 'READY', 'UNIQUE', encode(sha256(convert_to('teste-paridade-' || r.chave, 'UTF8')), 'hex'),
      'Paridade Zeta ' || r.chave, 'paridade zeta ' || r.chave, 'Cidade Paridade', 'ZZ', '[{"nome":"Corte"}]',
      r.classificacao, r.procedencia, r.visivel, 'BARBER'
    );
  END LOOP;
END $$;

-- o lado "aparece": a busca pública, como visitante
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_r jsonb := public.search_barber_catalog('Paridade Zeta', 'ZZ', NULL, NULL, NULL, NULL, 0, 48);
  v_chave text;
BEGIN
  FOREACH v_chave IN ARRAY ARRAY['rascunho','nao_aprovado','oculto','suspenso','nao_publicado','publicado'] LOOP
    PERFORM set_config('brizu_teste.paridade_busca_' || v_chave,
      EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i
               WHERE i->>'name' = 'Paridade Zeta ' || v_chave)::text, true);
  END LOOP;
END $$;
RESET ROLE;

-- o lado "aceita" e a comparação (função reutilizada pela quebra de propósito)
CREATE FUNCTION pg_temp.paridade_divergencias() RETURNS text[] LANGUAGE plpgsql AS $f$
DECLARE
  v_chave text;
  v_aceita boolean;
  v_msg text;
  v_div text[] := '{}';
BEGIN
  FOREACH v_chave IN ARRAY ARRAY['rascunho','nao_aprovado','oculto','suspenso','nao_publicado','publicado'] LOOP
    BEGIN
      PERFORM public.brizu_pedir_remocao_do_catalogo(
        'teste-paridade-' || replace(v_chave, '_', '-') || '-zz', NULL, NULL, false);
      RAISE EXCEPTION 'paridade:desfazer';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg = 'paridade:desfazer' THEN v_aceita := true;
      ELSIF v_msg = 'perfil_nao_encontrado' THEN v_aceita := false;
      ELSE RAISE EXCEPTION 'paridade: recusa inesperada para %: %', v_chave, v_msg;
      END IF;
    END;
    IF v_aceita IS DISTINCT FROM current_setting('brizu_teste.paridade_busca_' || v_chave)::boolean THEN
      v_div := v_div || (v_chave || ': busca=' || current_setting('brizu_teste.paridade_busca_' || v_chave)
                         || ' remoção=' || v_aceita);
    END IF;
  END LOOP;
  RETURN v_div;
END $f$;

DO $$
DECLARE
  v_div text[];
  v_msg text;
BEGIN
  -- controle: os dois estados visíveis aparecem na busca; os quatro ocultos, não
  IF NOT current_setting('brizu_teste.paridade_busca_nao_publicado')::boolean
     OR NOT current_setting('brizu_teste.paridade_busca_publicado')::boolean
     OR current_setting('brizu_teste.paridade_busca_rascunho')::boolean
     OR current_setting('brizu_teste.paridade_busca_suspenso')::boolean THEN
    RAISE EXCEPTION 'controle: a busca anon não separou visíveis e ocultos como esperado';
  END IF;
  v_div := pg_temp.paridade_divergencias();
  IF cardinality(v_div) > 0 THEN
    RAISE EXCEPTION 'a remoção diverge da busca pública: %', v_div;
  END IF;

  -- QUEBRA DE PROPÓSITO: uma remoção que aceita qualquer slug (o predicado
  -- "à mão" errado) TEM de ser acusada; tudo é desfeito no fim do bloco
  BEGIN
    EXECUTE $q$
      CREATE OR REPLACE FUNCTION public.brizu_pedir_remocao_do_catalogo(
        _slug text, _motivo text, _contato text, _consentimento boolean)
      RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $b$
      DECLARE _id uuid;
      BEGIN
        SELECT id INTO _id FROM public.pre_registered_businesses WHERE slug = _slug;
        IF NOT FOUND THEN RAISE EXCEPTION 'perfil_nao_encontrado'; END IF;
        RETURN jsonb_build_object('id', _id, 'efeito', 'removido');
      END $b$
    $q$;
    v_div := pg_temp.paridade_divergencias();
    IF cardinality(v_div) = 0 THEN
      RAISE EXCEPTION 'o teste de paridade não acusou a quebra de propósito';
    END IF;
    RAISE EXCEPTION 'paridade:quebra-desfeita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'paridade:quebra-desfeita' THEN RAISE EXCEPTION '%', v_msg; END IF;
  END;
  -- a função de verdade voltou (a quebra foi desfeita)
  IF cardinality(pg_temp.paridade_divergencias()) > 0 THEN
    RAISE EXCEPTION 'a quebra de propósito não foi desfeita';
  END IF;
END $$;

-- ===== 1. acesso: só o service_role =====
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_pedir_remocao_do_catalogo(text,text,text,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_pedir_remocao_do_catalogo(text,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon/authenticated não podem pedir remoção direto (o limite fica no servidor)';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.brizu_pedir_remocao_do_catalogo(text,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'o service_role deveria poder pedir remoção';
  END IF;
  IF has_table_privilege('anon', 'public.catalog_removal_requests', 'SELECT')
     OR has_table_privilege('authenticated', 'public.catalog_removal_requests', 'SELECT')
     OR has_table_privilege('authenticated', 'public.catalog_removal_requests', 'INSERT') THEN
    RAISE EXCEPTION 'anon/authenticated não podem ler nem gravar pedidos de remoção';
  END IF;
  -- o servidor só lê: gravar, mudar e apagar só pelas funções
  IF NOT has_table_privilege('service_role', 'public.catalog_removal_requests', 'SELECT')
     OR has_table_privilege('service_role', 'public.catalog_removal_requests', 'INSERT')
     OR has_table_privilege('service_role', 'public.catalog_removal_requests', 'UPDATE')
     OR has_table_privilege('service_role', 'public.catalog_removal_requests', 'DELETE')
     OR has_table_privilege('service_role', 'public.catalog_removal_requests', 'TRUNCATE') THEN
    RAISE EXCEPTION 'o service_role deveria só ler a tabela de pedidos';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_resolver_pedido_de_remocao(uuid,text,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_resolver_pedido_de_remocao(uuid,text,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_resolver_pedido_de_remocao(uuid,text,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'só o servidor (service_role) resolve pedidos';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_aplicar_retencao_remocoes()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_agendar_retencao_remocoes()', 'EXECUTE') THEN
    RAISE EXCEPTION 'as rotinas de retenção não podem ser chamadas por anon/authenticated';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.catalog_removal_requests'::regclass) THEN
    RAISE EXCEPTION 'a tabela de pedidos deveria ter RLS ligada';
  END IF;
END $$;

SET LOCAL ROLE service_role;

-- ===== 2. o pedido tira da vitrine na hora; repetir não duplica =====
DO $$
DECLARE
  v_livre uuid := current_setting('brizu_teste.rem_livre')::uuid;
  v_id uuid;
  v_id2 uuid;
  v_r jsonb;
  r record;
BEGIN
  -- controle: antes do pedido o perfil está na vitrine
  IF NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE pre_registration_id = v_livre) THEN
    RAISE EXCEPTION 'controle: o perfil livre deveria estar na vitrine antes do pedido';
  END IF;
  v_r := public.brizu_pedir_remocao_do_catalogo('teste-remocao-livre-zz', '  Não autorizei  ', NULL, false);
  v_id := (v_r->>'id')::uuid;
  IF v_id IS NULL OR v_r->>'efeito' IS DISTINCT FROM 'removido' THEN
    RAISE EXCEPTION 'o pedido deveria devolver o id e o efeito removido: %', v_r;
  END IF;
  SELECT catalog_visible, seo_indexable, removal_requested_at INTO r
    FROM public.pre_registered_businesses WHERE id = v_livre;
  IF r.catalog_visible OR r.seo_indexable OR r.removal_requested_at IS NULL THEN
    RAISE EXCEPTION 'o pedido deveria tirar da vitrine e do índice e marcar a data: %', row_to_json(r);
  END IF;
  IF EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE pre_registration_id = v_livre) THEN
    RAISE EXCEPTION 'o perfil continua na visão pública depois do pedido';
  END IF;
  SELECT * INTO r FROM public.catalog_removal_requests WHERE id = v_id;
  IF r.pre_registration_id IS DISTINCT FROM v_livre OR r.slug <> 'teste-remocao-livre-zz'
     OR r.motivo IS DISTINCT FROM 'Não autorizei' OR r.contato IS NOT NULL OR r.contato_consentido_em IS NOT NULL
     OR r.status <> 'removido_da_vitrine' THEN
    RAISE EXCEPTION 'pedido gravado errado: %', row_to_json(r);
  END IF;
  -- repetir (o perfil já saiu da vitrine) devolve o mesmo pedido
  v_id2 := (public.brizu_pedir_remocao_do_catalogo('teste-remocao-livre-zz', 'outra vez', NULL, false)->>'id')::uuid;
  IF v_id2 IS DISTINCT FROM v_id THEN
    RAISE EXCEPTION 'pedido repetido deveria devolver o mesmo id: % / %', v_id, v_id2;
  END IF;
  IF (SELECT count(*) FROM public.catalog_removal_requests WHERE pre_registration_id = v_livre) <> 1 THEN
    RAISE EXCEPTION 'pedido repetido duplicou a linha';
  END IF;
END $$;

-- ===== 3. contato: só com consentimento =====
DO $$
DECLARE
  v_msg text;
  v_estado text;
  v_id uuid;
  r record;
BEGIN
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('teste-remocao-contato-zz', NULL, 'dono@exemplo.test', false);
    RAISE EXCEPTION 'contato sem consentimento foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
  END;
  -- a recusa não tirou da vitrine (nada foi gravado)
  IF NOT (SELECT catalog_visible FROM public.pre_registered_businesses
           WHERE id = current_setting('brizu_teste.rem_contato')::uuid) THEN
    RAISE EXCEPTION 'pedido recusado tirou o perfil da vitrine';
  END IF;
  v_id := (public.brizu_pedir_remocao_do_catalogo('teste-remocao-contato-zz', NULL, ' dono@exemplo.test ', true)->>'id')::uuid;
  SELECT * INTO r FROM public.catalog_removal_requests WHERE id = v_id;
  IF r.contato IS DISTINCT FROM 'dono@exemplo.test' OR r.contato_consentido_em IS NULL THEN
    RAISE EXCEPTION 'contato com consentimento gravado errado: %', row_to_json(r);
  END IF;
END $$;

-- ===== 4. reivindicado: só registro para a equipe, sem efeito; oculto: recusado =====
DO $$
DECLARE
  v_msg text;
  v_dono uuid := current_setting('brizu_teste.rem_dono')::uuid;
  v_r jsonb;
  r record;
BEGIN
  v_r := public.brizu_pedir_remocao_do_catalogo('teste-remocao-dono-zz', 'quero tirar', NULL, false);
  IF v_r->>'efeito' IS DISTINCT FROM 'registrado' THEN
    RAISE EXCEPTION 'perfil reivindicado deveria só registrar o pedido: %', v_r;
  END IF;
  SELECT catalog_visible, seo_indexable, removal_requested_at INTO r
    FROM public.pre_registered_businesses WHERE id = v_dono;
  IF NOT r.catalog_visible OR NOT r.seo_indexable OR r.removal_requested_at IS NOT NULL THEN
    RAISE EXCEPTION 'pedido anônimo mexeu no perfil reivindicado: %', row_to_json(r);
  END IF;
  IF (SELECT status FROM public.catalog_removal_requests WHERE id = (v_r->>'id')::uuid)
       IS DISTINCT FROM 'registrado_para_equipe' THEN
    RAISE EXCEPTION 'o registro para a equipe não ficou gravado';
  END IF;
  -- repetir devolve o mesmo registro, ainda sem efeito
  IF (public.brizu_pedir_remocao_do_catalogo('teste-remocao-dono-zz', NULL, NULL, false)->>'id')
       IS DISTINCT FROM v_r->>'id'
     OR NOT (SELECT catalog_visible FROM public.pre_registered_businesses WHERE id = v_dono) THEN
    RAISE EXCEPTION 'pedido repetido do perfil reivindicado errou';
  END IF;
  -- pré-cadastro oculto: a resposta é a mesma de slug inexistente
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('teste-remocao-oculto-zz', NULL, NULL, false);
    RAISE EXCEPTION 'pré-cadastro oculto aceitou pedido (revela que existe)';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'perfil_nao_encontrado' THEN RAISE EXCEPTION 'oculto recusado por outro motivo: %', v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('slug-que-nao-existe-zz', NULL, NULL, false);
    RAISE EXCEPTION 'slug inexistente aceitou pedido';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'perfil_nao_encontrado' THEN RAISE EXCEPTION 'inexistente recusado por outro motivo: %', v_msg; END IF;
  END;
END $$;

RESET ROLE;

-- ===== 5. retenção: contato e motivo saem em 6 meses, o pedido fica =====
DO $$
DECLARE
  v_contato uuid := current_setting('brizu_teste.rem_contato')::uuid;
  v_livre uuid := current_setting('brizu_teste.rem_livre')::uuid;
  v_r jsonb;
  r record;
BEGIN
  -- controle: contato e motivo recentes não saem
  PERFORM public.brizu_aplicar_retencao_remocoes();
  IF (SELECT contato FROM public.catalog_removal_requests WHERE pre_registration_id = v_contato) IS NULL
     OR (SELECT motivo FROM public.catalog_removal_requests WHERE pre_registration_id = v_livre) IS NULL THEN
    RAISE EXCEPTION 'a retenção apagou contato ou motivo recente';
  END IF;
  UPDATE public.catalog_removal_requests
     SET contato_consentido_em = now() - interval '6 months 1 day'
   WHERE pre_registration_id = v_contato;
  UPDATE public.catalog_removal_requests
     SET created_at = now() - interval '6 months 1 day'
   WHERE pre_registration_id = v_livre;
  -- baldes do limite: desta rota e velho sai; recente fica; de outra rota fica
  INSERT INTO public.rate_limit_buckets (key, window_start, count, updated_at) VALUES
    ('remocao-catalogo:teste-velho', now() - interval '3 days', 1, now() - interval '3 days'),
    ('remocao-catalogo:teste-novo', now(), 1, now()),
    ('outra-rota:teste-velho', now() - interval '3 days', 1, now() - interval '3 days');
  v_r := public.brizu_aplicar_retencao_remocoes();
  IF (v_r->>'contatos_apagados')::int < 1 OR (v_r->>'motivos_apagados')::int < 1 THEN
    RAISE EXCEPTION 'a retenção não apagou contato ou motivo vencido: %', v_r;
  END IF;
  IF (SELECT motivo FROM public.catalog_removal_requests WHERE pre_registration_id = v_livre) IS NOT NULL THEN
    RAISE EXCEPTION 'motivo vencido continuou';
  END IF;
  IF (v_r->>'baldes_apagados')::int < 1
     OR EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'remocao-catalogo:teste-velho')
     OR NOT EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'remocao-catalogo:teste-novo')
     OR NOT EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'outra-rota:teste-velho') THEN
    RAISE EXCEPTION 'a retenção dos baldes do limite errou: %', v_r;
  END IF;
  SELECT * INTO r FROM public.catalog_removal_requests WHERE pre_registration_id = v_contato;
  IF NOT FOUND THEN RAISE EXCEPTION 'a retenção apagou o pedido (deveria ficar como prova)'; END IF;
  IF r.contato IS NOT NULL OR r.contato_consentido_em IS NOT NULL THEN
    RAISE EXCEPTION 'contato vencido continuou: %', row_to_json(r);
  END IF;
END $$;

-- ===== 7. retenção quebrada: não se coleta contato novo =====
CREATE FUNCTION pg_temp.retencao_quebrada() RETURNS trigger LANGUAGE plpgsql AS $t$
BEGIN
  RAISE EXCEPTION 'retenção quebrada de propósito';
END $t$;
CREATE TRIGGER teste_retencao_quebrada BEFORE UPDATE ON public.catalog_removal_requests
  FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.retencao_quebrada();
DO $$
DECLARE v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('teste-remocao-falha-com-zz', NULL, 'dono@exemplo.test', true);
    RAISE EXCEPTION 'com a retenção quebrada, o pedido com contato foi aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'retencao_falhou' THEN RAISE EXCEPTION 'recusado por outro motivo: %', v_msg; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.catalog_removal_requests
              WHERE pre_registration_id = current_setting('brizu_teste.rem_falha_com')::uuid)
     OR NOT (SELECT catalog_visible FROM public.pre_registered_businesses
              WHERE id = current_setting('brizu_teste.rem_falha_com')::uuid) THEN
    RAISE EXCEPTION 'pedido recusado gravou algo';
  END IF;
  -- sem contato não há dado pessoal: o pedido segue (a rotina diária refaz)
  IF public.brizu_pedir_remocao_do_catalogo('teste-remocao-falha-sem-zz', NULL, NULL, false) IS NULL THEN
    RAISE EXCEPTION 'pedido sem contato deveria seguir com a retenção quebrada';
  END IF;
END $$;
DROP TRIGGER teste_retencao_quebrada ON public.catalog_removal_requests;

-- ===== 8. pedido em vigor segura o perfil fora; resolução auditada =====
DO $$
DECLARE
  v_livre uuid := current_setting('brizu_teste.rem_livre')::uuid;
  v_sem uuid := current_setting('brizu_teste.rem_falha_sem')::uuid;
  v_ator uuid;
  v_pedido uuid;
  v_novo uuid;
  v_restricao text;
  v_msg text;
  r record;
BEGIN
  SELECT u.id INTO v_ator FROM auth.users u ORDER BY u.created_at LIMIT 1;
  -- nem a revisão do catálogo devolve à vitrine com o pedido em vigor
  BEGIN
    UPDATE public.pre_registered_businesses SET catalog_visible = true WHERE id = v_livre;
    RAISE EXCEPTION 'perfil com pedido de remoção voltou à vitrine';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    IF v_restricao IS DISTINCT FROM 'pre_registered_businesses_remocao_fora_da_vitrine' THEN
      RAISE EXCEPTION 'barrado por % e não pela regra da remoção', v_restricao;
    END IF;
  END;
  -- manter fora: fecha o pedido com quem e quando
  SELECT id INTO v_pedido FROM public.catalog_removal_requests WHERE pre_registration_id = v_livre;
  IF public.brizu_resolver_pedido_de_remocao(v_pedido, 'manter', NULL, v_ator) <> 'mantido_fora' THEN
    RAISE EXCEPTION 'manter fora devolveu outro status';
  END IF;
  SELECT * INTO r FROM public.catalog_removal_requests WHERE id = v_pedido;
  IF r.status <> 'mantido_fora' OR r.resolvido_em IS NULL OR r.resolvido_por IS DISTINCT FROM v_ator THEN
    RAISE EXCEPTION 'manter fora sem trilha: %', row_to_json(r);
  END IF;
  -- a decisão vai para a auditoria da plataforma na mesma transação
  IF NOT EXISTS (SELECT 1 FROM public.platform_audit_log
                  WHERE action = 'catalogo_remocao_manter' AND actor_id = v_ator
                    AND metadata->>'pedido_id' = v_pedido::text
                    AND metadata->>'status' = 'mantido_fora') THEN
    RAISE EXCEPTION 'manter fora sem registro em platform_audit_log';
  END IF;
  -- pedido repetido de perfil mantido fora devolve o mesmo e segue oculto
  IF (public.brizu_pedir_remocao_do_catalogo('teste-remocao-livre-zz', NULL, NULL, false)->>'id')::uuid
       IS DISTINCT FROM v_pedido
     OR (SELECT catalog_visible FROM public.pre_registered_businesses WHERE id = v_livre) THEN
    RAISE EXCEPTION 'pedido repetido de perfil mantido fora errou';
  END IF;
  BEGIN
    PERFORM public.brizu_resolver_pedido_de_remocao(v_pedido, 'manter', NULL, v_ator);
    RAISE EXCEPTION 'pedido já mantido fora foi mantido de novo';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'pedido_ja_resolvido' THEN RAISE EXCEPTION 'recusado por outro motivo: %', v_msg; END IF;
  END;
  -- "manter fora" não é sem volta: a equipe ainda pode restaurar
  v_msg := public.brizu_resolver_pedido_de_remocao(v_pedido, 'restaurar', 'engano da equipe', v_ator);
  SELECT catalog_visible, removal_requested_at INTO r FROM public.pre_registered_businesses WHERE id = v_livre;
  IF v_msg <> 'restaurado' OR NOT r.catalog_visible THEN
    RAISE EXCEPTION 'restaurar um pedido mantido fora deveria devolver o perfil: % %', v_msg, row_to_json(r);
  END IF;
  -- registro sem efeito (perfil reivindicado): só arquiva; nunca "restaura"
  SELECT id INTO v_pedido FROM public.catalog_removal_requests
   WHERE pre_registration_id = current_setting('brizu_teste.rem_dono')::uuid;
  BEGIN
    PERFORM public.brizu_resolver_pedido_de_remocao(v_pedido, 'restaurar', 'não se aplica', v_ator);
    RAISE EXCEPTION 'registro de perfil reivindicado foi restaurado';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'pedido_ja_resolvido' THEN RAISE EXCEPTION 'recusado por outro motivo: %', v_msg; END IF;
  END;
  IF public.brizu_resolver_pedido_de_remocao(v_pedido, 'manter', NULL, v_ator) <> 'arquivado' THEN
    RAISE EXCEPTION 'registro de perfil reivindicado deveria ser arquivado';
  END IF;
  -- restaurar exige motivo e ator
  SELECT id INTO v_pedido FROM public.catalog_removal_requests WHERE pre_registration_id = v_sem;
  BEGIN
    PERFORM public.brizu_resolver_pedido_de_remocao(v_pedido, 'restaurar', '  ', v_ator);
    RAISE EXCEPTION 'restaurar sem motivo foi aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'motivo_obrigatorio' THEN RAISE EXCEPTION 'recusado por outro motivo: %', v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_resolver_pedido_de_remocao(v_pedido, 'restaurar', 'confirmado', NULL);
    RAISE EXCEPTION 'resolução sem ator foi aceita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'decisao_invalida' THEN RAISE EXCEPTION 'recusado por outro motivo: %', v_msg; END IF;
  END;
  IF public.brizu_resolver_pedido_de_remocao(v_pedido, 'restaurar', 'pedido de quem não é o titular', v_ator)
       <> 'restaurado' THEN
    RAISE EXCEPTION 'restaurar devolveu outro status';
  END IF;
  SELECT * INTO r FROM public.pre_registered_businesses WHERE id = v_sem;
  IF NOT r.catalog_visible OR r.removal_requested_at IS NOT NULL OR r.seo_indexable THEN
    RAISE EXCEPTION 'restaurar deveria voltar à vitrine (fora do Google até revisão): %', row_to_json(r);
  END IF;
  IF (SELECT resolucao_motivo FROM public.catalog_removal_requests WHERE id = v_pedido)
       IS DISTINCT FROM 'pedido de quem não é o titular' THEN
    RAISE EXCEPTION 'restauração sem o motivo na trilha';
  END IF;
  -- depois de restaurado, um pedido novo vale (e tira da vitrine de novo)
  v_novo := (public.brizu_pedir_remocao_do_catalogo('teste-remocao-falha-sem-zz', NULL, NULL, false)->>'id')::uuid;
  IF v_novo IS NULL OR v_novo = v_pedido
     OR (SELECT catalog_visible FROM public.pre_registered_businesses WHERE id = v_sem) THEN
    RAISE EXCEPTION 'pedido novo depois da restauração não valeu';
  END IF;
END $$;

-- ===== 11. reivindicação depois da remoção: a loja do dono volta à vitrine =====
-- (a corrida pedido x reivindicação é serializada pela trava da linha; se o
-- pedido vence, a reivindicação que vem depois desfaz a remoção)
DO $$
DECLARE
  v_perfil uuid := current_setting('brizu_teste.rem_reivindica')::uuid;
  v_pedido uuid;
  r record;
BEGIN
  v_pedido := (public.brizu_pedir_remocao_do_catalogo('teste-remocao-reivindica-zz', NULL, NULL, false)->>'id')::uuid;
  IF (SELECT catalog_visible FROM public.pre_registered_businesses WHERE id = v_perfil) THEN
    RAISE EXCEPTION 'controle: o pedido deveria ter tirado o perfil da vitrine';
  END IF;
  -- a reivindicação grava a loja (redeem_pre_registration_claim também muda o
  -- status, cuja transição tem regra própria; o gatilho olha claimed_shop_id)
  UPDATE public.pre_registered_businesses
     SET claimed_shop_id = current_setting('brizu_teste.loja2')::uuid,
         claimed_by = current_setting('brizu_teste.usuario')::uuid, claimed_at = now()
   WHERE id = v_perfil;
  SELECT catalog_visible, removal_requested_at INTO r
    FROM public.pre_registered_businesses WHERE id = v_perfil;
  IF NOT r.catalog_visible OR r.removal_requested_at IS NOT NULL THEN
    RAISE EXCEPTION 'perfil reivindicado ficou fora da vitrine pelo pedido anônimo: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.catalog_removal_requests WHERE id = v_pedido;
  IF r.status <> 'superado_por_reivindicacao' OR r.resolvido_em IS NULL THEN
    RAISE EXCEPTION 'o pedido não foi encerrado pela reivindicação: %', row_to_json(r);
  END IF;
  -- e um pedido novo sobre a loja reivindicada só registra, sem efeito
  IF public.brizu_pedir_remocao_do_catalogo('teste-remocao-reivindica-zz', NULL, NULL, false)->>'efeito'
       IS DISTINCT FROM 'registrado'
     OR NOT (SELECT catalog_visible FROM public.pre_registered_businesses WHERE id = v_perfil) THEN
    RAISE EXCEPTION 'pedido sobre a loja reivindicada teve efeito';
  END IF;
END $$;

-- ===== 9. tetos contra remoção em massa: por cidade e por dia =====
DO $$
DECLARE v_msg text;
BEGIN
  -- 20 pedidos hoje na cidade do perfil "teto" (pedidos de prova, sem perfil)
  INSERT INTO public.catalog_removal_requests (pre_registration_id, slug, cidade, uf)
  SELECT NULL, 'teste-cidade-' || g || '-zz', 'cidade teste remocao', 'zz'
    FROM generate_series(1, 20 - (SELECT count(*) FROM public.catalog_removal_requests
                                  WHERE created_at >= date_trunc('day', now())
                                    AND status <> 'registrado_para_equipe'
                                    AND lower(cidade) = 'cidade teste remocao' AND upper(uf) = 'ZZ')) g;
  -- registros sem efeito (perfil reivindicado) não contam no teto: com 19
  -- pedidos que removem e vários registros, ainda cabe um
  IF (SELECT count(*) FROM public.catalog_removal_requests
       WHERE status = 'registrado_para_equipe' AND lower(cidade) = 'cidade teste remocao') = 0 THEN
    RAISE EXCEPTION 'controle: a prova deveria ter registros sem efeito nesta cidade';
  END IF;
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('teste-remocao-teto-zz', NULL, NULL, false);
    RAISE EXCEPTION 'o pedido 21 da cidade no dia passou do teto';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'limite_global' THEN RAISE EXCEPTION 'teto da cidade recusado por outro motivo: %', v_msg; END IF;
  END;
  IF NOT (SELECT catalog_visible FROM public.pre_registered_businesses
           WHERE id = current_setting('brizu_teste.rem_teto')::uuid) THEN
    RAISE EXCEPTION 'pedido barrado pelo teto tirou o perfil da vitrine';
  END IF;
  -- teto do dia: 300 pedidos novos em qualquer cidade
  UPDATE public.pre_registered_businesses SET city = 'Outra Cidade Teste'
   WHERE id = current_setting('brizu_teste.rem_teto')::uuid;
  INSERT INTO public.catalog_removal_requests (pre_registration_id, slug, cidade, uf)
  SELECT NULL, 'teste-dia-' || g || '-zz', 'cidade ' || g, 'ZZ'
    FROM generate_series(1, 300 - (SELECT count(*) FROM public.catalog_removal_requests
                                   WHERE created_at >= date_trunc('day', now())
                                     AND status <> 'registrado_para_equipe')) g;
  BEGIN
    PERFORM public.brizu_pedir_remocao_do_catalogo('teste-remocao-teto-zz', NULL, NULL, false);
    RAISE EXCEPTION 'o pedido 301 do dia passou do teto';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'limite_global' THEN RAISE EXCEPTION 'teto do dia recusado por outro motivo: %', v_msg; END IF;
  END;
  -- o pedido em vigor continua respondendo, mesmo no teto
  IF public.brizu_pedir_remocao_do_catalogo('teste-remocao-falha-sem-zz', NULL, NULL, false) IS NULL THEN
    RAISE EXCEPTION 'pedido repetido deveria responder mesmo no teto';
  END IF;
END $$;

-- ===== 10. o pedido sobrevive à exclusão do pré-cadastro (prova) =====
DO $$
DECLARE
  v_contato uuid := current_setting('brizu_teste.rem_contato')::uuid;
  v_pedido uuid;
BEGIN
  SELECT id INTO v_pedido FROM public.catalog_removal_requests WHERE pre_registration_id = v_contato;
  DELETE FROM public.pre_registered_businesses WHERE id = v_contato;
  IF NOT EXISTS (SELECT 1 FROM public.catalog_removal_requests
                  WHERE id = v_pedido AND pre_registration_id IS NULL
                    AND slug = 'teste-remocao-contato-zz' AND cidade = 'Cidade Teste Remocao') THEN
    RAISE EXCEPTION 'o pedido sumiu (ou perdeu o slug e a cidade) com a exclusão do pré-cadastro';
  END IF;
END $$;

-- ===== 6. rotina agendada (só com pg_cron) =====
DO $$
DECLARE v_n integer;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $q$SELECT count(*) FROM cron.job
                WHERE jobname = 'brizu-retencao-remocoes' AND active
                  AND schedule = '27 4 * * *'
                  AND command = 'SELECT public.brizu_aplicar_retencao_remocoes();'$q$ INTO v_n;
    IF v_n <> 1 THEN RAISE EXCEPTION 'a rotina brizu-retencao-remocoes não está ativa'; END IF;
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'remoção do catálogo OK'; END $$;

ROLLBACK;
