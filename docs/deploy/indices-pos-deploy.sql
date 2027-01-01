-- Índices criados DEPOIS do deploy das migrações do Brizu.
-- Rodar no banco de PRODUÇÃO depois de aplicar as migrações e ANTES do
-- pós-voo (docs/deploy/pos-voo-migracoes.sql, passo 2, confere o resultado).
-- Roteiro: pre-voo.md, seção "Depois do deploy".
--
-- Por que fora das migrações: CREATE INDEX normal bloqueia as ESCRITAS na
-- tabela enquanto constrói (a agenda pararia de gravar). CREATE INDEX
-- CONCURRENTLY não bloqueia, mas não pode rodar dentro de transação, e as
-- migrações rodam em transação. Por isso cada comando aqui roda SOZINHO, fora
-- de BEGIN/COMMIT, e SÓ pelo psql com conexão direta:
--   psql -v ON_ERROR_STOP=1 -f docs/deploy/indices-pos-deploy.sql
--   (conexão em PGHOST/PGPORT/PGUSER/PGDATABASE e senha no ~/.pgpass; nunca a
--   URL com senha na linha de comando). Não use -1/--single-transaction.
-- NÃO use o SQL Editor do Supabase para este arquivo: ele roda o que se cola
-- dentro de uma transação, e o comando falha com "CREATE INDEX CONCURRENTLY
-- cannot run inside a transaction block" (o índice não é criado e o passo 2
-- do pós-voo bloqueia).
--
-- Pode rodar de novo sem problema (IF NOT EXISTS). Se um CONCURRENTLY falhar
-- no meio, ele deixa o índice INVÁLIDO e o IF NOT EXISTS passa a pular: o
-- pós-voo (passo 2) acusa; aí rode DROP INDEX CONCURRENTLY IF EXISTS <nome>;
-- e este arquivo de novo.

-- 1) Cartão da agenda (/admin/agenda, migração 20261124001720): a "última
--    visita concluída" do cliente nesta loja. Sem o índice, a consulta anda de
--    trás para frente no índice global de starts_at filtrando por cliente;
--    para um cliente sem visita concluída varre a tabela inteira. EXPLAIN na
--    loja de demonstração espaco-aurora (banco local, ~785 agendamentos):
--    sem o índice 350 buffers e 785 linhas descartadas no pior caso (1,7 ms);
--    com ele 31 buffers, Index Only Scan, 0 linhas descartadas (0,1 ms).
--    Cresce com o total de agendamentos da plataforma.
CREATE INDEX CONCURRENTLY IF NOT EXISTS appt_cliente_loja_concluidos_idx
  ON public.appointments (client_id, shop_id, starts_at DESC)
  WHERE status = 'completed';

-- 2) Pagamentos por método (/admin/financeiro/cartoes, PLANO-BRIZU 2.3h): as
--    comandas FECHADAS da loja no período, lidas por cursor (closed_at, id) em
--    páginas de 1000. Sem o índice, só existe (shop_id, status): cada página
--    lê todas as comandas fechadas da loja e ordena de novo (até 101 páginas).
--    Com ele, cada página é um Index Scan que começa no cursor e para em 1000
--    linhas. Parcial (status = 'closed'): a tela só lê fechadas e o índice não
--    cresce com as abertas. Fora das migrações pelo mesmo motivo do 1): em
--    produção a tabela de comandas já tem dados, e CREATE INDEX sem
--    CONCURRENTLY bloquearia as gravações de comandas (o caixa) enquanto
--    constrói. EXPLAIN com 60.000 comandas numa loja do banco local: ver
--    tests/sql/comandas-indice-cursor.sql.
CREATE INDEX CONCURRENTLY IF NOT EXISTS comandas_loja_fechadas_cursor_idx
  ON public.comandas (shop_id, closed_at, id)
  WHERE status = 'closed';

-- 3) Recebimentos (/admin/financeiro/recebimentos, PLANO-BRIZU 2.3j): as
--    comandas da loja nos últimos 90 dias, de TODOS os status, por cursor
--    (opened_at, id) DECRESCENTE: a lista sem busca lê as 101 mais recentes e
--    a busca percorre a janela em até 20 páginas de 1000. Sem o índice, só
--    existe (shop_id, status): cada página lê todas as comandas da loja e
--    ordena de novo. Com ele, cada página é uma varredura do índice de trás
--    para frente que começa no cursor (opened_at <= cursor) e para em 1000
--    linhas. Sem predicado: a lista mostra abertas, fechadas e canceladas.
--    Fora das migrações pelo mesmo motivo do 2). EXPLAIN com 60.000 comandas
--    numa loja do banco local: ver tests/sql/comandas-indice-abertura.sql.
CREATE INDEX CONCURRENTLY IF NOT EXISTS comandas_loja_abertura_idx
  ON public.comandas (shop_id, opened_at, id);

-- 4) Lista de apagamentos (migração 20261124003437): a rotina de hora em hora
--    procura as mensagens apagadas nos últimos 35 dias. Sem o índice, cada
--    rodada lê a tabela de mensagens inteira. Parcial: quase nenhuma é apagada.
--    Fora das migrações porque o CREATE INDEX normal pararia a entrada de
--    mensagens enquanto constrói.
CREATE INDEX CONCURRENTLY IF NOT EXISTS whatsapp_messages_apagada_em_idx
  ON public.whatsapp_messages (apagada_em)
  WHERE apagada_em IS NOT NULL;

-- 5) Custo de WhatsApp (migração 20261124003741): a soma do mês conta as mensagens de saída de todos os estabelecimentos
--    por data. Fora das migrações pelo mesmo motivo do 4).
CREATE INDEX CONCURRENTLY IF NOT EXISTS whatsapp_messages_saida_created_idx
  ON public.whatsapp_messages (created_at)
  WHERE direction = 'outbound';
