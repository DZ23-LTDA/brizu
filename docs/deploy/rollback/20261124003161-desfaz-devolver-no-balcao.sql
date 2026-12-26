-- Desfaz 20261124003161 (devolver no balcão). Primeiro o app volta, depois este arquivo.
-- As devoluções lançadas FICAM no livro, como despesa da categoria "Devoluções": o dinheiro saiu. O rastro de quem
-- devolveu e desfez fica em private.brizu_devolucoes_de_balcao enquanto houver linhas.
-- Com linhas no rastro, a trava da venda também fica: sem ela, tirar a venda levaria a saída junto (003156).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_sofia_devolvido(uuid, timestamp with time zone);
DROP FUNCTION IF EXISTS public.brizu_devolucoes_da_comanda(uuid);
DROP FUNCTION IF EXISTS public.brizu_desfazer_devolucao(uuid);
DROP FUNCTION IF EXISTS public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid);
DROP FUNCTION IF EXISTS private.brizu_devolver_da_receita(uuid, integer, text, text, uuid);
DROP FUNCTION IF EXISTS private.brizu_por_que_nao_desfaz(uuid);
DROP FUNCTION IF EXISTS private.brizu_devolvivel_no_balcao(uuid);

DO $volta$
BEGIN
  -- com linhas, a tabela e a trava da venda ficam, e o motivo continua sumindo quando a ficha é anonimizada. Travada
  -- antes da pergunta: uma devolução em andamento ou já aparece aqui ou falha sem a tabela
  LOCK TABLE private.brizu_devolucoes_de_balcao IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_devolucoes_de_balcao) THEN
    DROP TRIGGER IF EXISTS brizu_a_receita_devolvida_nao_sai ON public.finance_entries;
    DROP TRIGGER IF EXISTS brizu_a_receita_devolvida_nao_muda ON public.finance_entries;
    DROP FUNCTION IF EXISTS private.brizu_receita_devolvida_nao_muda();
    DROP TRIGGER brizu_motivo_da_devolucao_some ON public.clients;
    DROP FUNCTION private.brizu_motivo_da_devolucao_some();
    DROP TABLE private.brizu_devolucoes_de_balcao;
  END IF;
  -- com rastro do motivo novo, a regra antiga vale só para as linhas que vierem
  ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT IF EXISTS brizu_historico_do_livro_motivo_check;
  ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check
    CHECK (motivo IN ('comanda_assumiu', 'desconto_total', 'comanda_refez_devolucao', 'receita_saiu',
                      'devolucao_desfeita', 'retido_desfeito', 'retido_corrigido')) NOT VALID;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_historico_do_livro WHERE motivo = 'devolucao_de_balcao_desfeita') THEN
    ALTER TABLE public.brizu_historico_do_livro VALIDATE CONSTRAINT brizu_historico_do_livro_motivo_check;
  END IF;
END;
$volta$;

COMMIT;
