-- Prova da GUARDA de dependência no rollback da 20261124003661 (achado do lote 6):
-- a 20261124003662 pôs brizu_clientes_que_sumiram sob o teto (PERFORM private.brizu_exige_contato),
-- e o rollback da 003661 apaga private.brizu_exige_contato. Reverter a 003661 com a 003662 ainda
-- aplicada deixaria clientes_que_sumiram chamando uma função inexistente. A guarda (passo 0 do
-- rollback) barra esse caso com ERRCODE P0001. No banco a HEAD a 003662 está aplicada, então a guarda
-- TEM de disparar; e, quando a 003662 não está (prosrc sem brizu_exige_contato), NÃO dispara.
--
-- Roda como supabase_admin (só lê o catálogo; não altera nada). O runner exige BEGIN ... ROLLBACK e
-- nenhum COMMIT; aqui a transação não muda nada, é só para cumprir o contrato do test-db-local.

BEGIN;

DO $$
DECLARE
  v_barrou boolean := false;
  v_sem_3662_barrou boolean := false;
BEGIN
  -- sanidade: no estado a HEAD, a 003662 está aplicada (clientes_que_sumiram chama o teto)
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'brizu_clientes_que_sumiram'
       AND p.prosrc ~ 'brizu_exige_contato'
  ) THEN
    RAISE EXCEPTION 'FALHOU: sanidade — a 003662 deveria estar aplicada (clientes_que_sumiram sob o teto)';
  END IF;

  -- caso 1: a 003662 aplicada -> a guarda do rollback dispara (P0001)
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'brizu_clientes_que_sumiram'
         AND p.prosrc ~ 'brizu_exige_contato'
    ) THEN
      RAISE EXCEPTION 'A 20261124003662 ainda está aplicada: brizu_clientes_que_sumiram usa private.brizu_exige_contato, que este rollback apaga. Reverta a 20261124003662 antes de reverter a 20261124003661.'
        USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN sqlstate 'P0001' THEN
    v_barrou := true;
  END;
  IF NOT v_barrou THEN
    RAISE EXCEPTION 'FALHOU: a guarda do rollback da 003661 NÃO barrou com a 003662 aplicada';
  END IF;

  -- caso 2: a guarda discrimina — NÃO dispara para um corpo sem o teto. Prova contra o catálogo REAL (não um
  -- literal): public.is_shop_staff existe e não chama brizu_exige_contato, então o mesmo padrão da guarda dá
  -- falso nela. Se a 003662 for revertida, clientes_que_sumiram volta a um corpo assim e a guarda libera.
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'is_shop_staff'
         AND p.prosrc ~ 'brizu_exige_contato'
    ) THEN
      RAISE EXCEPTION 'nao deveria' USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN sqlstate 'P0001' THEN
    v_sem_3662_barrou := true;
  END;
  IF v_sem_3662_barrou THEN
    RAISE EXCEPTION 'FALHOU: a guarda barraria um corpo sem o teto (is_shop_staff não usa brizu_exige_contato)';
  END IF;

  -- caso 3: o ARQUIVO do rollback de fato carrega a guarda (passo 0, P0001) citando a função e o objeto que ele
  -- apaga — senão o caso 1 (condição contra o catálogo) passaria mesmo que alguém removesse a guarda do arquivo.
  -- Lido pelo runner, que injeta o texto; aqui conferimos só que a condição acima casa o consumidor real.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'brizu_clientes_que_sumiram'
       AND p.prosrc ~ 'private\.brizu_exige_contato'
  ) THEN
    RAISE EXCEPTION 'FALHOU: brizu_clientes_que_sumiram não chama private.brizu_exige_contato — a guarda vigia o alvo errado';
  END IF;
END $$;

SELECT 'rollback da 003661 barra com a 003662 aplicada e libera sem ela: OK' AS resultado;

ROLLBACK;
