-- Desfaz 20261124003485 (vender produto com baixa). Primeiro o app volta, depois este arquivo, ANTES do da 20261124003483.
-- Depois, regere a ACL do corte: o roteiro atual cita as funções que saem daqui.
-- As saídas já lançadas ficam no histórico do estoque: foram vendas de verdade. A tabela do que faltou só sai se não
-- houver venda por conferir; havendo, fica fechada, com os dados, e a migração a reaproveita se for aplicada de novo.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: o arquivo para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);

$de$, '');

DROP FUNCTION public.brizu_conferir_venda_sem_estoque(bigint);
DROP FUNCTION public.brizu_vendas_sem_estoque(uuid);
DROP FUNCTION private.brizu_baixar_produtos_da_comanda(uuid, uuid, uuid);
DO $$
DECLARE v_pendentes bigint;
BEGIN
  SELECT count(*) INTO v_pendentes FROM private.brizu_vendas_sem_estoque WHERE conferida_em IS NULL;
  IF v_pendentes = 0 THEN
    DROP TABLE private.brizu_vendas_sem_estoque;
  ELSE
    RAISE NOTICE 'private.brizu_vendas_sem_estoque fica: % venda(s) por conferir', v_pendentes;
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
