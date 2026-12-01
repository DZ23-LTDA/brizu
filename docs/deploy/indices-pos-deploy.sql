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
