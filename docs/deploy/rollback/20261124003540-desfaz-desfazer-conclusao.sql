-- Desfaz 20261124003540. Primeiro o app. Rode ANTES do da 20261124003532. Depois, regere a ACL do corte.
-- O que já foi desfeito continua desfeito: receita, pontos, estoque e histórico não mudam.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_desfazer_conclusao(uuid, text);
DROP FUNCTION public.brizu_ver_desfazer_conclusao(uuid);
DROP FUNCTION private.brizu_recusa_de_desfazer(text, boolean);
DROP FUNCTION private.brizu_por_que_nao_desfaz_conclusao(uuid);
DROP FUNCTION private.brizu_pontos_do_atendimento(uuid);
DROP FUNCTION private.brizu_concluido_em(uuid);

-- o rastro do livro não se apaga: havendo linha com o motivo novo, a regra antiga vale só para as próximas
DO $regra$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(oid) FROM pg_constraint
                    WHERE conname = 'brizu_historico_do_livro_motivo_check' AND conrelid = 'public.brizu_historico_do_livro'::regclass);
  v_sem_marca text := replace(v_regra, ' NOT VALID', '');
  v_antiga text := replace(v_sem_marca, '''conclusao_desfeita''::text, ', '');
BEGIN
  IF v_regra IS NULL OR v_antiga = v_sem_marca THEN
    RAISE EXCEPTION '3540: a regra dos motivos do livro não é a esperada: %', v_regra;
  END IF;
  ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
  EXECUTE 'ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check ' || v_antiga
          || CASE WHEN EXISTS (SELECT 1 FROM public.brizu_historico_do_livro WHERE motivo = 'conclusao_desfeita') THEN ' NOT VALID' ELSE '' END;
END $regra$;

COMMIT;
