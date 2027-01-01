-- Teste da migração 20261124000400_brizu_ramos num Supabase descartável já migrado.
-- Tudo dentro de uma transação que é desfeita no fim (não deixa dado).
BEGIN;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'dona@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'sem-confirmar@teste.invalid', NULL, now(), now());

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
-- versões antigas de auth.uid() leem esta outra chave
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);

DO $teste$
DECLARE
  loja uuid;
  r text[];
  motor text;
BEGIN
  -- cria com ramos repetidos: ficam únicos e na ordem (o primeiro é o principal)
  loja := public.brizu_criar_empresa('Studio Teste', 'studio-teste',
    ARRAY['salao', 'nails', 'salao', 'academia']);
  SELECT ramos, business_type INTO r, motor FROM public.shops WHERE id = loja;
  IF r IS DISTINCT FROM ARRAY['salao', 'nails', 'academia'] THEN
    RAISE EXCEPTION 'ramos errados: %', r;
  END IF;
  IF motor <> 'barbearia' THEN
    RAISE EXCEPTION 'motor errado: %', motor;
  END IF;

  -- repetir o cadastro (ex.: clique duplo) devolve a mesma empresa e grava os ramos novos
  IF public.brizu_criar_empresa('Studio Teste', 'studio-teste', ARRAY['massagem']) IS DISTINCT FROM loja THEN
    RAISE EXCEPTION 'repetição criou outra empresa';
  END IF;
  SELECT ramos INTO r FROM public.shops WHERE id = loja;
  IF r IS DISTINCT FROM ARRAY['massagem'] THEN
    RAISE EXCEPTION 'repetição não atualizou os ramos: %', r;
  END IF;
  IF (SELECT count(*) FROM public.shops WHERE owner_id = '00000000-0000-4000-8000-0000000000a1') <> 1 THEN
    RAISE EXCEPTION 'repetição duplicou a empresa';
  END IF;

  -- (plano/dono: o gatilho guard_shop_privileged_columns libera a sessão direta
  -- 'postgres' que roda este teste; o bloqueio da dona é conferido pela API REST,
  -- ver 50-handoffs/2026-11-23-handoff-brizu-banco-limpo.md.)

  -- ramo fora da lista é recusado (e nada é criado: a transação da função é desfeita)
  BEGIN
    PERFORM public.brizu_criar_empresa('Outra', 'outra-loja', ARRAY['padaria']);
    RAISE EXCEPTION 'aceitou ramo inválido';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.shops WHERE slug = 'outra-loja') THEN
    RAISE EXCEPTION 'criou loja com ramo inválido';
  END IF;

  -- sem ramo é recusado
  BEGIN
    PERFORM public.brizu_criar_empresa('Outra', 'outra-loja', ARRAY[]::text[]);
    RAISE EXCEPTION 'aceitou sem ramo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- a dona troca os ramos pela tela de ajustes (política "owner update")
  UPDATE public.shops SET ramos = ARRAY['estetica', 'massagem'] WHERE id = loja;
  SELECT ramos INTO r FROM public.shops WHERE id = loja;
  IF r IS DISTINCT FROM ARRAY['estetica', 'massagem'] THEN
    RAISE EXCEPTION 'troca de ramos não gravou: %', r;
  END IF;

  -- criar pelo motor Beleza não é mais permitido ao navegador
  BEGIN
    PERFORM public.create_beauty_shop_with_owner('Beleza', 'beleza-teste');
    RAISE EXCEPTION 'navegador ainda cria loja no motor Beleza';
  -- 20261124003731: a rotina deixou de existir
  EXCEPTION WHEN insufficient_privilege OR undefined_function THEN NULL;
  END;
END;
$teste$;

-- usuário sem e-mail/telefone confirmado não cria empresa
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}', true);
-- versões antigas de auth.uid() leem esta outra chave
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a2', true);
DO $teste$
BEGIN
  PERFORM public.brizu_criar_empresa('Sem Conf', 'sem-conf', ARRAY['salao']);
  RAISE EXCEPTION 'usuário sem confirmação criou empresa';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$teste$;

RESET ROLE;

-- o motor Beleza é recusado até para o servidor (a API não insere: estabelecimento-so-pelo-servidor.sql)
DO $teste$
BEGIN
  INSERT INTO public.shops (ramos, owner_id, name, slug, business_type)
  VALUES (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000a1', 'Direto', 'direto-salao', 'salao');
  RAISE EXCEPTION 'aceitou loja nova no motor Beleza';
EXCEPTION WHEN check_violation THEN NULL;
END;
$teste$;

-- 20261124003451: sem DEFAULT, quem esquecer o ramo falha em vez de virar barbearia; gravar o ramo, mesmo igual, confirma
DO $teste$
DECLARE
  v_loja uuid;
BEGIN
  BEGIN
    INSERT INTO public.shops (owner_id, name, slug) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Sem Ramo', 'direto-sem-ramo'); -- sem ramo de propósito
    RAISE EXCEPTION 'estabelecimento nasceu sem dizer o ramo';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  INSERT INTO public.shops (owner_id, name, slug, ramos, ramos_a_confirmar)
  VALUES ('00000000-0000-4000-8000-0000000000a1', 'A Confirmar', 'direto-a-confirmar', ARRAY['tattoo'], true) RETURNING id INTO v_loja;
  UPDATE public.shops SET name = 'Outro Nome' WHERE id = v_loja;
  IF NOT (SELECT ramos_a_confirmar FROM public.shops WHERE id = v_loja) THEN
    RAISE EXCEPTION 'mudar outra coisa confirmou o ramo';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
  UPDATE public.shops SET ramos = ramos WHERE id = v_loja;
  IF NOT (SELECT ramos_a_confirmar FROM public.shops WHERE id = v_loja) THEN
    RAISE EXCEPTION 'o servidor confirmou o ramo no lugar da dona';
  END IF;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true),
          set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
  UPDATE public.shops SET ramos = ramos WHERE id = v_loja;
  IF (SELECT ramos_a_confirmar FROM public.shops WHERE id = v_loja) THEN
    RAISE EXCEPTION 'gravar o mesmo ramo não confirmou';
  END IF;
END;
$teste$;

-- visitante lê os ramos na vitrine pública
DO $teste$
BEGIN
  IF NOT has_column_privilege('anon', 'public.marketplace_shops', 'ramos', 'SELECT') THEN
    RAISE EXCEPTION 'visitante não lê ramos na vitrine';
  END IF;
  IF (SELECT convalidated FROM pg_constraint WHERE conname = 'shops_motor_brizu') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'trava do motor não está completa';
  END IF;
END;
$teste$;

-- visitante não chama a função
DO $teste$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_criar_empresa(text,text,text[],text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'visitante pode criar empresa';
  END IF;
END;
$teste$;

SELECT 'brizu ramos: OK' AS resultado;
ROLLBACK;
