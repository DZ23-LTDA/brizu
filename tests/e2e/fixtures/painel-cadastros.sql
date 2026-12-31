-- Linhas de nome e valor compridos em cada tela de cadastro do painel da dona, para a passada de
-- responsividade (tests/e2e/medidas-admin-cadastros.spec.ts) medir as tabelas COM dados. Sem
-- isto elas aparecem vazias. Roda DEPOIS de agendamento-cliente-e-dona.sql; tudo fica na loja A
-- da semente e sai com ela (scripts/e2e/remover-semente-local.sql apaga a loja, o resto vai em
-- cascata). Só roda em banco marcado como local.

\set ON_ERROR_STOP 1

BEGIN;

DO $cadastros$
DECLARE
  v_dona uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_loja uuid;
  v_serv uuid;
  v_grupo uuid;
  v_id uuid;
  v_cli uuid;
  i int;
  v_nome text;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;

  SELECT id INTO v_loja FROM public.shops WHERE slug = 'ci-semente-loja-a' AND owner_id = v_dona;
  SELECT id INTO v_serv FROM public.services
   WHERE shop_id = v_loja AND name = 'Corte da semente' AND active;
  IF v_loja IS NULL OR v_serv IS NULL THEN
    RAISE EXCEPTION 'semente incompleta: loja ou serviço da loja A ausente';
  END IF;

  INSERT INTO public.client_groups (shop_id, name, description, color)
  VALUES (v_loja, 'Clientes VIP que vêm toda semana sem falta',
          'Descrição comprida do grupo para ver como quebra no celular', '#10b981')
  RETURNING id INTO v_grupo;
  INSERT INTO public.clients (shop_id, name, phone, email)
  VALUES (v_loja, 'Bartolomeu Nascimento Cavalcanti Vasconcelos', '61900000021',
          'um.endereco.de.email.muito.comprido@dominio-bem-grande.com.br')
  RETURNING id INTO v_cli;
  INSERT INTO public.client_group_members (shop_id, group_id, client_id) VALUES (v_loja, v_grupo, v_cli);

  -- telas de cadastro: três linhas de nome comprido em cada uma
  FOR i IN 1..3 LOOP
    v_nome := (ARRAY['Hidratação capilar com queratina e finalização completa','Kit','Pomada modeladora extraforte para cabelos crespos e cacheados'])[i];
    INSERT INTO public.service_categories (shop_id, name, color) VALUES (v_loja, v_nome, '#10b981') RETURNING id INTO v_id;
    INSERT INTO public.services (shop_id, name, category, price, duration_minutes, active, public_visible)
      VALUES (v_loja, v_nome, v_nome, 1234.56, 240, true, true);
    INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, (ARRAY['Francisco de Assis Cavalcanti Vasconcelos Filho','Ana','Joaquimnascimentodasilvasauro'])[i], true);
    INSERT INTO public.products (shop_id, name, sku, price_cents, cost_cents, stock_qty, min_stock, active) VALUES (v_loja, v_nome, 'SKU-0000012345' || i, 123456, 100000, 100000, 200000, true);
    INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle) VALUES (v_loja, v_nome, 12345678, 'quarterly');
    INSERT INTO public.coupons (shop_id, code, kind, value, max_uses, expires_at) VALUES (v_loja, 'ANIVERSARIANTEDOMES' || i, 'fixed', 1500, 100000, now() + interval '30 days');
    INSERT INTO public.equipment (shop_id, name, brand, serial_number, status) VALUES (v_loja, v_nome, 'Marca Profissional Alemã', 'SN-2026-000000012345' || i, 'maintenance');
    INSERT INTO public.suppliers (shop_id, name, contact_name, phone, document) VALUES (v_loja, v_nome, 'Representante Comercial Regional', '61999990000', '12.345.678/0001-90');
    INSERT INTO public.appointment_reminders (shop_id, name, template, channel, offset_minutes) VALUES (v_loja, v_nome, 'Lembrete {nome}', 'whatsapp', 1440);
    INSERT INTO public.service_packages (shop_id, name, price_cents, total_sessions, validity_days, service_ids) VALUES (v_loja, v_nome, 123456, 12, 365, ARRAY[v_serv]);
    INSERT INTO public.shop_news (shop_id, title, published_at, expires_at) VALUES (v_loja, v_nome, now(), now() + interval '30 days');
    -- a aba padrão de /admin/promocoes é "Promoções" (shop_promotions): linha de nome comprido com serviço, para medir a tabela COM dados
    INSERT INTO public.shop_promotions (shop_id, name, kind, value, service_ids, active) VALUES (v_loja, v_nome, 'percent', 10, ARRAY[v_serv], true);
    INSERT INTO public.nps_responses (shop_id, score, category, comment) VALUES (v_loja, 10, 'promoter', 'Atendimento excelente, voltarei sempre que puder porque a equipe é muito atenciosa');
    INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end, status)
      VALUES (v_loja, v_cli, now() + i * interval '1 day', now() + (i + 1) * interval '1 day', 'waiting');
  END LOOP;

  -- venda maior que o estoque, a conferir: a tela de estoque mostra "Já conferi"
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at)
  VALUES (v_loja, 'closed', 123456, now()) RETURNING id INTO v_id;
  INSERT INTO private.brizu_vendas_sem_estoque (shop_id, comanda_id, produto, unidade, vendido, baixado)
  VALUES (v_loja, v_id, v_nome, 'un', 3, 1);
  -- recompensa acima de Bronze: a aba Recompensas da Fidelidade mostra "Liberar para todos"
  INSERT INTO public.loyalty_rewards (shop_id, name, cost_points, min_tier, active)
  VALUES (v_loja, v_nome, 500, 'gold', true);
END
$cadastros$;

COMMIT;
