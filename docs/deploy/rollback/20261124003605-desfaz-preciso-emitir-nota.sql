-- Rollback da 20261124003605 ("Preciso emitir nota?" e o profissional parceiro). Volte o app ANTES.
-- ATENÇÃO: as respostas se perdem, e o estabelecimento com profissional parceiro volta a poder pedir nota pela comanda.
-- A nota que esperava a resposta sai. Copie private.brizu_nota_respostas antes e regere a ACL do corte depois. Não rode com a emissão de verdade ligada.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $producao$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.ambiente <> 'homologacao') THEN
    RAISE EXCEPTION 'Há emissão de verdade ligada: sem esta trava, quem tem parceiro emitiria a nota errada. Nada mudou';
  END IF;
END $producao$;

DO $conta$
DECLARE
  v_antes text := pg_get_functiondef('private.brizu_nota_conta(uuid)'::regprocedure);
  v_parceiro constant text :=
    E'\n    WHEN EXISTS (SELECT 1 FROM private.brizu_nota_respostas r WHERE r.shop_id = c.shop_id AND r.parceiro) THEN ''parceiro''';
  v_responda constant text :=
    E'\n    WHEN private.brizu_falta_parceiro(c.shop_id) THEN ''responda_parceiro''';
BEGIN
  IF position(v_parceiro IN v_antes) = 0 OR position(v_responda IN v_antes) = 0 THEN
    RAISE EXCEPTION 'private.brizu_nota_conta() mudou de forma: tire as duas recusas do parceiro à mão';
  END IF;
  EXECUTE replace(replace(v_antes, v_parceiro, ''), v_responda, '');
END $conta$;

DO $fila$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_notas_reservar(integer)'::regprocedure);
  v_espera constant text :=
    E'\n       AND (n.estado <> ''na_fila'' OR n.id_no_emissor IS NOT NULL OR NOT private.brizu_falta_parceiro(n.shop_id))';
BEGIN
  IF position(v_espera IN v_antes) = 0 THEN
    RAISE EXCEPTION 'public.brizu_notas_reservar() mudou de forma: tire a espera da resposta à mão';
  END IF;
  EXECUTE replace(v_antes, v_espera, '');
END $fila$;

-- a da 20261124003601, como era
CREATE OR REPLACE FUNCTION private.brizu_nota_ainda_vale(_comanda_id uuid, _valor_centavos integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE WHEN q.recusa IS NULL THEN q.valor_centavos = _valor_centavos
              ELSE q.recusa IN ('suspensa', 'falta_configurar') END
    FROM private.brizu_nota_conta(_comanda_id) q;
$$;

DROP TRIGGER brizu_producao_exige_resposta ON private.brizu_emissor_da_loja;
DROP FUNCTION private.brizu_producao_exige_resposta();
DROP FUNCTION public.brizu_nota_resposta_gravar(uuid, uuid, text, boolean);
DROP FUNCTION public.brizu_nota_resposta_ver(uuid, uuid);
DROP FUNCTION private.brizu_falta_parceiro(uuid);
DROP TABLE private.brizu_nota_respostas;

NOTIFY pgrst, 'reload schema';
COMMIT;
