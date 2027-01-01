-- Dados de fidelidade para o usuário comum 1 da semente, para a passada de
-- responsividade e contraste da área do cliente (tests/e2e/axe-cliente.spec.ts) ver as telas
-- COM dados: barra de nível, recompensa e nomes compridos. Sem isto a aba Fidelidade só aparece
-- vazia. (Pacotes NÃO entra: a leitura de client_packages é só da equipe da loja, então o cliente
-- final não vê pacote nenhum hoje — achado registrado à parte, não é problema de layout.)
--
-- Roda DEPOIS do e2e do agendamento (que cria a ficha do cliente comum 1 com o nome do teste) e
-- ANTES do axe-cliente. Reaproveita a ficha que existir; se não houver, cria uma. Tudo fica na
-- loja A da semente e sai com ela (scripts/e2e/remover-semente-local.sql apaga a loja, e
-- fichas, contas e recompensas vão em cascata). Só roda em banco marcado como local.

\set ON_ERROR_STOP 1

BEGIN;

DO $fidelidade$
DECLARE
  v_comum1 uuid := 'c1000000-0000-4000-8000-0000000000c1';
  v_loja uuid;
  v_cli uuid;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;

  SELECT id INTO v_loja FROM public.shops WHERE slug = 'ci-semente-loja-a';
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'a loja A da semente não existe';
  END IF;

  SELECT id INTO v_cli FROM public.clients
   WHERE shop_id = v_loja AND auth_user_id = v_comum1
   ORDER BY created_at LIMIT 1;
  IF v_cli IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
    VALUES (v_loja, 'Cliente Pontos E2E', '11990000001', v_comum1)
    RETURNING id INTO v_cli;
  END IF;

  -- 250 pontos, nível gravado prata: o cartão mostra o nível que o banco grava, e a
  -- recompensa de 500 pontos abaixo mostra a barra dos pontos que faltam
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 250, 1500, 'silver')
  ON CONFLICT DO NOTHING;

  -- recompensa com nome e descrição compridos: a quebra de linha é parte do teste
  INSERT INTO public.loyalty_rewards (shop_id, name, description, cost_points, active)
  VALUES (v_loja,
          'Hidratação capilar profunda com massagem relaxante no couro cabeludo',
          'Válida em qualquer dia da semana, mediante agendamento prévio com o profissional da loja.',
          500, true);
END
$fidelidade$;

COMMIT;
