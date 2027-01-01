-- Rollback da 20261124002420 (troca de telefone da conta leva o número às fichas).
-- Ordem: primeiro o app (tela e hook da troca, fatias 2 e 3), depois este SQL.
-- O que volta:
--   * a troca provada deixa de mexer nas fichas (gatilho e funções saem);
--   * a rotina de cadastro volta a ser a da 20261124002130 (sem o reprocesso
--     das trocas) e a tabela de pendências sai. As pendências abertas são
--     listadas no aviso (conta e quantas, sem telefone) antes de sair: a conta
--     segue com o número novo e as fichas dela que faltavam ficam com o antigo,
--     para a equipe ajustar pela lista.
-- O que fica de propósito: o motivo 'troca_conflito' continua aceito na
-- conciliação e os pares dele não mudam. Convertê-los em 'duplicada' mentiria
-- (as duas fichas do par têm números DIFERENTES) e reescreveria decisões já
-- resolvidas (achado do DeepSeek, rodada 3).
-- O que NÃO volta: o telefone das fichas que já mudaram fica com o número
-- novo — é o número que a conta provou com o código; não há "antes" a devolver
-- sem desfazer a prova do titular.
BEGIN;

DROP TRIGGER IF EXISTS dz23_identity_verified_zz_fichas ON auth.users;

-- a rotina de cadastro da 20261124002130, sem o reprocesso das trocas
CREATE OR REPLACE FUNCTION private.brizu_cadastro_religar_pendentes(_limite integer DEFAULT 200)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lista jsonb;
  _p record;
  _total integer := 0;
BEGIN
  BEGIN
    _total := _total + private.brizu_cadastro_reprocessar_desarme();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'brizu_cadastro: rotina não conseguiu reprocessar os desarmes que falharam (%)', SQLSTATE;
  END;
  -- a lista é fixada antes do laço (o laço atualiza a própria fila)
  SELECT coalesce(jsonb_agg(jsonb_build_object('u', q.user_id, 'c', q.canal)), '[]'::jsonb) INTO _lista
    FROM (SELECT p.user_id, p.canal FROM private.brizu_cadastro_ligacao_pendente AS p
           WHERE p.desistiu_em IS NULL AND p.tentativas < 50
           ORDER BY p.atualizado_em, p.user_id, p.canal
           LIMIT greatest(coalesce(_limite, 200), 1)) AS q;
  FOR _p IN SELECT (e ->> 'u')::uuid AS user_id, e ->> 'c' AS canal FROM jsonb_array_elements(_lista) AS e
  LOOP
    -- cada pendência isolada: um erro numa não impede as outras da rodada
    BEGIN
      _total := _total + private.brizu_cadastro_ligar(_p.user_id, _p.canal);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: rotina não conseguiu tratar a pendência (%) da conta % (%)', _p.canal, _p.user_id, SQLSTATE;
    END;
  END LOOP;
  RETURN _total;
END;
$$;
ALTER FUNCTION private.brizu_cadastro_religar_pendentes(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_cadastro_religar_pendentes(integer) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  _p record;
  _total integer := 0;
BEGIN
  IF to_regclass('private.brizu_troca_fichas_pendente') IS NOT NULL THEN
    -- a lista para a equipe: só a conta e quantas pendências (sem telefone)
    FOR _p IN EXECUTE 'SELECT user_id, count(*) AS n FROM private.brizu_troca_fichas_pendente GROUP BY user_id ORDER BY user_id'
    LOOP
      -- WARNING: vai para o log do servidor também (o NOTICE pode se perder)
      RAISE WARNING 'rollback 2420: conta % com % troca(s) pendente(s): conferir as fichas dela', _p.user_id, _p.n;
      _total := _total + _p.n;
    END LOOP;
  END IF;
  RAISE NOTICE 'rollback 2420: % troca(s) pendente(s) descartada(s); pares troca_conflito mantidos', _total;
END;
$$;

DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_nas_fichas();
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_numero_cru(uuid);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_reprocessar(integer);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_aplicar(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_aplicar(uuid, text);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_numero_da_conta(uuid);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_prazo(timestamptz);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_pendurar(uuid, text, text);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_outra(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS private.brizu_troca_de_telefone_conciliar(uuid, uuid, uuid);
DROP TABLE IF EXISTS private.brizu_troca_fichas_pendente;

COMMIT;
