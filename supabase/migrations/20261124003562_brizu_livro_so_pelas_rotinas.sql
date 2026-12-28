-- O navegador deixa de gravar direto no livro (item 1.292, segunda parte).
-- A tela nova lança por brizu_lancar (20261124003556), que confere dia, forma e caixa e deixa o lançamento corrigível. A porta antiga,
-- o INSERT direto em finance_entries, só servia à tela de antes. App e migração na mesma janela, com o app parado: na tela antiga, "Lançar"
-- falharia até recarregar.
-- Perde o INSERT direto: a dona e a sócia, que seguem lançando pela rotina, e o super_admin: a plataforma não lança
-- no financeiro de ninguém. Prova: tests/sql/livro-so-pelas-rotinas.sql.
-- Rollback: docs/deploy/rollback/20261124003562-desfaz-livro-so-pelas-rotinas.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.finance_entries FROM PUBLIC, anon, authenticated;
DROP POLICY "finance entries: primary owner insert" ON public.finance_entries;

COMMIT;
