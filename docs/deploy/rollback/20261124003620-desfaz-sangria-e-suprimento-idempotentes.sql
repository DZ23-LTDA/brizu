-- Desfaz 20261124003620 (sangria e suprimento comuns idempotentes). Com o app parado, na mesma janela em que ele volta.
-- Volta tudo ao estado EXATO de antes da 003620 (a prova de reversão exige ida→volta→reaplica idêntico):
--   * brizu_movimentar_caixa volta à assinatura de 4 argumentos da 20261124003397 (sem _chave), com o COMMENT da 003372;
--   * a coluna cash_movements.chave, o índice único e o COMMENT da coluna são REMOVIDOS.
-- O dinheiro não muda: os movimentos ficam na gaveta (só as chaves de idempotência, que não têm dado monetário, somem).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- IF EXISTS: se este rollback rodar numa base onde a 20261124003620 não chegou (ou já foi revertida), não aborta no meio
DROP FUNCTION IF EXISTS public.brizu_movimentar_caixa(uuid, text, integer, text, uuid);
CREATE FUNCTION public.brizu_movimentar_caixa(_session_id uuid, _tipo text, _valor_cents integer, _motivo text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public.cash_register_sessions%ROWTYPE;
  v_id uuid;
BEGIN
  -- a mesma trava do fechamento: quem chega depois dele vê a sessão fechada
  SELECT c.* INTO s FROM public.cash_register_sessions AS c WHERE c.id = _session_id FOR UPDATE;
  -- sessão que não existe e sessão de outra loja respondem igual
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_staff(s.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(s.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  IF _tipo IS NULL OR _tipo NOT IN ('sangria', 'suprimento') OR _valor_cents IS NULL OR _valor_cents <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF length(_motivo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;
  INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, reason, created_by, created_at)
  VALUES (s.shop_id, s.id, _tipo, _valor_cents, nullif(btrim(_motivo), ''), auth.uid(), clock_timestamp())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
-- o COMMENT que a 003372 pôs e a 003397 (CREATE OR REPLACE) preservou: o DROP da 003620 o levou junto com a função de 4 args
COMMENT ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) IS
  'Sangria ou suprimento na sessão de caixa ABERTA, em nome de quem pede, agora. A loja vem da sessão. Equipe (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) TO authenticated;

-- remove a coluna, o índice único e o COMMENT da coluna (DROP COLUMN leva o COMMENT junto): volta ao esquema de antes da 003620
DROP INDEX IF EXISTS public.cash_movements_chave_idx;
ALTER TABLE public.cash_movements DROP COLUMN IF EXISTS chave;

COMMIT;
