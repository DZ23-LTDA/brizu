-- Loja de DEMONSTRAÇÃO do Brizu ("Espaço Aurora"), só para o banco LOCAL.
-- Enche uma loja fictícia com dados realistas para as capturas de tela das
-- páginas públicas (/funcionalidades). Nomes, telefones e valores são
-- inventados. Não toca nas lojas usadas pelos testes.
--
-- Rodar (Supabase local, como postgres), com a senha da dona de demonstração
-- na variável de ambiente DEMO_SENHA (nunca na linha de comando: ficaria no
-- histórico e na lista de processos; guardar só em brizu-local/usuarios-teste.env):
--   docker exec -i -e DEMO_SENHA brizu-supabase-db psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 -v demo_local=1 -v dia=AAAA-MM-DD -f /tmp/loja-demonstracao.sql
--   dia = dia de referência das capturas ("hoje" da demonstração). O histórico
--         (90 dias) e a agenda (6 dias) são montados em volta dele; na captura,
--         a Agenda é aberta nesse dia.
-- Refazer apaga a loja anterior e monta tudo de novo; a conta da dona é
-- reaproveitada (só a senha é renovada), nunca apagada. Recusas são erro (com ON_ERROR_STOP o psql sai com código 3).
--
-- NUNCA rodar em produção: cria usuário no auth e grava direto nas tabelas.
\set ON_ERROR_STOP 1
\if :{?demo_local}
\else
  DO $$ BEGIN RAISE EXCEPTION 'recusado: passe -v demo_local=1 (só no Supabase local)'; END $$;
  \quit
\endif
SELECT :'demo_local' = '1' AS demo_local_ok \gset
\if :demo_local_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'recusado: demo_local tem de ser exatamente 1'; END $$;
  \quit
\endif
\getenv senha_demo DEMO_SENHA
\if :{?senha_demo}
\else
  DO $$ BEGIN RAISE EXCEPTION 'recusado: defina DEMO_SENHA no ambiente do psql'; END $$;
  \quit
\endif
SELECT length(:'senha_demo') >= 12 AS senha_ok \gset
\if :senha_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'recusado: DEMO_SENHA precisa ter 12 caracteres ou mais'; END $$;
  \quit
\endif

BEGIN;
-- a senha passa por comandos SQL: nada desta transação vai para o log do
-- Postgres (a semente roda como superusuário, que pode desligar o log só aqui)
SET LOCAL log_statement = 'none';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_error_statement = 'panic';
-- o Supabase carrega o pgaudit, que grava o texto dos comandos por outro caminho
SET LOCAL pgaudit.log = 'none';

-- guardas: só o Supabase local do Brizu
DO $$
BEGIN
  -- as duas marcas que só o banco local tem (as mesmas que o executor de
  -- testes scripts/test-db-local.mjs exige)
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local (private.ambiente_local e app.ambiente=local)';
  END IF;

  -- a conta fixa nunca é apagada (só reaproveitada); e só segue se for mesmo a
  -- da demonstração, sem outra loja nem outro vínculo de equipe
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000de01'
               AND email IS DISTINCT FROM 'demo.aurora@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id = '00000000-0000-4000-8000-00000000de01'
                  AND slug IS DISTINCT FROM 'espaco-aurora')
     OR EXISTS (SELECT 1 FROM public.shop_members m JOIN public.shops s ON s.id = m.shop_id
                 WHERE m.user_id = '00000000-0000-4000-8000-00000000de01'
                   AND s.slug IS DISTINCT FROM 'espaco-aurora')
     OR EXISTS (SELECT 1 FROM auth.identities
                 WHERE provider = 'email'
                   AND provider_id = '00000000-0000-4000-8000-00000000de01'
                   AND user_id IS DISTINCT FROM '00000000-0000-4000-8000-00000000de01') THEN
    RAISE EXCEPTION 'recusado: a conta ...de01 não é só da demonstração; nada foi alterado';
  END IF;
END $$;

SELECT set_config('demo.dia', :'dia', true),
       set_config('demo.senha', :'senha_demo', true) \g /dev/null

-- refazer do zero: a loja anterior sai (com os avisos dela, que perderiam o
-- vínculo e ficariam órfãos); a conta da dona é reaproveitada, nunca apagada
DELETE FROM public.platform_notifications
 WHERE source_shop_id IN (SELECT id FROM public.shops
                           WHERE slug = 'espaco-aurora'
                             AND owner_id = '00000000-0000-4000-8000-00000000de01')
    OR metadata ->> 'conversation_id' IN (SELECT c.id::text FROM public.whatsapp_conversations c
                                            JOIN public.shops s ON s.id = c.shop_id
                                           WHERE s.slug = 'espaco-aurora'
                                             AND s.owner_id = '00000000-0000-4000-8000-00000000de01');
DELETE FROM public.shops
 WHERE slug = 'espaco-aurora' AND owner_id = '00000000-0000-4000-8000-00000000de01';

-- dona de demonstração (login por e-mail e senha no Auth local)
INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        created_at, updated_at, confirmation_token, recovery_token,
                        email_change_token_new, email_change)
VALUES ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000de01',
        'authenticated', 'authenticated', 'demo.aurora@teste.invalid',
        extensions.crypt(current_setting('demo.senha'), extensions.gen_salt('bf')),
        now(), '{"provider":"email","providers":["email"]}',
        '{"full_name":"Camila Aurora"}', now() - interval '200 days', now(), '', '', '', '')
ON CONFLICT (id) DO UPDATE
  SET encrypted_password = excluded.encrypted_password, updated_at = now()
  WHERE auth.users.email = 'demo.aurora@teste.invalid';
INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider,
                             last_sign_in_at, created_at, updated_at)
VALUES (gen_random_uuid(), '00000000-0000-4000-8000-00000000de01',
        '00000000-0000-4000-8000-00000000de01',
        jsonb_build_object('sub', '00000000-0000-4000-8000-00000000de01',
                           'email', 'demo.aurora@teste.invalid', 'email_verified', true),
        'email', now(), now(), now())
ON CONFLICT (provider_id, provider) DO NOTHING;

-- a loja nasce pelo mesmo caminho do cadastro (membro dono, onboarding)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000de01","role":"authenticated"}', true) \g /dev/null
SELECT public.brizu_criar_empresa('Espaço Aurora', 'espaco-aurora',
                                  ARRAY['salao','nails','estetica']) \g /dev/null
RESET ROLE;

DO $$
DECLARE
  v_dono   constant uuid := '00000000-0000-4000-8000-00000000de01';
  v_dia    constant date := current_setting('demo.dia')::date;
  v_tz     constant text := 'America/Sao_Paulo';
  v_agora  constant timestamptz := (v_dia + time '15:30') AT TIME ZONE 'America/Sao_Paulo';
  v_loja   uuid;
  v_prof   uuid[];
  v_serv   uuid[];
  v_dur    int[];
  v_preco  numeric[];
  v_cli    uuid[];
  v_cli_criado timestamptz[];
  v_visitas int[] := array_fill(0, ARRAY[48]);
  v_tentativas int;
  v_ps     int[][];          -- serviços (índices) que cada profissional faz
  v_d      date;
  v_p      int;
  v_h      timestamptz;
  v_fim_dia timestamptz;
  v_s      int;
  v_c      int;
  v_status appointment_status;
  v_sorte  float8;
  v_limiar float8;
  v_ag     uuid;
  v_sessao uuid;
  v_conv   uuid;
  v_cat    uuid;
  i        int;
  nomes text[] := ARRAY[
    'Ana Beatriz Rocha','Fernanda Lima','Patrícia Gomes','Luciana Martins','Carla Ribeiro',
    'Juliana Freitas','Renata Cardoso','Aline Barbosa','Vanessa Teixeira','Gabriela Moura',
    'Larissa Pinto','Tatiane Araújo','Débora Nunes','Priscila Duarte','Camila Torres',
    'Bianca Azevedo','Mariana Lopes','Letícia Campos','Natália Vieira','Isabela Correia',
    'Rodrigo Mendes','Felipe Castro','Thiago Moreira','Lucas Fernandes','André Batista',
    'Sônia Prado','Helena Rezende','Cristina Pacheco','Marta Siqueira','Rosana Fonseca',
    'Daniela Rangel','Simone Tavares','Paula Guimarães','Viviane Dias','Elaine Monteiro',
    'Rafaela Brandão','Jéssica Peixoto','Adriana Salles','Beatriz Coelho','Laura Machado',
    'Yasmin Farias','Sabrina Leal','Talita Novaes','Eduarda Cunha','Manuela Rios',
    'Gustavo Pires','Vinícius Barros','Olívia Matos'];
BEGIN
  SELECT id INTO v_loja FROM public.shops WHERE slug = 'espaco-aurora' AND owner_id = v_dono;
  PERFORM setseed(0.4242);

  UPDATE public.shops SET
    plan = 'pro', plan_status = 'active', plan_expires_at = NULL,
    trial_ends_at = now() - interval '150 days',
    phone = '11987654321', address = 'Rua das Acácias, 245', city = 'São Paulo', state = 'SP',
    description = 'Cabelo, unhas e estética em um só lugar, com hora marcada.',
    marketplace_visible = true, bookings_enabled = true,
    active_whatsapp_provider = 'meta', whatsapp_status = 'connected',
    ai_auto_reply_enabled = true
  WHERE id = v_loja;

  -- equipe
  WITH ins AS (
    INSERT INTO public.professionals (shop_id, name, specialty, commission_pct, active)
    VALUES (v_loja, 'Marina Costa', 'Cabelo e coloração', 40, true),
           (v_loja, 'Rafael Souza', 'Cortes e barba', 40, true),
           (v_loja, 'Juliana Alves', 'Unhas e sobrancelha', 40, true),
           (v_loja, 'Bruno Lima', 'Escova e tratamentos', 40, true)
    RETURNING id, name)
  SELECT array_agg(id ORDER BY CASE name WHEN 'Marina Costa' THEN 1 WHEN 'Rafael Souza' THEN 2
                                         WHEN 'Juliana Alves' THEN 3 ELSE 4 END)
    INTO v_prof FROM ins;

  -- serviços (preço em reais, duração em minutos)
  WITH ins AS (
    INSERT INTO public.services (shop_id, name, category, price, duration_minutes, active, public_visible)
    VALUES (v_loja, 'Corte feminino', 'Cabelo', 90, 60, true, true),
           (v_loja, 'Corte masculino', 'Cabelo', 50, 40, true, true),
           (v_loja, 'Escova modelada', 'Cabelo', 65, 45, true, true),
           (v_loja, 'Coloração', 'Cabelo', 180, 120, true, true),
           (v_loja, 'Manicure', 'Unhas', 35, 40, true, true),
           (v_loja, 'Pedicure', 'Unhas', 40, 45, true, true),
           (v_loja, 'Design de sobrancelha', 'Estética', 45, 30, true, true),
           (v_loja, 'Barba', 'Cabelo', 40, 30, true, true)
    RETURNING id, name, duration_minutes, price)
  SELECT array_agg(id ORDER BY o), array_agg(duration_minutes ORDER BY o), array_agg(price ORDER BY o)
    INTO v_serv, v_dur, v_preco
    FROM (SELECT ins.*, array_position(ARRAY['Corte feminino','Corte masculino','Escova modelada',
           'Coloração','Manicure','Pedicure','Design de sobrancelha','Barba'], name) AS o FROM ins) x;

  -- quem faz o quê (4 serviços por profissional)
  v_ps := ARRAY[[1,3,4,7],[2,8,1,3],[5,6,7,5],[3,1,4,6]];
  FOR v_p IN 1..4 LOOP
    INSERT INTO public.professional_services (professional_id, service_id, shop_id)
    SELECT DISTINCT v_prof[v_p], v_serv[s], v_loja FROM unnest(v_ps[v_p:v_p][1:4]) s
    ON CONFLICT DO NOTHING;
  END LOOP;

  -- expediente: seg a sáb, 9h às 19h; domingo fechado
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, CASE WHEN d = 0 THEN NULL ELSE time '09:00' END,
         CASE WHEN d = 0 THEN NULL ELSE time '19:00' END, d = 0
    FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
    SET opens_at = excluded.opens_at, closes_at = excluded.closes_at, closed = excluded.closed;

  -- clientes: 38 antigos (cadastrados há 100-220 dias) e 10 novos (há 2-25 dias)
  FOR i IN 1..array_length(nomes, 1) LOOP
    v_cli_criado[i] := v_agora - CASE WHEN i <= 38 THEN (100 + floor(random() * 120))::int
                                      ELSE (2 + floor(random() * 23))::int END * interval '1 day';
    INSERT INTO public.clients (shop_id, name, phone, email, created_at, birthday)
    VALUES (v_loja, nomes[i],
            '119' || lpad((70000000 + i * 104729 % 29999999)::text, 8, '0'),
            translate(lower(split_part(nomes[i], ' ', 1) || '.' || split_part(nomes[i], ' ', 2)),
                      'áâãàéêíóôõúç', 'aaaaeeiooouc') || '@exemplo.com',
            v_cli_criado[i],
            date '1975-01-01' + (floor(random() * 10000))::int)
    RETURNING id INTO v_ag;
    v_cli[i] := v_ag;
  END LOOP;

  -- agendamentos: 90 dias para trás e 6 para a frente, sem domingos e sem o
  -- almoço (12h-13h); cada profissional com a agenda em sequência (sem sobrepor)
  FOR v_d IN SELECT generate_series(v_dia - 90, v_dia + 6, interval '1 day')::date LOOP
    CONTINUE WHEN extract(dow FROM v_d) = 0;
    FOR v_p IN 1..4 LOOP
      v_h := (v_d + time '09:00') AT TIME ZONE v_tz
             + (floor(random() * 3) * 30) * interval '1 minute';
      v_fim_dia := (v_d + time '19:00') AT TIME ZONE v_tz;
      LOOP
        v_s := v_ps[v_p][1 + floor(random() * 4)::int];
        EXIT WHEN v_h + v_dur[v_s] * interval '1 minute' > v_fim_dia;
        -- almoço
        IF v_h < (v_d + time '13:00') AT TIME ZONE v_tz
           AND v_h + v_dur[v_s] * interval '1 minute' > (v_d + time '12:00') AT TIME ZONE v_tz THEN
          v_h := (v_d + time '13:00') AT TIME ZONE v_tz;
          CONTINUE;
        END IF;
        -- ocupação: dia de referência e próximos mais cheios
        v_sorte := random();
        v_limiar := CASE WHEN v_d = v_dia THEN 0.85 WHEN v_d > v_dia THEN 0.45 ELSE 0.25 END;
        IF v_sorte < v_limiar THEN
          -- cliente: os primeiros da lista voltam mais (clientes fiéis)
          v_tentativas := 0;
          LOOP
            v_c := 1 + floor(array_length(v_cli, 1) * power(random(), 2.2))::int;
            -- 29 a 34 sumiram há mais de 75 dias (dormentes no CRM)
            -- no máximo 25 visitas por cliente no período (umas duas por semana) e só 1
            -- para os 10 clientes novos;
            -- depois de 60 sorteios sem vaga, aceita o teto estourado (sem laço infinito)
            v_tentativas := v_tentativas + 1;
            EXIT WHEN v_cli_criado[v_c] <= v_h AND (v_visitas[v_c] < CASE WHEN v_c > 38 THEN 1 ELSE 25 END OR v_tentativas > 60)
                  AND NOT (v_c BETWEEN 29 AND 34 AND v_d > v_dia - 75);
          END LOOP;
          v_visitas[v_c] := v_visitas[v_c] + 1;
          v_status := CASE
            WHEN v_h + v_dur[v_s] * interval '1 minute' <= v_agora THEN
              CASE WHEN v_c IN (35, 36) AND random() < 0.5 THEN 'no_show'  -- faltam muito (em risco)
                   WHEN random() < 0.06 THEN 'no_show' WHEN random() < 0.07 THEN 'canceled'
                   ELSE 'completed' END
            WHEN random() < 0.75 THEN 'confirmed' ELSE 'pending' END;
          INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id,
                                           starts_at, ends_at, status, price, created_at)
          VALUES (v_loja, v_prof[v_p], v_serv[v_s], v_cli[v_c], v_h,
                  v_h + v_dur[v_s] * interval '1 minute', v_status, v_preco[v_s],
                  v_h - (1 + floor(random() * 10)) * interval '1 day');
        END IF;
        v_h := v_h + v_dur[v_s] * interval '1 minute'
               + (CASE WHEN random() < 0.5 THEN 0 ELSE 15 END) * interval '1 minute';
      END LOOP;
    END LOOP;
  END LOOP;

  -- comissões: o gatilho cria "pendente" a cada atendimento concluído; os meses
  -- anteriores ao de referência já foram pagos no dia 5 do mês seguinte
  UPDATE public.commissions c
     SET status = 'paid',
         paid_at = (date_trunc('month', a.starts_at AT TIME ZONE v_tz) + interval '1 month 4 days 10 hours')
                   AT TIME ZONE v_tz
    FROM public.appointments a
   WHERE c.appointment_id = a.id AND c.shop_id = v_loja
     AND a.starts_at < date_trunc('month', v_dia::timestamp) AT TIME ZONE v_tz;

  -- a comissão nasce na hora da gravação; na demonstração, na do atendimento
  UPDATE public.commissions c SET created_at = a.ends_at
    FROM public.appointments a WHERE c.appointment_id = a.id AND c.shop_id = v_loja;

  -- despesas fixas dos últimos 4 meses e algumas receitas de produtos
  INSERT INTO public.finance_categories (shop_id, name, kind)
  VALUES (v_loja, 'Aluguel', 'expense'), (v_loja, 'Contas da casa', 'expense'),
         (v_loja, 'Produtos e insumos', 'expense'), (v_loja, 'Marketing', 'expense'),
         (v_loja, 'Venda de produtos', 'income')
  ON CONFLICT DO NOTHING;
  FOR i IN 0..3 LOOP
    v_d := (date_trunc('month', v_dia::timestamp) - i * interval '1 month')::date;
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, description, category_id, created_by)
    SELECT v_loja, k, valor, v_d + dias, descr,
           (SELECT id FROM public.finance_categories WHERE shop_id = v_loja AND name = cat AND kind = k),
           v_dono
      FROM (VALUES ('expense', 450000, 4, 'Aluguel do salão', 'Aluguel'),
                   ('expense', 41890, 9, 'Energia elétrica', 'Contas da casa'),
                   ('expense', 12850, 9, 'Água', 'Contas da casa'),
                   ('expense', 14990, 11, 'Internet', 'Contas da casa'),
                   ('expense', 186700, 6, 'Reposição de produtos', 'Produtos e insumos'),
                   ('expense', 60000, 2, 'Anúncios no Instagram', 'Marketing'),
                   ('income', 38400, 7, 'Venda de shampoo e máscara', 'Venda de produtos'),
                   ('income', 21600, 13, 'Venda de esmaltes', 'Venda de produtos'))
           AS x(k, valor, dias, descr, cat)
     WHERE v_d + dias <= v_dia;
  END LOOP;

  -- caixa: últimos 5 dias úteis fechados e o de hoje aberto
  FOR v_d IN SELECT d::date FROM generate_series(v_dia - 7, v_dia, interval '1 day') d
              WHERE extract(dow FROM d) <> 0 ORDER BY 1 LOOP
    INSERT INTO public.cash_register_sessions (shop_id, opened_by, opened_at, closed_by, closed_at,
                                               opening_amount_cents, closing_amount_cents,
                                               expected_amount_cents, difference_cents, status, notes)
    VALUES (v_loja, v_dono, (v_d + time '08:45') AT TIME ZONE v_tz,
            CASE WHEN v_d < v_dia THEN v_dono END,
            CASE WHEN v_d < v_dia THEN (v_d + time '19:20') AT TIME ZONE v_tz END,
            20000,
            CASE WHEN v_d < v_dia THEN 20000 + 31500 - (CASE WHEN extract(dow FROM v_d) = 5 THEN 500 ELSE 0 END) END,
            CASE WHEN v_d < v_dia THEN 51500 END,
            CASE WHEN v_d < v_dia THEN -(CASE WHEN extract(dow FROM v_d) = 5 THEN 500 ELSE 0 END) END,
            CASE WHEN v_d < v_dia THEN 'closed' ELSE 'open' END,
            CASE WHEN v_d < v_dia AND extract(dow FROM v_d) = 5 THEN 'Diferença de troco' END)
    RETURNING id INTO v_sessao;
    INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, reason, created_by, created_at)
    VALUES (v_loja, v_sessao, 'suprimento', (2 + floor(random() * 5))::int * 1000, 'Troco extra', v_dono,
            (v_d + time '10:10') AT TIME ZONE v_tz),
           (v_loja, v_sessao, 'sangria', (5 + floor(random() * 20))::int * 1000,
            (ARRAY['Compra de algodão e acetona', 'Lanche da equipe', 'Depósito no banco', 'Entregador de produtos'])[1 + floor(random() * 4)::int],
            v_dono, (v_d + time '14:40') AT TIME ZONE v_tz);
  END LOOP;

  -- estoque (alguns abaixo do mínimo)
  INSERT INTO public.products (shop_id, name, sku, unit, price_cents, cost_cents, stock_qty, min_stock, active)
  VALUES (v_loja, 'Shampoo hidratante 300 ml', 'SH-300', 'un', 5490, 2100, 18, 6, true),
         (v_loja, 'Condicionador nutritivo 300 ml', 'CD-300', 'un', 5890, 2300, 4, 6, true),
         (v_loja, 'Máscara de reconstrução 250 g', 'MS-250', 'un', 7990, 3200, 9, 4, true),
         (v_loja, 'Tintura 7.0 louro médio', 'TN-70', 'un', 3290, 1400, 3, 5, true),
         (v_loja, 'Tintura 5.0 castanho claro', 'TN-50', 'un', 3290, 1400, 11, 5, true),
         (v_loja, 'Água oxigenada 20 vol', 'OX-20', 'l', 2490, 900, 6, 3, true),
         (v_loja, 'Esmalte vermelho clássico', 'ES-VM', 'un', 890, 320, 24, 10, true),
         (v_loja, 'Esmalte nude', 'ES-ND', 'un', 890, 320, 7, 10, true),
         (v_loja, 'Base fortalecedora', 'BS-FT', 'un', 1490, 560, 15, 6, true),
         (v_loja, 'Removedor de esmalte 100 ml', 'RM-100', 'un', 790, 260, 12, 6, true),
         (v_loja, 'Óleo de argan 60 ml', 'OA-60', 'un', 6990, 2700, 8, 3, true),
         (v_loja, 'Pomada modeladora', 'PM-01', 'un', 3990, 1500, 2, 4, true),
         (v_loja, 'Lâminas descartáveis (cx)', 'LM-CX', 'cx', 1890, 900, 5, 2, true),
         (v_loja, 'Henna para sobrancelha', 'HN-01', 'un', 2490, 950, 6, 3, true);

  -- bloqueio de agenda e lista de espera no dia de referência
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
  VALUES (v_loja, v_prof[1], (v_dia + time '12:00') AT TIME ZONE v_tz, (v_dia + time '13:00') AT TIME ZONE v_tz,
          'Almoço', 'Intervalo'),
         (v_loja, v_prof[3], (v_dia + time '12:00') AT TIME ZONE v_tz, (v_dia + time '13:00') AT TIME ZONE v_tz,
          'Almoço', 'Intervalo');
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end, status, notes)
  VALUES (v_loja, v_cli[40], (v_dia + time '16:00') AT TIME ZONE v_tz, (v_dia + time '19:00') AT TIME ZONE v_tz,
          'waiting', 'Manicure no fim da tarde'),
         (v_loja, v_cli[12], (v_dia + time '17:00') AT TIME ZONE v_tz, (v_dia + time '19:00') AT TIME ZONE v_tz,
          'waiting', 'Escova se abrir horário'),
         (v_loja, v_cli[27], (v_dia + 1 + time '09:00') AT TIME ZONE v_tz, (v_dia + 1 + time '12:00') AT TIME ZONE v_tz,
          'waiting', 'Coloração com a Marina');

  -- Sofia: agendamentos feitos pela assistente (alguns de madrugada)
  INSERT INTO public.sofia_actions (shop_id, kind, title, status, executed_at, appointment_id, customer_id)
  SELECT v_loja, 'appointment_create', 'Agendou pelo WhatsApp: ' || s.name, 'succeeded',
         a.created_at + (floor(random() * 20) - 6) * interval '1 hour', a.id, a.client_id
    FROM public.appointments a JOIN public.services s ON s.id = a.service_id
   WHERE a.shop_id = v_loja AND a.starts_at > v_agora - interval '28 days'
     AND a.status <> 'canceled' AND random() < 0.35;

  -- WhatsApp: conversas com mensagens em ordem (o gatilho atualiza a conversa)
  FOR i IN 1..9 LOOP
    INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, contact_name, status,
                                               ai_score, ai_temperature, ai_tier, ai_memory_summary,
                                               priority, pipeline_status, created_at)
    SELECT v_loja, c.id, c.phone, c.name, 'open',
           (ARRAY[92, 81, 74, 66, 58, 88, 47, 70, 63])[i],
           (ARRAY['hot','hot','warm','warm','cold','hot','cold','warm','warm'])[i],
           (ARRAY['gold','black','silver','silver','bronze','gold','bronze','silver','silver'])[i],
           (ARRAY['Cliente fiel, faz coloração a cada 45 dias com a Marina.',
                  'Prefere sábado de manhã; já indicou duas amigas.',
                  'Pergunta sempre por horário depois das 18h.',
                  'Faz manicure toda semana com a Juliana.',
                  'Primeira visita recente; ainda conhecendo o salão.',
                  'Noiva em março; quer pacote de cabelo e maquiagem.',
                  'Sumiu há dois meses; recebeu campanha de retorno.',
                  'Corte masculino e barba a cada 3 semanas.',
                  'Gosta de escova antes de eventos.'])[i],
           (ARRAY['alto','normal','normal','normal','baixo','alto','baixo','normal','normal'])[i],
           CASE WHEN i = 6 THEN 'waiting_customer' ELSE 'bot_active' END,
           v_agora - (3 + i) * interval '1 day'
      FROM public.clients c WHERE c.id = v_cli[(ARRAY[1, 2, 9, 4, 44, 15, 33, 21, 7])[i]]
    RETURNING id INTO v_conv;
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
    SELECT v_conv, v_loja, m.dir, m.txt, CASE WHEN m.dir = 'outbound' THEN 'read' ELSE 'delivered' END,
           v_agora - (i * 37 + 40 - m.o * 3) * interval '1 minute'
      FROM (VALUES
        (1, 'inbound',  (ARRAY['Oi! Tem horário amanhã para coloração?',
                               'Bom dia, consigo um corte no sábado cedo?',
                               'Oi, tem algum horário hoje depois das 18h?',
                               'Oi Ju! Posso marcar a manicure de sempre?',
                               'Olá, quanto custa o design de sobrancelha?',
                               'Oi! Queria falar com uma atendente sobre pacote de noiva',
                               'Oi, vocês ainda têm a promoção de hidratação?',
                               'E aí, tem horário pra corte e barba amanhã?',
                               'Oi, tem escova disponível na sexta?'])[i]),
        (2, 'outbound', (ARRAY['Oi! Tenho às 10h ou às 14h30 com a Marina. Qual prefere?',
                               'Bom dia! Sábado às 9h com o Rafael está livre. Posso marcar?',
                               'Hoje às 18h15 com o Bruno, tudo bem?',
                               'Claro! Quinta às 16h com a Juliana, como sempre?',
                               'O design de sobrancelha sai por R$ 45 e leva uns 30 minutos.',
                               'Vou chamar a Camila, que cuida dos pacotes de noiva. Um instante!',
                               'Temos sim! Hidratação com 15% de desconto até o fim do mês.',
                               'Amanhã às 11h com o Rafael, corte e barba. Confirmo?',
                               'Sexta às 17h com o Bruno está livre. Reservo?'])[i]),
        (3, 'inbound',  (ARRAY['14h30 perfeito!', 'Pode marcar, obrigado!', 'Fechado, até lá',
                               'Isso! Obrigada', 'Ótimo, quero marcar para sexta',
                               'Obrigada, fico aguardando', 'Que bom! Quero agendar',
                               'Confirma sim', 'Pode reservar'])[i]))
        AS m(o, dir, txt)
     WHERE m.txt IS NOT NULL
     ORDER BY m.o;
  END LOOP;
  -- os gatilhos de agendamento enfileiram eventos (Google, push, WhatsApp) para
  -- uma loja fictícia: nada disso deve ser entregue
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;

  -- conversas com mensagens novas ainda não lidas
  UPDATE public.whatsapp_conversations SET unread_count = CASE WHEN contact_name IN
    ('Ana Beatriz Rocha', 'Vanessa Teixeira', 'Camila Torres') THEN 1 ELSE 0 END
   WHERE shop_id = v_loja;

  -- o gatilho de pedido de atendente gera avisos para a plataforma (também na
  -- atualização acima): na demonstração não são pedidos de verdade
  DELETE FROM public.platform_notifications
   WHERE source_shop_id = v_loja
      OR metadata ->> 'conversation_id' IN (SELECT id::text FROM public.whatsapp_conversations
                                              WHERE shop_id = v_loja);
END $$;

COMMIT;

SELECT 'loja de demonstração pronta: ' ||
       (SELECT count(*) FROM public.appointments a JOIN public.shops s ON s.id = a.shop_id
         WHERE s.slug = 'espaco-aurora') || ' agendamentos' AS resultado;
