-- Dados para a passada de responsividade do painel do profissional
-- (tests/e2e/medidas-profissional.spec.ts): agendamentos de hoje e dos próximos dias com
-- clientes de nome comprido e comissões pendentes e pagas, para o profissional da dona A da
-- semente. Sem isto "Meu painel", "Minha agenda" e "Minhas comissões" só aparecem vazias.
--
-- Roda DEPOIS de agendamento-cliente-e-dona.sql. Tudo fica na loja A da semente e sai com ela
-- (scripts/e2e/remover-semente-local.sql apaga a loja; o resto vai em cascata). Só roda em
-- banco marcado como local.

\set ON_ERROR_STOP 1

BEGIN;

DO $painel$
DECLARE
  v_dona uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_loja uuid;
  v_prof uuid;
  v_serv uuid;
  v_cli uuid;
  v_ag uuid;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  i int;
  nomes text[] := ARRAY['Maria Aparecida dos Santos Oliveira Albuquerque',
                        'Francisco de Assis Cavalcanti Vasconcelos Filho',
                        'Joaquimnascimentodasilvasauro'];
  inicio timestamptz;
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
  SELECT id INTO v_prof FROM public.professionals
   WHERE shop_id = v_loja AND user_id = v_dona AND active;
  SELECT id INTO v_serv FROM public.services
   WHERE shop_id = v_loja AND name = 'Corte da semente' AND active;
  IF v_loja IS NULL OR v_prof IS NULL OR v_serv IS NULL THEN
    RAISE EXCEPTION 'semente incompleta: loja, profissional ou serviço da loja A ausente';
  END IF;

  FOR i IN 1..3 LOOP
    INSERT INTO public.clients (shop_id, name, phone)
    VALUES (v_loja, nomes[i], '6198000000' || i)
    RETURNING id INTO v_cli;

    -- um hoje, um amanhã e um depois de amanhã, em horas que não batem com a fixture do TEC-12
    inicio := ((v_hoje + (i - 1)) + time '15:00') AT TIME ZONE 'America/Sao_Paulo';
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id,
                                     starts_at, ends_at, status, price, notes)
    VALUES (v_loja, v_prof, v_serv, v_cli, inicio, inicio + interval '30 minutes', 'confirmed',
            1250, 'Observação comprida para ver a quebra de linha no celular do profissional')
    RETURNING id INTO v_ag;

    INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status, paid_at)
    VALUES (v_loja, v_prof, v_ag, 12345.67 + i, CASE WHEN i = 1 THEN 'paid' ELSE 'pending' END,
            CASE WHEN i = 1 THEN now() END);
  END LOOP;

  -- A Maria também tem um atendimento AMANHÃ (16:30): o e2e dura vários minutos e pode atravessar a meia-noite
  -- da LOJA (00:00 em São Paulo = 03:00 UTC); passada a virada o "hoje" é o dia seguinte e a tela Hoje precisa
  -- continuar com o nome comprido (o spec medidas-admin-operacao confere o dado em Hoje).
  SELECT id INTO v_cli FROM public.clients WHERE shop_id = v_loja AND name = nomes[1];
  inicio := ((v_hoje + 1) + time '16:30') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id,
                                   starts_at, ends_at, status, price, notes)
  VALUES (v_loja, v_prof, v_serv, v_cli, inicio, inicio + interval '30 minutes', 'confirmed',
          1250, 'Segundo atendimento, para a tela Hoje após a virada do dia');

  -- uma falta ANTIGA sem registro de cobrança (do tempo dos dois passos, sem o evento): é o caso
  -- da faixa de faltas da Agenda. A medição de admin/operação abre a faixa e confere as duas formas
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'Cliente com falta sem registro', '61980000009')
  RETURNING id INTO v_cli;
  inicio := ((v_hoje - 1) + time '10:00') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id,
                                   starts_at, ends_at, status, price, notes)
  VALUES (v_loja, v_prof, v_serv, v_cli, inicio, inicio + interval '30 minutes', 'no_show',
          1250, 'Falta de teste sem registro de cobrança');

  -- uma folga pedida e ainda sem resposta: o quadro de ausências mostra "Retirar pedido"
  INSERT INTO private.brizu_ausencias (shop_id, professional_id, tipo, inicio, fim, situacao, registrada_por)
  VALUES (v_loja, v_prof, 'folga', (v_hoje + 20)::timestamp AT TIME ZONE 'America/Sao_Paulo',
          (v_hoje + 21)::timestamp AT TIME ZONE 'America/Sao_Paulo', 'pedida', v_dona);
END
$painel$;

COMMIT;
