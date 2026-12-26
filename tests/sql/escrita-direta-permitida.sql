-- Teste permanente (auditoria de 25/12, migração 20261124003371): toda tabela de public em que a API (anon ou
-- authenticated) tem privilégio de INSERT, UPDATE ou DELETE tem de estar na lista abaixo, com o motivo. Tabela nova, ou
-- privilégio novo numa tabela da lista, reprova sozinho: ou a tela grava mesmo com a sessão da pessoa (e a linha entra
-- aqui, com a política que confere o papel), ou o privilégio sai.
-- Operações: I = INSERT, U = UPDATE, D = DELETE, contando também o GRANT só de coluna. TRUNCATE nunca é permitido.
-- Privilégio que alguém já tirou não reprova: sai um aviso para a linha ser apagada daqui.
-- Roda numa transação e desfaz tudo.
BEGIN;

CREATE TEMP TABLE permitida (tabela text PRIMARY KEY, operacoes text NOT NULL, motivo text NOT NULL) ON COMMIT DROP;
INSERT INTO permitida VALUES
  -- agenda e expediente
  ('barber_schedule_blocks', 'IUD', 'Agenda: bloqueio de horário (gestão)'),
  ('business_hours', 'IUD', 'horário de funcionamento'),
  ('barber_cancellation_policies', 'IUD', 'Proteção: política de cancelamento'),
  ('no_show_rules', 'IUD', 'Configurações: regras de falta'),
  ('barber_waiting_list', 'IUD', 'cadastro genérico (simple-crud.tsx): fila de espera, equipe'),
  ('appointment_reminders', 'IUD', 'cadastro genérico: lembretes, gestão'),
  -- cadastro do estabelecimento
  ('shops', 'U', 'Configurações e cadastro inicial; colunas e papéis nas migrações 20261124003330 e 20261124003331'),
  ('shop_members', 'D', 'Acessos: a dona principal remove alguém (20261124003370)'),
  ('shop_photos', 'IUD', 'Galeria, gestão (20261124003370)'),
  ('shop_news', 'IUD', 'cadastro genérico: novidades, gestão'),
  ('services', 'IUD', 'Serviços'),
  ('service_categories', 'IUD', 'cadastro genérico: categorias, gestão'),
  ('professionals', 'IUD', 'Profissionais, dona e administração'),
  ('professional_services', 'IUD', 'quem faz cada serviço'),
  ('equipment', 'IUD', 'cadastro genérico: equipamentos, gestão'),
  -- clientes
  ('clients', 'IU', 'ficha do cliente; as colunas protegidas têm gatilho'),
  ('client_groups', 'IUD', 'cadastro genérico: grupos, gestão'),
  ('client_group_members', 'IUD', 'função com o papel de quem chama (20261124001850)'),
  ('brizu_observacoes_da_ficha', 'IUD', 'função com o papel de quem chama (20261124003143)'),
  ('shop_reviews', 'U', 'resposta da gestão à avaliação'),
  -- vendas, caixa e estoque
  ('client_packages', 'U', 'Pacotes: só a coluna status, para cancelar; a venda é por brizu_vender_pacote (20261124003157)'),
  ('service_packages', 'IUD', 'cadastro genérico: catálogo de pacotes, gestão'),
  ('subscription_plans', 'IU', 'cadastro genérico: planos de assinatura, gestão'),
  ('coupons', 'IU', 'cadastro genérico: cupons, gestão; nasce sem uso'),
  ('cash_register_sessions', 'I', 'Caixa: abrir'),
  ('cash_movements', 'I', 'Caixa: sangria e suprimento'),
  ('comanda_items', 'I', 'Comandas: incluir item'),
  ('finance_categories', 'I', 'Financeiro: nova categoria'),
  ('finance_entries', 'I', 'Financeiro: novo lançamento'),
  ('products', 'IU', 'Estoque; só as colunas liberadas'),
  ('suppliers', 'IUD', 'cadastro genérico: fornecedores'),
  -- mensagens
  ('sofia_threads', 'IUD', 'conversas da própria pessoa com a Sofia'),
  ('sofia_messages', 'I', 'mensagens da própria pessoa'),
  ('whatsapp_templates', 'IUD', 'modelos de mensagem'),
  ('whatsapp_auto_replies', 'IUD', 'respostas automáticas'),
  ('whatsapp_campaigns', 'IUD', 'campanhas'),
  -- conta e plataforma
  ('profiles', 'IU', 'o próprio perfil'),
  ('blog_posts', 'IUD', 'blog da plataforma'),
  ('blog_categories', 'IUD', 'blog da plataforma'),
  ('newsletter_subscribers', 'IUD', 'só a plataforma'),
  ('marketplace_imports', 'IUD', 'importador da plataforma'),
  ('subscription_overrides', 'IUD', 'liberação manual de plano, só a plataforma');

CREATE FUNCTION pg_temp.escrita_aberta() RETURNS TABLE(tabela text, operacoes text) LANGUAGE sql AS $f$
  SELECT c.relname::text,
         concat(CASE WHEN bool_or(has_any_column_privilege(r.papel, c.oid, 'INSERT')) THEN 'I' END,
                CASE WHEN bool_or(has_any_column_privilege(r.papel, c.oid, 'UPDATE')) THEN 'U' END,
                CASE WHEN bool_or(has_table_privilege(r.papel, c.oid, 'DELETE')) THEN 'D' END,
                CASE WHEN bool_or(has_table_privilege(r.papel, c.oid, 'TRUNCATE')) THEN 'T' END)
    FROM pg_class AS c CROSS JOIN unnest(ARRAY['anon', 'authenticated']) AS r(papel)
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   GROUP BY c.relname
$f$;
-- o que está aberto e a lista não permite
CREATE FUNCTION pg_temp.reprovadas() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(format('%s (%s; a lista permite %s)', a.tabela, a.operacoes, coalesce(p.operacoes, 'nada')), ', ' ORDER BY a.tabela)
    FROM pg_temp.escrita_aberta() AS a LEFT JOIN permitida AS p USING (tabela)
   WHERE translate(a.operacoes, coalesce(p.operacoes, ''), '') <> ''
$f$;

DO $$
DECLARE v text;
BEGIN
  v := pg_temp.reprovadas();
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: a API grava onde a lista não permite: %. Tire o privilégio ou explique em tests/sql/escrita-direta-permitida.sql', v;
  END IF;
  SELECT string_agg(p.tabela, ', ' ORDER BY p.tabela) INTO v
    FROM permitida AS p LEFT JOIN pg_temp.escrita_aberta() AS a USING (tabela)
   WHERE translate(p.operacoes, coalesce(a.operacoes, ''), '') <> '';
  IF v IS NOT NULL THEN RAISE NOTICE 'a lista permite mais do que o banco dá (atualize a linha): %', v; END IF;
  -- sem RLS, o privilégio vale para todas as linhas
  SELECT string_agg(c.relname, ', ') INTO v
    FROM pg_class AS c JOIN pg_temp.escrita_aberta() AS a ON a.tabela = c.relname
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.operacoes <> '' AND NOT c.relrowsecurity;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: escrita aberta sem RLS: %', v; END IF;
END $$;

-- contraprovas: tabela nova aberta, GRANT de uma coluna só, operação a mais em tabela da lista e TRUNCATE
CREATE TABLE public.prova_escrita_aberta (id int, nota text);
REVOKE ALL ON public.prova_escrita_aberta FROM PUBLIC, anon, authenticated;
DO $$
DECLARE c text; alvo text;
BEGIN
  FOREACH c IN ARRAY ARRAY[
    'GRANT INSERT ON public.prova_escrita_aberta TO authenticated',
    'GRANT UPDATE (nota) ON public.prova_escrita_aberta TO anon',
    'GRANT DELETE ON public.shops TO authenticated',
    'GRANT TRUNCATE ON public.services TO authenticated'] LOOP
    alvo := substring(c FROM 'public\.(\w+)');
    BEGIN
      EXECUTE c;
      IF pg_temp.reprovadas() IS NULL OR pg_temp.reprovadas() NOT LIKE alvo || ' (%' THEN
        RAISE EXCEPTION 'FALHOU: o teste não percebeu: %', c;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  END LOOP;
END $$;

ROLLBACK;
