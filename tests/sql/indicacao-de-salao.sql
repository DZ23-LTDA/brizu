-- Prova da G4 parte 2 (migração 20261124002190): indicação de salão.
--   1. a tabela e as três funções são só do servidor: anon e authenticated não
--      leem nem gravam a tabela e não executam as funções; RLS ligado;
--   2. brizu_indicar_salao grava o mínimo; contato SEM consentimento é recusado
--      e nada é gravado; contato COM consentimento grava a data do aceite;
--      vazio vira nulo (indicação anônima);
--   3. as regras da tabela recusam contato sem data de aceite, slug fora do
--      formato e UF que não é duas letras maiúsculas;
--   4. retenção: o contato com aceite há mais de 6 meses é apagado (a indicação
--      fica); a indicação com mais de 12 meses é apagada; o resto fica;
--   5. fronteira no banco: UF fora das 27 recusada; cidade com 2 lojas prontas
--      aceita e, com a 3ª, recusa ('cidade_atendida', a regra do convite);
--      a mesma indicação anônima não vira linha nova; teto de 500 por dia;
--   6. retenção quebrada: a indicação COM contato é recusada sem gravar; a
--      anônima segue; a retenção também apaga os baldes velhos desta rota do
--      limite de envios (e só eles);
--   7. a rotina diária da retenção fica agendada quando há pg_cron.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- 1) só o servidor
DO $$
DECLARE f text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.indicacoes_de_salao'::regclass) THEN
    RAISE EXCEPTION 'RLS desligado em indicacoes_de_salao';
  END IF;
  IF has_table_privilege('anon', 'public.indicacoes_de_salao', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.indicacoes_de_salao', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'anon ou authenticated alcança indicacoes_de_salao';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.indicacoes_de_salao', 'SELECT,INSERT,DELETE') THEN
    RAISE EXCEPTION 'service_role sem acesso a indicacoes_de_salao';
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_indicar_salao(text,text,text,text,text,boolean)',
    'public.brizu_aplicar_retencao_indicacoes()',
    'public.brizu_agendar_retencao_indicacoes()'
  ] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE')
       OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('public', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'função % executável fora do servidor', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role não executa %', f;
    END IF;
  END LOOP;
END $$;

-- 2) gravação pela função
DO $$
DECLARE
  v_anon uuid;
  v_com uuid;
  v_linha record;
  v_antes bigint;
BEGIN
  DELETE FROM public.indicacoes_de_salao;  -- desfeito no ROLLBACK

  v_anon := public.brizu_indicar_salao('  Salão da Rosa  ', 'registro', 'Registro', 'sp', '  ', false);
  SELECT * INTO v_linha FROM public.indicacoes_de_salao WHERE id = v_anon;
  IF v_linha.nome_do_salao <> 'Salão da Rosa' OR v_linha.uf <> 'SP'
     OR v_linha.contato IS NOT NULL OR v_linha.contato_consentido_em IS NOT NULL THEN
    RAISE EXCEPTION 'indicação anônima gravou errado: %', row_to_json(v_linha);
  END IF;

  SELECT count(*) INTO v_antes FROM public.indicacoes_de_salao;
  BEGIN
    PERFORM public.brizu_indicar_salao('Ateliê X', 'registro', 'Registro', 'SP', 'ana@exemplo.com', false);
    RAISE EXCEPTION 'contato sem consentimento devia ser recusado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF (SELECT count(*) FROM public.indicacoes_de_salao) <> v_antes THEN
    RAISE EXCEPTION 'contato sem consentimento gravou alguma linha';
  END IF;

  v_com := public.brizu_indicar_salao('Ateliê X', 'registro', 'Registro', NULL, 'ana@exemplo.com', true);
  SELECT * INTO v_linha FROM public.indicacoes_de_salao WHERE id = v_com;
  IF v_linha.contato <> 'ana@exemplo.com' OR v_linha.contato_consentido_em IS NULL OR v_linha.uf IS NOT NULL THEN
    RAISE EXCEPTION 'indicação com contato gravou errado: %', row_to_json(v_linha);
  END IF;
END $$;

-- 3) as regras da tabela valem também fora da função
DO $$
BEGIN
  BEGIN
    INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome, contato)
    VALUES ('Sem aceite', 'registro', 'Registro', 'ana@exemplo.com');
    RAISE EXCEPTION 'contato sem data de aceite passou';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome)
    VALUES ('Slug ruim', 'Registro SP', 'Registro');
    RAISE EXCEPTION 'slug fora do formato passou';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome, uf)
    VALUES ('UF ruim', 'registro', 'Registro', 'sp');
    RAISE EXCEPTION 'UF minúscula passou';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- 4) retenção
DO $$
DECLARE
  v_resultado jsonb;
  v_contato_velho uuid;
  v_contato_novo uuid;
  v_velha uuid;
BEGIN
  DELETE FROM public.indicacoes_de_salao;
  INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome, contato, contato_consentido_em, created_at)
  VALUES ('Contato velho', 'registro', 'Registro', '+5511987654321', now() - interval '7 months', now() - interval '7 months')
  RETURNING id INTO v_contato_velho;
  INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome, contato, contato_consentido_em, created_at)
  VALUES ('Contato novo', 'registro', 'Registro', 'bia@exemplo.com', now() - interval '5 months', now() - interval '5 months')
  RETURNING id INTO v_contato_novo;
  INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome, created_at)
  VALUES ('Indicação velha', 'registro', 'Registro', now() - interval '13 months')
  RETURNING id INTO v_velha;

  -- baldes do limite: desta rota velho (sai), desta rota recente (fica), de
  -- outra rota velho (fica: não é desta retenção)
  DELETE FROM public.rate_limit_buckets WHERE key LIKE 'prova-g4p2-%' OR key LIKE 'indicacao-salao:prova%';
  INSERT INTO public.rate_limit_buckets (key, window_start, count, updated_at) VALUES
    ('indicacao-salao:prova-velho', now() - interval '3 days', 1, now() - interval '3 days'),
    ('indicacao-salao:prova-novo', now(), 1, now()),
    ('prova-g4p2-outra-rota', now() - interval '3 days', 1, now() - interval '3 days');

  v_resultado := public.brizu_aplicar_retencao_indicacoes();
  IF v_resultado - 'baldes_apagados' <> '{"contatos_apagados": 1, "indicacoes_apagadas": 1}'::jsonb
     OR (v_resultado ->> 'baldes_apagados')::int < 1 THEN
    RAISE EXCEPTION 'retenção apagou o que não devia: %', v_resultado;
  END IF;
  IF EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'indicacao-salao:prova-velho')
     OR NOT EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'indicacao-salao:prova-novo')
     OR NOT EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = 'prova-g4p2-outra-rota') THEN
    RAISE EXCEPTION 'retenção dos baldes errada (só o balde velho desta rota sai)';
  END IF;
  IF (SELECT contato FROM public.indicacoes_de_salao WHERE id = v_contato_velho) IS NOT NULL THEN
    RAISE EXCEPTION 'contato de 7 meses continuou';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.indicacoes_de_salao WHERE id = v_contato_velho) THEN
    RAISE EXCEPTION 'a indicação de 7 meses devia ficar (só o contato sai)';
  END IF;
  IF (SELECT contato FROM public.indicacoes_de_salao WHERE id = v_contato_novo) IS DISTINCT FROM 'bia@exemplo.com' THEN
    RAISE EXCEPTION 'contato de 5 meses foi apagado antes da hora';
  END IF;
  IF EXISTS (SELECT 1 FROM public.indicacoes_de_salao WHERE id = v_velha) THEN
    RAISE EXCEPTION 'indicação de 13 meses continuou';
  END IF;
END $$;

-- 5) regras de fronteira no banco: UF, cidade já atendida, repetição e teto
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000f001', 'dona-g4p2@teste.invalid');
CREATE FUNCTION pg_temp.loja_pronta(_slug text, _cidade text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE _id uuid := gen_random_uuid(); _svc uuid := gen_random_uuid(); _pro uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, business_type, marketplace_visible,
                            plan_status, bookings_enabled, trial_ends_at, city, state, address,
                            seo_indexable)
  VALUES (ARRAY['barbearia'], _id, '00000000-0000-4000-8000-00000000f001', 'Prova ' || _slug, _slug, 'America/Sao_Paulo',
          'barbearia', true, 'active', true, now() + interval '30 days', _cidade, 'SP',
          'Rua da Prova, 2', false);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (_svc, _id, 'Corte', 50, 30, true, true);
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (_pro, _id, 'Pro', true);
  INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (_pro, _svc, _id);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (_id, 1, '09:00', '18:00', false);
END $$;
-- Cidade Prova G4 com 2 lojas prontas (ainda aceita indicação)
SELECT pg_temp.loja_pronta('g4p2-prova-' || i, 'Cidade Prova G4') FROM generate_series(1, 2) i;
SET LOCAL session_replication_role = origin;

DO $$
DECLARE v_um uuid; v_dois uuid;
BEGIN
  DELETE FROM public.indicacoes_de_salao;
  BEGIN
    PERFORM public.brizu_indicar_salao('Salão X', 'registro', 'Registro', 'ZZ', NULL, false);
    RAISE EXCEPTION 'UF fora das 27 passou';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'uf_invalida' THEN RAISE; END IF;
  END;

  -- 2 lojas: aceita
  v_um := public.brizu_indicar_salao('Salão Y', 'cidade-prova-g4', 'Cidade Prova G4', 'SP', NULL, false);
  -- a mesma indicação anônima de novo: não vira linha nova
  v_dois := public.brizu_indicar_salao(' SALÃO y ', 'cidade-prova-g4', 'Cidade Prova G4', 'sp', NULL, false);
  IF v_dois <> v_um OR (SELECT count(*) FROM public.indicacoes_de_salao) <> 1 THEN
    RAISE EXCEPTION 'indicação repetida gravou linha nova';
  END IF;
  -- com contato, é outra pessoa pedindo aviso: grava
  PERFORM public.brizu_indicar_salao('Salão Y', 'cidade-prova-g4', 'Cidade Prova G4', 'SP', 'c@exemplo.com', true);
  IF (SELECT count(*) FROM public.indicacoes_de_salao) <> 2 THEN
    RAISE EXCEPTION 'indicação com contato devia gravar';
  END IF;
END $$;

-- a terceira loja pronta: a cidade passa a ser atendida e a indicação é recusada
SET LOCAL session_replication_role = replica;
SELECT pg_temp.loja_pronta('g4p2-prova-3', 'Cidade Prova G4');
SET LOCAL session_replication_role = origin;
DO $$
DECLARE v_antes bigint := (SELECT count(*) FROM public.indicacoes_de_salao);
BEGIN
  BEGIN
    PERFORM public.brizu_indicar_salao('Salão Z', 'cidade-prova-g4', 'Cidade Prova G4', 'SP', NULL, false);
    RAISE EXCEPTION 'cidade com 3 lojas aceitou indicação';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'cidade_atendida' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.indicacoes_de_salao) <> v_antes THEN
    RAISE EXCEPTION 'cidade atendida gravou alguma linha';
  END IF;

  -- teto global: 500 nas últimas 24 h
  INSERT INTO public.indicacoes_de_salao (nome_do_salao, cidade_slug, cidade_nome)
  SELECT 'Carga ' || i, 'registro', 'Registro' FROM generate_series(1, 500) i;
  BEGIN
    PERFORM public.brizu_indicar_salao('Salão W', 'registro', 'Registro', 'SP', NULL, false);
    RAISE EXCEPTION 'teto global não segurou';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'limite_global' THEN RAISE; END IF;
  END;
END $$;

-- 6) retenção quebrada: com contato, a indicação é recusada (nada gravado);
--    sem contato, segue. A falha é simulada por um gatilho só desta transação.
CREATE FUNCTION public.prova_g4p2_falha() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'falha simulada da retenção';
END $$;
CREATE TRIGGER prova_g4p2_falha BEFORE DELETE ON public.indicacoes_de_salao
  FOR EACH STATEMENT EXECUTE FUNCTION public.prova_g4p2_falha();
DO $$
DECLARE v_antes bigint;
BEGIN
  DELETE FROM public.rate_limit_buckets WHERE key LIKE 'indicacao-salao:prova%';
  -- a carga do teto global (seção 5) sai para não segurar as indicações abaixo
  ALTER TABLE public.indicacoes_de_salao DISABLE TRIGGER prova_g4p2_falha;
  DELETE FROM public.indicacoes_de_salao;
  ALTER TABLE public.indicacoes_de_salao ENABLE TRIGGER prova_g4p2_falha;
  v_antes := (SELECT count(*) FROM public.indicacoes_de_salao);
  BEGIN
    PERFORM public.brizu_indicar_salao('Salão Q', 'registro', 'Registro', 'SP', 'q@exemplo.com', true);
    RAISE EXCEPTION 'retenção quebrada aceitou indicação com contato';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'retencao_falhou' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.indicacoes_de_salao) <> v_antes THEN
    RAISE EXCEPTION 'indicação com contato gravou com a retenção quebrada';
  END IF;
  PERFORM public.brizu_indicar_salao('Salão Q', 'registro', 'Registro', 'SP', NULL, false);
  IF (SELECT count(*) FROM public.indicacoes_de_salao) <> v_antes + 1 THEN
    RAISE EXCEPTION 'indicação anônima devia seguir com a retenção quebrada';
  END IF;
END $$;
DROP TRIGGER prova_g4p2_falha ON public.indicacoes_de_salao;
DROP FUNCTION public.prova_g4p2_falha();

-- 7) rotina diária
DO $$
DECLARE v_ativa boolean;
BEGIN
  -- sem pg_cron (banco de teste) não há rotina a conferir; com ele, a consulta a
  -- cron.job é dinâmica (o nome só é resolvido quando a extensão existe)
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$
      SELECT EXISTS (SELECT 1 FROM cron.job
                      WHERE jobname = 'brizu-retencao-indicacoes'
                        AND command = 'SELECT public.brizu_aplicar_retencao_indicacoes();'
                        AND schedule = '17 4 * * *'
                        AND active)
    $q$ INTO v_ativa;
    IF NOT v_ativa THEN
      RAISE EXCEPTION 'rotina brizu-retencao-indicacoes não está agendada';
    END IF;
  END IF;
END $$;

SELECT 'OK indicacao-de-salao' AS resultado;
ROLLBACK;
