-- Comprovante do sinal pago (20261124003270). Com o papel e o JWT de cada pessoa (inclui CNPJ e razão
-- social do estabelecimento só quando cadastrados, sem CPF de MEI):
--   * dono da ficha e quem agendou logado leem o comprovante do próprio agendamento: número de 8
--     caracteres, valor, estado (pago, estornado em parte, estornado), estorno à vista, nome do
--     estabelecimento e do serviço, horário; e NENHUM id do provedor (só as chaves combinadas);
--   * pagamento que não recebeu dinheiro (pendente, falhou) não dá comprovante: NULL;
--   * outro cliente da mesma loja, a equipe (a dona), id inexistente e id nulo recebem NULL (a mesma
--     resposta de "não tem comprovante": não diz o que existe);
--   * anônimo não executa (papel anon de verdade);
--   * brizu_agendamentos_com_comprovante devolve só os agendamentos da conta que têm comprovante, e
--     só olha os 100 primeiros ids.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.um(_j jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT _j->'comprovantes'->0 $f$;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();     -- dono da ficha
  v_u2 constant uuid := gen_random_uuid();     -- outro cliente da mesma loja
  v_u3 constant uuid := gen_random_uuid();     -- agendou logado numa ficha que não é dele
  v_loja uuid; v_prof uuid; v_serv uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_a1 uuid; v_a3 uuid; v_a4 uuid; v_a5 uuid; v_a6 uuid; v_a7 uuid;
  v_ini constant timestamptz := now() + interval '3 days';
  v_j jsonb;
  v_ids uuid[];
  v_chaves text[];
  v_esperadas constant text[] := ARRAY['estabelecimento', 'estado', 'estornado_centavos', 'horario',
    'fuso', 'metodo', 'moeda', 'numero', 'pago_em', 'servico', 'tipo', 'valor_centavos'];
  v_cem uuid[];
  v_caso record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-comprovante-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-comprovante-u1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'prova-comprovante-u2-' || v_u2 || '@teste.invalid'),
    (v_u3, 'prova-comprovante-u3-' || v_u3 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio da Prova', 'prova-comprovante-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 1', '11900000021', v_u1)
  RETURNING id INTO v_c1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 2', '11900000022', v_u2)
  RETURNING id INTO v_c2;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente 3', '11900000023')
  RETURNING id INTO v_c3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_a1;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_c3, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80, v_u3)
  RETURNING id INTO v_a3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '4 hours', v_ini + interval '5 hours', 'confirmed', 80)
  RETURNING id INTO v_a4;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '6 hours', v_ini + interval '7 hours', 'canceled', 80)
  RETURNING id INTO v_a5;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '8 hours', v_ini + interval '9 hours', 'confirmed', 80)
  RETURNING id INTO v_a6;
  -- a1: sinal pago; a3: pago e estornado em parte; a4: só pendente e falhou (sem dinheiro);
  -- a5: estornado por inteiro; a6: pago antigo + estornado novo (vale o recebido)
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, provider_payment_id, provider_charge_id,
      provider_checkout_session_id, provider_checkout_url, platform_fee_cents, refunded_cents, paid_at)
  VALUES (v_loja, v_a1, v_c1, 'Cliente 1', 'Corte', 3000, 3000, 'PIX', 'PAID', 'STRIPE', 'pi_secreto_1', 'ch_secreto_1',
      'cs_secreto_1', 'https://pagamento.invalid/secreto', 90, 0, now() - interval '1 hour');
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, refunded_cents, paid_at)
  VALUES (v_loja, v_a3, v_c3, 'Cliente 3', 'Corte', 4000, 4000, 'CARD', 'PARTIALLY_REFUNDED', 'STRIPE', 1000, now() - interval '2 hours');
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, refunded_cents)
  VALUES (v_loja, v_a4, v_c1, 'Cliente 1', 'Corte', 3000, 3000, 'PIX', 'PENDING', 'STRIPE', 0),
         (v_loja, v_a4, v_c1, 'Cliente 1', 'Corte', 3000, 3000, 'PIX', 'FAILED', 'STRIPE', 0);
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, refunded_cents, paid_at)
  VALUES (v_loja, v_a5, v_c1, 'Cliente 1', 'Corte', 3000, 3000, 'PIX', 'REFUNDED', 'STRIPE', 3000, now() - interval '3 hours');
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, refunded_cents, paid_at, created_at)
  VALUES (v_loja, v_a6, v_c1, 'Cliente 1', 'Corte', 3000, 3000, 'PIX', 'REFUNDED', 'STRIPE', 3000, now() - interval '30 minutes', now() - interval '30 minutes'),
         (v_loja, v_a6, v_c1, 'Cliente 1', 'Corte', 3500, 3500, 'CARD', 'PAID', 'STRIPE', 0, now() - interval '5 days', now() - interval '5 days');
  -- a7: duas tentativas pagas; a criada por ÚLTIMO tem o paid_at mais ANTIGO: vale a criada por
  -- último (a mesma escolha do painel, que desempata por created_at)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini + interval '10 hours', v_ini + interval '11 hours', 'confirmed', 80)
  RETURNING id INTO v_a7;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, refunded_cents, paid_at, created_at)
  VALUES (v_loja, v_a7, v_c1, 'Cliente 1', 'Corte', 2000, 2000, 'PIX', 'PAID', 'STRIPE', 0, now() - interval '1 hour', now() - interval '3 hours'),
         (v_loja, v_a7, v_c1, 'Cliente 1', 'Corte', 2500, 2500, 'CARD', 'PAID', 'STRIPE', 0, now() - interval '2 hours', now() - interval '2 hours');
  -- na conta só lê quem agendou logado (20261124003272): os atendimentos do dono foram feitos por ele
  UPDATE public.appointments SET agendado_por = v_u1 WHERE id IN (v_a1, v_a4, v_a5, v_a6, v_a7);
  SET LOCAL session_replication_role = origin;

  -- permissões: anon não executa; authenticated sim
  IF has_function_privilege('anon', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_agendamentos_com_comprovante(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_agendamentos_com_comprovante(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões das funções do comprovante erradas';
  END IF;

  -- dono da ficha: sinal pago, com o conteúdo combinado e SEM id do provedor
  PERFORM pg_temp.como(v_u1);
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
  IF v_j IS NULL THEN RAISE EXCEPTION 'o dono da ficha deveria ter comprovante do sinal pago'; END IF;
  IF v_j->>'estado' <> 'pago' OR (v_j->>'valor_centavos')::int <> 3000 OR v_j->>'tipo' <> 'sinal'
     OR v_j->>'metodo' <> 'PIX' OR (v_j->>'estornado_centavos')::int <> 0
     OR v_j->>'estabelecimento' <> 'Estúdio da Prova' OR v_j->>'servico' <> 'Corte'
     OR length(v_j->>'numero') <> 8 OR (v_j->>'numero') <> upper(v_j->>'numero')
     OR (v_j->>'horario')::timestamptz <> v_ini THEN
    RAISE EXCEPTION 'conteúdo do comprovante do sinal pago errado: %', v_j;
  END IF;
  SELECT array_agg(k ORDER BY k) INTO v_chaves FROM jsonb_object_keys(v_j) AS k;
  IF v_chaves IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(v_esperadas) e) THEN
    RAISE EXCEPTION 'o comprovante só pode ter as chaves combinadas, veio %', v_chaves;
  END IF;
  IF v_j::text ILIKE '%secreto%' OR v_j::text ILIKE '%pagamento.invalid%' THEN
    RAISE EXCEPTION 'o comprovante vazou dado do provedor: %', v_j;
  END IF;

  -- sem dinheiro recebido (pendente, falhou): sem comprovante
  IF public.brizu_comprovante_do_sinal(v_a4) IS NOT NULL THEN
    RAISE EXCEPTION 'pagamento pendente ou falho não dá comprovante';
  END IF;
  -- estornado por inteiro: comprovante com o estorno à vista
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a5));
  IF v_j->>'estado' <> 'estornado' OR (v_j->>'estornado_centavos')::int <> 3000 THEN
    RAISE EXCEPTION 'estorno total errado: %', v_j;
  END IF;
  -- pago antigo + estornado novo: os dois aparecem (o mais novo primeiro)
  v_j := public.brizu_comprovante_do_sinal(v_a6)->'comprovantes';
  IF jsonb_array_length(v_j) <> 2 OR v_j->0->>'estado' <> 'estornado' OR v_j->1->>'estado' <> 'pago'
     OR (v_j->1->>'valor_centavos')::int <> 3500 THEN
    RAISE EXCEPTION 'dois pagamentos deveriam aparecer: %', v_j;
  END IF;
  -- duas tentativas pagas: a criada por último primeiro
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a7));
  IF (v_j->>'valor_centavos')::int <> 2500 THEN
    RAISE EXCEPTION 'com duas tentativas pagas, o comprovante deveria ser o da criada por último: %', v_j;
  END IF;
  -- agendamento de outra conta, inexistente e nulo: a mesma resposta
  IF public.brizu_comprovante_do_sinal(v_a3) IS NOT NULL
     OR public.brizu_comprovante_do_sinal(gen_random_uuid()) IS NOT NULL
     OR public.brizu_comprovante_do_sinal(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'quem não é dono, id inexistente e id nulo deveriam receber NULL';
  END IF;
  -- lista: só os com comprovante e da conta (a1, a5, a6), nunca o de outra conta (a3) nem sem dinheiro (a4)
  v_ids := public.brizu_agendamentos_com_comprovante(ARRAY[v_a1, v_a3, v_a4, v_a5, v_a6, gen_random_uuid()]);
  IF (SELECT array_agg(x ORDER BY x) FROM unnest(v_ids) x) IS DISTINCT FROM
     (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_a1, v_a5, v_a6]) x) THEN
    RAISE EXCEPTION 'lista de comprovantes do dono da ficha errada: %', v_ids;
  END IF;
  -- só os 100 primeiros ids são olhados
  v_cem := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 100)) || ARRAY[v_a1];
  IF cardinality(public.brizu_agendamentos_com_comprovante(v_cem)) <> 0 THEN
    RAISE EXCEPTION 'o id na posição 101 não deveria ser olhado';
  END IF;
  RESET ROLE;

  -- razão social e CNPJ do estabelecimento: só quando cadastrados, e NUNCA com CPF (MEI)
  PERFORM pg_temp.como(v_u1);
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
  IF v_j ? 'cnpj' OR v_j ? 'razao_social' THEN
    RAISE EXCEPTION 'sem cadastro, nenhuma linha de CNPJ ou razão social: %', v_j;
  END IF;
  RESET ROLE;
  FOR v_caso IN SELECT * FROM (VALUES
    -- cnpj informado,         razão social informada,              cnpj esperado,     razão esperada
    ('11.222.333/0001-81',  'Estúdio Lua LTDA',                  '11222333000181', 'Estúdio Lua LTDA'),
    ('11222333000181',      'Maria da Silva 12345678901',        '11222333000181', 'Maria da Silva'),
    ('11222333000181',      'MARIA DA SILVA 123.456.789-01',     '11222333000181', 'MARIA DA SILVA'),
    ('11222333000181',      'Maria da Silva - 123 456 789 01',   '11222333000181', 'Maria da Silva'),
    ('11222333000181',      'Maria da Silva 123-456-789-01',     '11222333000181', 'Maria da Silva'),
    ('11222333000181',      'Maria da Silva 123/456/789-01',     '11222333000181', 'Maria da Silva'),
    ('11222333000181',      'MARIA DA SILVA, 123.456.789/01.',   '11222333000181', 'MARIA DA SILVA'),
    ('11222333000181',      'JOSÉ DA SILVA 123.456.789-01',      '11222333000181', 'JOSÉ DA SILVA'),
    ('11222333000181',      'Maria 123-456-789-01 ME',           '11222333000181', NULL),
    ('11222333000181',      'Maria 123.456.789-01 ME',           '11222333000181', NULL),
    ('11222333000181',      'Maria 12345678901 ME',              '11222333000181', NULL),
    ('11222333000181',      '12345678901',                       '11222333000181', NULL),
    ('11222333000181',      '   ',                               '11222333000181', NULL),
    ('12.ABC.345/01DE-35',  'Loja 7 Estética',                   '12ABC34501DE35', 'Loja 7 Estética'),
    ('123',                 'Estúdio Lua LTDA',                  NULL,             'Estúdio Lua LTDA'),
    (NULL,                  NULL,                                NULL,             NULL)
  ) AS t(cnpj_in, razao_in, cnpj_ok, razao_ok) LOOP
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET cnpj = v_caso.cnpj_in, legal_name = v_caso.razao_in WHERE id = v_loja;
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.como(v_u1);
    v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
    RESET ROLE;
    IF (v_j->>'cnpj') IS DISTINCT FROM v_caso.cnpj_ok
       OR (v_j->>'razao_social') IS DISTINCT FROM v_caso.razao_ok THEN
      RAISE EXCEPTION 'cnpj/razão social errados para (%, %): %', v_caso.cnpj_in, v_caso.razao_in, v_j;
    END IF;
    -- nenhum CPF sai nos textos da resposta (11 dígitos seguidos ou com pontuação); o CNPJ tem 14
    IF (COALESCE(v_j->>'razao_social', '') || ' ' || COALESCE(v_j->>'estabelecimento', ''))
         ~ '[0-9]{3}[.\s]?[0-9]{3}[.\s]?[0-9]{3}[-.\s]?[0-9]{2}' THEN
      RAISE EXCEPTION 'um CPF saiu na resposta: %', v_j;
    END IF;
  END LOOP;
  -- nome da loja com CPF (MEI): sem o CPF; com CPF no meio, o nome genérico
  FOR v_caso IN SELECT * FROM (VALUES
    ('Maria da Silva 12345678901', 'Maria da Silva'),
    ('Maria 123.456.789-01 ME', 'Estabelecimento'),
    ('Estúdio Lua', 'Estúdio Lua')
  ) AS t(nome_in, nome_ok) LOOP
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET name = v_caso.nome_in WHERE id = v_loja;
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.como(v_u1);
    v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
    RESET ROLE;
    IF v_j->>'estabelecimento' IS DISTINCT FROM v_caso.nome_ok THEN
      RAISE EXCEPTION 'nome da loja com CPF errado para %: %', v_caso.nome_in, v_j;
    END IF;
  END LOOP;
  -- fuso desconhecido vira São Paulo; fuso conhecido passa (hoje o banco só aceita São Paulo para a loja:
  -- a trava sai SÓ nesta transação, desfeita no ROLLBACK, para provar a regra do comprovante)
  ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET name = 'Estúdio da Prova', timezone = 'BRT' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
  RESET ROLE;
  IF v_j->>'fuso' <> 'America/Sao_Paulo' THEN RAISE EXCEPTION 'fuso inválido deveria cair em São Paulo: %', v_j; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = 'America/Manaus' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a1));
  RESET ROLE;
  IF v_j->>'fuso' <> 'America/Manaus' THEN RAISE EXCEPTION 'fuso conhecido deveria passar: %', v_j; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET cnpj = NULL, legal_name = NULL, timezone = 'America/Sao_Paulo' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;

  -- quem agendou logado (agendado_por): comprovante do pago e estornado em parte
  PERFORM pg_temp.como(v_u3);
  v_j := pg_temp.um(public.brizu_comprovante_do_sinal(v_a3));
  IF v_j->>'estado' <> 'estornado_em_parte' OR (v_j->>'estornado_centavos')::int <> 1000
     OR (v_j->>'valor_centavos')::int <> 4000 OR v_j->>'metodo' <> 'CARD' THEN
    RAISE EXCEPTION 'comprovante de quem agendou logado errado: %', v_j;
  END IF;
  IF public.brizu_comprovante_do_sinal(v_a1) IS NOT NULL THEN
    RAISE EXCEPTION 'quem agendou outro não deveria ler o comprovante do a1';
  END IF;
  IF (SELECT array_agg(x) FROM unnest(public.brizu_agendamentos_com_comprovante(ARRAY[v_a1, v_a3])) x) IS DISTINCT FROM ARRAY[v_a3] THEN
    RAISE EXCEPTION 'lista de quem agendou logado errada';
  END IF;
  RESET ROLE;

  -- outro cliente da mesma loja: nada
  PERFORM pg_temp.como(v_u2);
  IF public.brizu_comprovante_do_sinal(v_a1) IS NOT NULL OR public.brizu_comprovante_do_sinal(v_a3) IS NOT NULL
     OR cardinality(public.brizu_agendamentos_com_comprovante(ARRAY[v_a1, v_a3, v_a5])) <> 0 THEN
    RAISE EXCEPTION 'outro cliente não deveria ver comprovante alheio';
  END IF;
  RESET ROLE;

  -- equipe (a dona): a RLS lê o agendamento, mas o comprovante é do cliente
  PERFORM pg_temp.como(v_dona);
  IF public.brizu_comprovante_do_sinal(v_a1) IS NOT NULL
     OR cardinality(public.brizu_agendamentos_com_comprovante(ARRAY[v_a1, v_a3])) <> 0 THEN
    RAISE EXCEPTION 'a equipe não deveria ler o comprovante do cliente por esta função';
  END IF;
  RESET ROLE;

  -- anônimo de verdade não executa
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM public.brizu_comprovante_do_sinal(v_a1);
    RESET ROLE;
    RAISE EXCEPTION 'anon não deveria executar brizu_comprovante_do_sinal';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

ROLLBACK;
