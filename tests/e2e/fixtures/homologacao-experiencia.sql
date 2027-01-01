-- Fixture da D8 (experiência): os estados vazio e com dado das telas da
-- homologação, em 390 e 1280 nos dois temas. O repositório é público e as
-- capturas saem como artefato do CI: TUDO aqui é sintético e claramente fictício
-- (nomes "Exemplo", e-mail @example.test, telefones 61 9 0000-02NN e
-- 55 61 9 0000-03NN, a faixa fictícia das fixtures), sem foto, token, chave nem URL.
--
-- Roda DEPOIS do spec da 15a (as 72 capturas dela não mudam) e cria, com IDs
-- FIXOS (e5d00000-…), sem tocar na semente do CI:
--   - a LOJA VAZIA, com a dona dela (e2e-homolog-vazia@example.test) e um
--     profissional sem nenhum atendimento: nenhum cliente, agendamento, conversa
--     nem lançamento (os estados vazios);
--   - na loja da 15a (tests/e2e/fixtures/homologacao-capturas.sql, que tem de
--     estar aplicada NESTA execução): mais 60 clientes (a lista passa dos 50 por
--     página da F24), 3 conversas de WhatsApp com mensagens (F11), 4 categorias
--     com 8 lançamentos do mês (o Financeiro com dado) e uma folga da Bruna Exemplo
--     no primeiro dia aberto a partir de daqui a 2 dias (o /agendar de um dia sem
--     horário, F16).
-- Tudo sai no fim por scripts/e2e/remover-homologacao-experiencia.sql (e os
-- acréscimos também pela remoção da 15a, que varre a loja dela inteira). O
-- executor (scripts/e2e/homologacao-capturas-banco-local.sh) roda aquela remoção
-- ANTES desta fixture: rodar as duas juntas duas vezes não quebra.
--
-- A senha da dona da loja vazia é sorteada AQUI, no banco; a ÚNICA saída é ela,
-- lida pelo executor, que não a imprime. O nome da loja vazia é limpo ("Studio
-- Exemplo Vazio"): é o que a homologação vê. O token da execução entra no slug
-- (e2e-homologacao-vazia-<token>) e no source_url
-- (https://e2e.exemplo.test/vazia/<token>, fora das capturas e com índice único):
-- é a marca de dono que a remoção confere. Só roda em banco marcado como local, e
-- recusa se qualquer um dos IDs, ou uma loja vazia de qualquer execução, já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e5d00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e5d00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e5d00000-0000-4000-8000-0000000000b1';
  v_loja_15a uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_bruna uuid := 'e5c00000-0000-4000-8000-0000000000b2';
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_folga date;
  v_inicio_do_mes date := date_trunc('month', (now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  i int;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF length(v_senha) < 16 THEN
    RAISE EXCEPTION 'recusado: senha do e2e curta demais (mínimo 16)';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shops
                  WHERE id = v_loja_15a AND slug = 'e2e-homologacao-capturas-' || v_token
                    AND source_url = 'https://e2e.exemplo.test/capturas/' || v_token) THEN
    RAISE EXCEPTION 'recusado: a loja da 15a desta execução não está no banco (aplique homologacao-capturas.sql antes)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-homolog-vazia@example.test')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug LIKE 'e2e-homologacao-vazia%'
                    OR source_url LIKE 'https://e2e.exemplo.test/vazia/%')
     OR EXISTS (SELECT 1 FROM public.clients
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%')
     OR EXISTS (SELECT 1 FROM public.whatsapp_conversations
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%')
     OR EXISTS (SELECT 1 FROM public.finance_categories
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%')
     OR EXISTS (SELECT 1 FROM public.barber_schedule_blocks
                 WHERE shop_id = v_loja_15a AND id::text LIKE 'e5d00000-0000-4000-8000-%') THEN
    RAISE EXCEPTION 'recusado: dados da D8 já existem; rode scripts/e2e/remover-homologacao-experiencia.sql';
  END IF;

  -- a loja vazia: a dona, um profissional sem atendimento, nada mais
  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-homolog-vazia@example.test', v_senha, true);
  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, source_url, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'Studio Exemplo Vazio', 'e2e-homologacao-vazia-' || v_token,
          'https://e2e.exemplo.test/vazia/' || v_token, 'barbearia',
          'Rua Exemplo, 200', 'Brasília', 'DF', '61900000200', 'active', false, false);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Paula Exemplo', true);

  -- loja da 15a: mais 60 clientes (8 + 60 = 68: uma página de 50 e o "Carregar
  -- mais"), cada um com uma data de cadastro própria (ordem estável na lista)
  FOR i IN 1 .. 60 LOOP
    INSERT INTO public.clients (id, shop_id, name, phone, created_at)
    VALUES (('e5d00000-0000-4000-8000-0000000002' || lpad(i::text, 2, '0'))::uuid, v_loja_15a,
            'Cliente Exemplo ' || lpad(i::text, 2, '0'), '619000002' || lpad(i::text, 2, '0'),
            now() - make_interval(mins => i));
  END LOOP;

  -- 3 conversas de WhatsApp (F11): duas de clientes da ficha, uma de visitante
  INSERT INTO public.whatsapp_conversations (id, shop_id, client_id, phone, contact_name, status)
  VALUES
    ('e5d00000-0000-4000-8000-000000000301', v_loja_15a, 'e5d00000-0000-4000-8000-000000000201',
     '5561900000201', 'Cliente Exemplo 01', 'open'),
    ('e5d00000-0000-4000-8000-000000000302', v_loja_15a, 'e5d00000-0000-4000-8000-000000000202',
     '5561900000202', 'Cliente Exemplo 02', 'pending'),
    ('e5d00000-0000-4000-8000-000000000303', v_loja_15a, NULL,
     '5561900000399', 'Visitante Exemplo', 'open');
  -- as mensagens (o gatilho da conversa atualiza a última mensagem e o resumo)
  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body, status, created_at)
  VALUES
    ('e5d00000-0000-4000-8000-000000000401', 'e5d00000-0000-4000-8000-000000000301', v_loja_15a,
     'inbound', 'Oi! Quero marcar um Corte Exemplo para amanhã.', 'read', now() - interval '40 minutes'),
    ('e5d00000-0000-4000-8000-000000000402', 'e5d00000-0000-4000-8000-000000000301', v_loja_15a,
     'outbound', 'Claro! Temos horário às 10:00 com o Rafael Exemplo.', 'delivered', now() - interval '35 minutes'),
    ('e5d00000-0000-4000-8000-000000000403', 'e5d00000-0000-4000-8000-000000000301', v_loja_15a,
     'inbound', 'Perfeito, pode ser às 10:00.', 'read', now() - interval '30 minutes'),
    ('e5d00000-0000-4000-8000-000000000404', 'e5d00000-0000-4000-8000-000000000302', v_loja_15a,
     'inbound', 'Vocês abrem no sábado?', 'delivered', now() - interval '20 minutes'),
    ('e5d00000-0000-4000-8000-000000000405', 'e5d00000-0000-4000-8000-000000000303', v_loja_15a,
     'inbound', 'Qual o valor da Barba Exemplo?', 'delivered', now() - interval '10 minutes');

  -- o Financeiro do mês: 4 categorias e 8 lançamentos (todos neste mês, no fuso
  -- da loja, que é o do navegador do e2e)
  INSERT INTO public.finance_categories (id, shop_id, name, kind)
  VALUES
    ('e5d00000-0000-4000-8000-000000000601', v_loja_15a, 'Serviços Exemplo', 'income'),
    ('e5d00000-0000-4000-8000-000000000602', v_loja_15a, 'Produtos Exemplo', 'income'),
    ('e5d00000-0000-4000-8000-000000000603', v_loja_15a, 'Aluguel Exemplo', 'expense'),
    ('e5d00000-0000-4000-8000-000000000604', v_loja_15a, 'Material Exemplo', 'expense');
  INSERT INTO public.finance_entries
    (id, shop_id, category_id, kind, amount_cents, description, entry_date, payment_method)
  SELECT ('e5d00000-0000-4000-8000-0000000005' || lpad(n::text, 2, '0'))::uuid, v_loja_15a,
         ('e5d00000-0000-4000-8000-00000000060' || c)::uuid, k, v, d,
         greatest(v_inicio_do_mes, v_hoje - n), m
    FROM (VALUES
      (1, '1', 'income', 5000, 'Corte Exemplo — Ana Exemplo', 'pix'),
      (2, '1', 'income', 3500, 'Barba Exemplo — Bruno Exemplo', 'cash'),
      (3, '1', 'income', 8500, 'Corte e Barba Exemplo — Carla Exemplo', 'credit'),
      (4, '2', 'income', 4200, 'Pomada Exemplo', 'pix'),
      (5, '1', 'income', 5000, 'Corte Exemplo — Diego Exemplo', 'debit'),
      (6, '3', 'expense', 150000, 'Aluguel Exemplo do mês', 'pix'),
      (7, '4', 'expense', 12000, 'Lâminas e toalhas Exemplo', 'cash'),
      (8, '2', 'income', 2600, 'Óleo para barba Exemplo', 'pix')
    ) AS l(n, c, k, v, d, m);

  -- a folga da Bruna Exemplo a partir de daqui a 2 dias (o dia aberto da loja em que ela "não
  -- atende": o /agendar sem horário nesse dia). A folga do app é um bloqueio do dia
  -- inteiro em barber_schedule_blocks (o que a disponibilidade lê e transforma em
  -- "não atende neste dia" quando cobre o expediente)
  -- O dia é o primeiro, a partir de hoje + 2, em que a loja da 15a ABRE (o
  -- business_hours dela): com a loja fechada a disponibilidade responderia "loja
  -- fechada" antes de olhar a folga, e a fixture da 15a escolheu o dia fechado pela
  -- data dela, que pode ser outra se a execução passou da meia-noite entre as duas
  SELECT min(v_hoje + k) INTO v_folga
    FROM generate_series(2, 8) AS k
    JOIN public.business_hours bh
      ON bh.shop_id = v_loja_15a
     AND bh.weekday = extract(dow FROM v_hoje + k)::int
     AND NOT bh.closed;
  IF v_folga IS NULL THEN
    RAISE EXCEPTION 'recusado: a loja da 15a não abre em nenhum dos próximos dias';
  END IF;
  INSERT INTO public.barber_schedule_blocks
    (id, shop_id, professional_id, starts_at, ends_at, title, reason)
  VALUES ('e5d00000-0000-4000-8000-000000000701', v_loja_15a, v_bruna,
          v_folga::timestamp AT TIME ZONE 'America/Sao_Paulo',
          (v_folga + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo',
          'Folga Exemplo', 'Folga Exemplo');

  RAISE NOTICE 'fixture da D8 pronta (loja vazia %, acréscimos na loja %)', v_loja, v_loja_15a;
END $fixture$;

-- a única saída: a senha da dona da loja vazia, para o executor (que a guarda e
-- não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
