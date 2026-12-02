-- Comportamento das RPCs do assistente "Configure sua loja" no banco EM VIGOR
-- (correção 11, item 3: substitui conferências de texto de migração em
-- tests/unit/configurar-loja.test.ts). As RPCs são CHAMADAS como anon, sem
-- sessão, como outro usuário e como o dono, e o teste confere o que ficou gravado.
--
--   brizu_assistente_servicos / brizu_assistente_equipe / brizu_assistente_publicar
--   e a restrição shops_motor_brizu.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- Cenário (como postgres): uma loja do motor do Brizu, com dono, que pode
-- escrever, tem vaga e um profissional ativo. Os ids vão para as próximas
-- etapas em variáveis da transação (brizu_teste.*).
DO $$
DECLARE
  v_loja uuid;
  v_dono uuid;
  v_outro uuid;
  v_orfao uuid;
  v_prof uuid;
  v_faltando text[];
  v_dono_outra uuid;
  v_membro uuid;
BEGIN
  -- a loja tem de estar PRONTA pela própria régua do banco
  -- (barber_onboarding_readiness, perguntada como o dono dela; pendência só
  -- 'bookings_disabled', que o publicar ignora), para o publicar com sucesso
  -- ser exercitado de forma determinística
  FOR v_loja, v_dono IN
    SELECT s.id, s.owner_id
      FROM public.shops s
     WHERE s.business_type = 'barbearia' AND s.owner_id IS NOT NULL
       AND public.dz23_can_write(s.id) AND public.dz23_within_professional_limit(s.id)
       AND EXISTS (SELECT 1 FROM public.professionals p WHERE p.shop_id = s.id AND p.active)
     ORDER BY s.created_at
  LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);
    SELECT coalesce(array_agg(x) FILTER (WHERE x <> 'bookings_disabled'), '{}') INTO v_faltando
      FROM public.barber_onboarding_readiness(v_loja) r, unnest(coalesce(r.missing, '{}'::text[])) x;
    EXIT WHEN cardinality(v_faltando) = 0;
    v_loja := NULL;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'sem loja PRONTA do Brizu (com dono, escrita, vaga e profissional ativo) no banco local';
  END IF;
  -- um usuário SEM vínculo nenhum com esta loja (nem dono, nem membro, nem profissional)
  SELECT u.id INTO v_outro FROM auth.users u
   WHERE u.id IS DISTINCT FROM v_dono
     AND NOT public.is_shop_member(v_loja, u.id)
     AND NOT EXISTS (SELECT 1 FROM public.professionals p WHERE p.shop_id = v_loja AND p.user_id = u.id)
   LIMIT 1;
  IF v_outro IS NULL THEN
    RAISE EXCEPTION 'sem um usuário alheio à loja no banco local';
  END IF;
  -- o dono de OUTRA loja (sem vínculo com esta)
  SELECT s.owner_id INTO v_dono_outra FROM public.shops s
   WHERE s.id <> v_loja AND s.owner_id IS NOT NULL AND s.owner_id <> v_dono
     AND NOT public.is_shop_member(v_loja, s.owner_id)
   ORDER BY s.created_at LIMIT 1;
  IF v_dono_outra IS NULL THEN
    RAISE EXCEPTION 'sem dono de outra loja no banco local';
  END IF;
  -- um ADMIN da equipe desta loja que não é o dono (membro criado aqui, na
  -- transação desfeita): o assistente é só do dono, nem a equipe usa
  SELECT u.id INTO v_membro FROM auth.users u
   WHERE u.id NOT IN (v_dono, v_outro, v_dono_outra)
     AND NOT EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = v_loja AND m.user_id = u.id)
   LIMIT 1;
  IF v_membro IS NULL THEN
    RAISE EXCEPTION 'sem um terceiro usuário para virar membro da equipe no banco local';
  END IF;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_membro, 'admin');
  IF NOT public.is_shop_member(v_loja, v_membro) THEN
    RAISE EXCEPTION 'pré-condição: o membro criado deveria contar como membro da loja';
  END IF;
  -- serviço que o dono deixou SEM ninguém de propósito: o assistente não pode religá-lo
  INSERT INTO public.services (shop_id, name, duration_minutes, price, active, public_visible)
  VALUES (v_loja, 'Teste Assistente Sem Ninguém', 30, 10, true, true)
  RETURNING id INTO v_orfao;
  SELECT p.id INTO v_prof FROM public.professionals p
   WHERE p.shop_id = v_loja AND p.active ORDER BY p.created_at LIMIT 1;

  PERFORM set_config('brizu_teste.loja', v_loja::text, true);
  PERFORM set_config('brizu_teste.dono', v_dono::text, true);
  PERFORM set_config('brizu_teste.outro', v_outro::text, true);
  PERFORM set_config('brizu_teste.dono_outra', v_dono_outra::text, true);
  PERFORM set_config('brizu_teste.membro', v_membro::text, true);
  PERFORM set_config('brizu_teste.orfao', v_orfao::text, true);
  PERFORM set_config('brizu_teste.prof', v_prof::text, true);
  -- retrato COMPLETO do que é desta loja (linha da loja, serviços,
  -- profissionais, vínculos e membros): nenhuma chamada recusada pode mudá-lo
  PERFORM set_config('brizu_teste.retrato', md5(concat_ws('|',
      (SELECT row_to_json(x)::text FROM public.shops x WHERE x.id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.services x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.professionals x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.professional_id, x.service_id)
         FROM public.professional_services x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.shop_members x WHERE x.shop_id = v_loja))), true);
  PERFORM set_config('brizu_teste.marcas',
    (SELECT row(bookings_enabled, marketplace_visible)::text FROM public.shops WHERE id = v_loja), true);
END $$;

-- ===== anon: as três RPCs são CHAMADAS e recusadas pelo banco =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid; v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[{"nome":"Anonimo","duracao":30,"preco":10}]');
    RAISE EXCEPTION 'anon executou brizu_assistente_servicos';
  EXCEPTION WHEN insufficient_privilege THEN
    -- tem de ser a falta de permissão na FUNÇÃO (e não a recusa de dentro dela)
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE 'permission denied for function brizu_assistente_servicos%' THEN
      RAISE EXCEPTION 'anon chegou a executar brizu_assistente_servicos (%)', v_msg;
    END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Anonimo']);
    RAISE EXCEPTION 'anon executou brizu_assistente_equipe';
  EXCEPTION WHEN insufficient_privilege THEN
    -- tem de ser a falta de permissão na FUNÇÃO (e não a recusa de dentro dela)
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE 'permission denied for function brizu_assistente_equipe%' THEN
      RAISE EXCEPTION 'anon chegou a executar brizu_assistente_equipe (%)', v_msg;
    END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_publicar(v_loja);
    RAISE EXCEPTION 'anon executou brizu_assistente_publicar';
  EXCEPTION WHEN insufficient_privilege THEN
    -- tem de ser a falta de permissão na FUNÇÃO (e não a recusa de dentro dela)
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE 'permission denied for function brizu_assistente_publicar%' THEN
      RAISE EXCEPTION 'anon chegou a executar brizu_assistente_publicar (%)', v_msg;
    END IF;
  END;
END $$;
RESET ROLE;

-- ===== authenticated SEM sessão (claims sem sub): as três recusam =====
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid; v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[{"nome":"Sem Sessao","duracao":30,"preco":10}]');
    RAISE EXCEPTION 'chamada sem sessão criou serviço';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'nao_autenticado' THEN RAISE EXCEPTION 'serviços sem sessão: recusa errada (%)', v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Sem Sessao']);
    RAISE EXCEPTION 'chamada sem sessão criou profissional';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'nao_autenticado' THEN RAISE EXCEPTION 'equipe sem sessão: recusa errada (%)', v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_publicar(v_loja);
    RAISE EXCEPTION 'chamada sem sessão publicou';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'nao_autenticado' THEN RAISE EXCEPTION 'publicar sem sessão: recusa errada (%)', v_msg; END IF;
  END;
END $$;
RESET ROLE;

-- ===== Quem NÃO é o dono desta loja: as três recusam com so_o_dono =====
-- um estranho, um ADMIN da equipe da própria loja e o dono de OUTRA loja
SELECT set_config('brizu_teste.alvo_nome', 'estranho', true);
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.outro'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[{"nome":"Invasor","duracao":30,"preco":10}]');
    RAISE EXCEPTION '% criou serviço na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'serviços (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Invasor']);
    RAISE EXCEPTION '% criou profissional na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'equipe (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_publicar(v_loja);
    RAISE EXCEPTION '% publicou a loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    -- a recusa tem de ser a do próprio publicar (SECURITY DEFINER, sem RLS),
    -- não a da prontidão chamada depois
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'publicar (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
END $$;
RESET ROLE;

SELECT set_config('brizu_teste.alvo_nome', 'admin da equipe', true);
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.membro'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[{"nome":"Invasor","duracao":30,"preco":10}]');
    RAISE EXCEPTION '% criou serviço na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'serviços (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Invasor']);
    RAISE EXCEPTION '% criou profissional na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'equipe (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_publicar(v_loja);
    RAISE EXCEPTION '% publicou a loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    -- a recusa tem de ser a do próprio publicar (SECURITY DEFINER, sem RLS),
    -- não a da prontidão chamada depois
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'publicar (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
END $$;
RESET ROLE;

SELECT set_config('brizu_teste.alvo_nome', 'dono de outra loja', true);
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.dono_outra'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_msg text;
BEGIN
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[{"nome":"Invasor","duracao":30,"preco":10}]');
    RAISE EXCEPTION '% criou serviço na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'serviços (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Invasor']);
    RAISE EXCEPTION '% criou profissional na loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'equipe (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_publicar(v_loja);
    RAISE EXCEPTION '% publicou a loja', current_setting('brizu_teste.alvo_nome');
  EXCEPTION WHEN insufficient_privilege THEN
    -- a recusa tem de ser a do próprio publicar (SECURITY DEFINER, sem RLS),
    -- não a da prontidão chamada depois
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'so_o_dono' THEN RAISE EXCEPTION 'publicar (%): recusa errada (%)', current_setting('brizu_teste.alvo_nome'), v_msg; END IF;
  END;
END $$;
RESET ROLE;

-- nada das chamadas recusadas ficou gravado, e a loja não foi publicada por ninguém
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid;
BEGIN
  IF md5(concat_ws('|',
      (SELECT row_to_json(x)::text FROM public.shops x WHERE x.id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.services x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.professionals x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.professional_id, x.service_id)
         FROM public.professional_services x WHERE x.shop_id = v_loja),
      (SELECT string_agg(row_to_json(x)::text, ',' ORDER BY x.id) FROM public.shop_members x WHERE x.shop_id = v_loja))) IS DISTINCT FROM current_setting('brizu_teste.retrato') THEN
    RAISE EXCEPTION 'uma chamada recusada mudou dados da loja (loja, serviços, equipe, vínculos ou membros)';
  END IF;
  IF (SELECT row(bookings_enabled, marketplace_visible)::text FROM public.shops
       WHERE id = current_setting('brizu_teste.loja')::uuid)
     IS DISTINCT FROM current_setting('brizu_teste.marcas') THEN
    RAISE EXCEPTION 'uma chamada recusada mudou as marcas da loja';
  END IF;
  IF EXISTS (SELECT 1 FROM public.services WHERE shop_id = current_setting('brizu_teste.loja')::uuid
              AND name IN ('Anonimo', 'Invasor', 'Sem Sessao'))
     OR EXISTS (SELECT 1 FROM public.professionals WHERE shop_id = current_setting('brizu_teste.loja')::uuid
              AND name IN ('Anonimo', 'Invasor', 'Sem Sessao')) THEN
    RAISE EXCEPTION 'chamada recusada deixou dado gravado';
  END IF;
END $$;

-- ===== Como o DONO =====
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.dono'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_orfao uuid := current_setting('brizu_teste.orfao')::uuid;
  v_prof uuid := current_setting('brizu_teste.prof')::uuid;
  v_n integer;
  v_novo uuid;
  v_msg text;
  v_r jsonb;
  v_antes integer;
  v_pares_antes text[];
  v_pares_depois text[];
BEGIN
  -- serviços: lista vazia ou com item inválido é recusada pela validação certa
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja, '[]');
    RAISE EXCEPTION 'lista vazia de serviços foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'lista_de_servicos_invalida' THEN RAISE EXCEPTION 'lista vazia: recusa errada (%)', v_msg; END IF;
  END;
  BEGIN
    PERFORM public.brizu_assistente_servicos(v_loja,
      '[{"nome":"Corte Teste Valido","duracao":30,"preco":10},{"nome":"X","duracao":30,"preco":10}]');
    RAISE EXCEPTION 'serviço com nome de 1 letra foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'servico_invalido' THEN RAISE EXCEPTION 'item inválido: recusa errada (%)', v_msg; END IF;
  END;

  -- todos os vínculos da loja ANTES: nenhum deles pode mudar
  SELECT coalesce(array_agg(ps.professional_id::text || ':' || ps.service_id::text
                         ORDER BY ps.professional_id::text || ':' || ps.service_id::text), '{}')
    INTO v_pares_antes FROM public.professional_services ps WHERE ps.shop_id = v_loja;

  -- serviços: nome já existente (sem diferenciar maiúsculas) é pulado; o novo
  -- é criado ativo e público, com preço arredondado, e só ELE ganha vínculo
  -- com quem já atende
  v_n := public.brizu_assistente_servicos(v_loja,
    '[{"nome":"teste assistente SEM NINGUÉM","duracao":40,"preco":20},{"nome":"Corte Teste Novo","duracao":45,"preco":55.555}]');
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'deveria criar só 1 serviço (o outro já existe): %', v_n; END IF;
  SELECT id INTO v_novo FROM public.services
   WHERE shop_id = v_loja AND name = 'Corte Teste Novo' AND active AND public_visible
     AND duration_minutes = 45 AND price = 55.56;
  IF v_novo IS NULL THEN RAISE EXCEPTION 'serviço novo não ficou ativo, público, com duração e preço arredondado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.professional_services WHERE service_id = v_novo AND professional_id = v_prof) THEN
    RAISE EXCEPTION 'serviço novo não foi ligado a quem já atende';
  END IF;
  IF EXISTS (SELECT 1 FROM public.professional_services WHERE service_id = v_orfao) THEN
    RAISE EXCEPTION 'serviço que o dono deixou sem ninguém foi religado';
  END IF;
  SELECT coalesce(array_agg(ps.professional_id::text || ':' || ps.service_id::text
                         ORDER BY ps.professional_id::text || ':' || ps.service_id::text), '{}')
    INTO v_pares_depois FROM public.professional_services ps
   WHERE ps.shop_id = v_loja AND ps.service_id <> v_novo;
  IF v_pares_depois IS DISTINCT FROM v_pares_antes THEN
    RAISE EXCEPTION 'os serviços mudaram vínculos que já existiam (só o serviço novo pode ganhar vínculo)';
  END IF;

  -- equipe: mais de 10 pessoas é recusado pela validação certa
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL,
      ARRAY['A1','A2','A3','A4','A5','A6','A7','A8','A9','A10','A11']);
    RAISE EXCEPTION 'equipe com 11 pessoas foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'equipe_grande_demais' THEN RAISE EXCEPTION 'equipe grande: recusa errada (%)', v_msg; END IF;
  END;

  -- equipe: pessoa nova recebe os serviços ATIVOS (inclusive o que estava sem
  -- ninguém); quem já existia não ganha vínculo novo; nome repetido é ignorado
  SELECT count(*) INTO v_antes FROM public.professional_services WHERE professional_id = v_prof;
  SELECT coalesce(array_agg(ps.professional_id::text || ':' || ps.service_id::text
                         ORDER BY ps.professional_id::text || ':' || ps.service_id::text), '{}')
    INTO v_pares_antes FROM public.professional_services ps WHERE ps.shop_id = v_loja;
  v_r := public.brizu_assistente_equipe(v_loja, false, NULL,
    ARRAY['Pessoa Teste Nova', (SELECT name FROM public.professionals WHERE id = v_prof)]);
  IF jsonb_typeof(v_r->'vinculos') IS DISTINCT FROM 'number' OR (v_r->>'vinculos')::integer < 1
     OR v_r->'nao_criados' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'resposta da equipe inesperada: %', v_r;
  END IF;
  IF (SELECT count(*) FROM public.professionals WHERE shop_id = v_loja AND name = 'Pessoa Teste Nova') <> 1 THEN
    RAISE EXCEPTION 'a pessoa nova deveria existir uma vez';
  END IF;
  IF (SELECT count(*) FROM public.professionals p
       WHERE p.shop_id = v_loja
         AND lower(btrim(p.name)) = (SELECT lower(btrim(name)) FROM public.professionals WHERE id = v_prof)) <> 1 THEN
    RAISE EXCEPTION 'nome repetido na equipe criou outra pessoa';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professional_services ps
      JOIN public.professionals p ON p.id = ps.professional_id
     WHERE p.shop_id = v_loja AND p.name = 'Pessoa Teste Nova' AND ps.service_id = v_orfao) THEN
    RAISE EXCEPTION 'a pessoa nova deveria receber os serviços ativos da loja';
  END IF;
  IF (SELECT count(*) FROM public.professional_services WHERE professional_id = v_prof) <> v_antes THEN
    RAISE EXCEPTION 'profissional que já existia ganhou vínculo novo ao rodar a equipe';
  END IF;
  SELECT coalesce(array_agg(ps.professional_id::text || ':' || ps.service_id::text
                         ORDER BY ps.professional_id::text || ':' || ps.service_id::text), '{}')
    INTO v_pares_depois FROM public.professional_services ps
    JOIN public.professionals p ON p.id = ps.professional_id
   WHERE ps.shop_id = v_loja AND p.name <> 'Pessoa Teste Nova';
  IF v_pares_depois IS DISTINCT FROM v_pares_antes THEN
    RAISE EXCEPTION 'a equipe mudou vínculos que já existiam (só a pessoa nova pode ganhar vínculo)';
  END IF;
END $$;
RESET ROLE;

-- ===== publicar com a loja PRONTA: liga a agenda e a vitrine =====
-- (como postgres) desliga as duas marcas; a loja foi escolhida PRONTA e a
-- prontidão é reconferida logo antes de publicar
DO $$
BEGIN
  UPDATE public.shops SET bookings_enabled = false, marketplace_visible = false
   WHERE id = current_setting('brizu_teste.loja')::uuid;
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid; v_r jsonb; v_faltando text[];
BEGIN
  SELECT coalesce(array_agg(x) FILTER (WHERE x <> 'bookings_disabled'), '{}') INTO v_faltando
    FROM public.barber_onboarding_readiness(v_loja) r, unnest(coalesce(r.missing, '{}'::text[])) x;
  IF cardinality(v_faltando) > 0 THEN
    RAISE EXCEPTION 'pré-condição: a loja deixou de estar pronta antes de publicar: %', v_faltando;
  END IF;
  v_r := public.brizu_assistente_publicar(v_loja);
  IF v_r IS DISTINCT FROM '{"ligado": true, "faltando": []}'::jsonb THEN
    RAISE EXCEPTION 'publicar com a loja pronta deveria ligar e não deixar pendência: %', v_r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND bookings_enabled AND marketplace_visible) THEN
    RAISE EXCEPTION 'publicar devolveu ligado=true mas não ligou a agenda e a vitrine';
  END IF;
END $$;
RESET ROLE;

-- ===== contagem de vínculos agendáveis: cada filtro isolado =====
-- (como postgres) toda a loja passa a ter só vínculos que UM filtro barra:
--   - serviços existentes: ativos mas NÃO públicos (barrados por public_visible);
--   - "S Inativo": público mas INATIVO, ligado a profissional ativo (barrado por sv.active);
--   - "S Publico": ativo e público, ligado só a um profissional INATIVO (barrado por p.active).
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_prof uuid := current_setting('brizu_teste.prof')::uuid;
  v_s_inativo uuid;
  v_s_publico uuid;
  v_p_inativo uuid;
BEGIN
  UPDATE public.services SET public_visible = false, active = true WHERE shop_id = v_loja;
  INSERT INTO public.services (shop_id, name, duration_minutes, price, active, public_visible)
  VALUES (v_loja, 'Teste S Inativo', 30, 10, false, true) RETURNING id INTO v_s_inativo;
  INSERT INTO public.services (shop_id, name, duration_minutes, price, active, public_visible)
  VALUES (v_loja, 'Teste S Publico', 30, 10, true, true) RETURNING id INTO v_s_publico;
  INSERT INTO public.professionals (shop_id, name, user_id, active)
  VALUES (v_loja, 'Teste P Inativo', NULL, false) RETURNING id INTO v_p_inativo;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_s_inativo), (v_loja, v_p_inativo, v_s_publico);
  -- "S Publico" não pode estar ligado a nenhum profissional ativo
  DELETE FROM public.professional_services ps
   USING public.professionals p
   WHERE ps.service_id = v_s_publico AND p.id = ps.professional_id AND p.active;
  PERFORM set_config('brizu_teste.s_publico', v_s_publico::text, true);
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid; v_msg text;
BEGIN
  -- sem ninguém novo: só conta; nenhum vínculo é agendável -> falha por dentro
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, '{}'::text[]);
    RAISE EXCEPTION 'contou como agendável um vínculo inativo, oculto ou de profissional inativo';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'equipe_sem_servico_agendavel' THEN RAISE; END IF;
  END;
END $$;
RESET ROLE;

-- ===== equipe que falha não deixa ninguém gravado =====
-- (como postgres) sem nenhum serviço ativo, a pessoa nova não ganha vínculo
DO $$
BEGIN
  UPDATE public.services SET active = false WHERE shop_id = current_setting('brizu_teste.loja')::uuid;
  -- marcas desligadas: o publicar com pendência tem de deixá-las assim
  UPDATE public.shops SET bookings_enabled = false, marketplace_visible = false
   WHERE id = current_setting('brizu_teste.loja')::uuid;
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_loja uuid := current_setting('brizu_teste.loja')::uuid; v_msg text; v_r jsonb;
        v_antes record;
BEGIN
  -- a chamada inteira falha (a pessoa criada no meio dela não pode sobrar)
  BEGIN
    PERFORM public.brizu_assistente_equipe(v_loja, false, NULL, ARRAY['Pessoa Sem Servico']);
    RAISE EXCEPTION 'equipe sem serviço agendável foi aceita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'equipe_sem_servico_agendavel' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.professionals WHERE shop_id = v_loja AND name = 'Pessoa Sem Servico') THEN
    RAISE EXCEPTION 'a falha da equipe deixou o profissional gravado';
  END IF;

  -- publicar com pendência: não liga nada e devolve o que falta
  SELECT bookings_enabled, marketplace_visible INTO v_antes FROM public.shops WHERE id = v_loja;
  v_r := public.brizu_assistente_publicar(v_loja);
  IF jsonb_typeof(v_r->'ligado') IS DISTINCT FROM 'boolean' OR (v_r->>'ligado')::boolean
     OR jsonb_typeof(v_r->'faltando') IS DISTINCT FROM 'array' OR jsonb_array_length(v_r->'faltando') = 0 THEN
    RAISE EXCEPTION 'publicar com pendência deveria devolver ligado=false e o que falta: %', v_r;
  END IF;
  IF (SELECT row(bookings_enabled, marketplace_visible) FROM public.shops WHERE id = v_loja)
     IS DISTINCT FROM row(v_antes.bookings_enabled, v_antes.marketplace_visible) THEN
    RAISE EXCEPTION 'publicar com pendência mudou a loja';
  END IF;
END $$;
RESET ROLE;

-- a restrição do motor: nenhuma loja com business_type diferente de 'barbearia'
DO $$
DECLARE v_restricao text;
BEGIN
  UPDATE public.shops SET business_type = 'salao' WHERE id = current_setting('brizu_teste.loja')::uuid;
  RAISE EXCEPTION 'loja fora do motor do Brizu foi aceita';
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
  IF v_restricao IS DISTINCT FROM 'shops_motor_brizu' THEN
    RAISE EXCEPTION 'business_type barrado por % e não por shops_motor_brizu', v_restricao;
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'assistente (comportamento) OK'; END $$;

ROLLBACK;
