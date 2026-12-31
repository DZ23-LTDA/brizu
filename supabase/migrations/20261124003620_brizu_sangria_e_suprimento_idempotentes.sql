-- Sangria e suprimento COMUNS também idempotentes (auditoria A2 — bug de dinheiro). O movimento ligado a um lançamento já
-- não duplica: a chave do lançamento o governa (brizu_gravar_lancamento, 20261124003556). A sangria ou o suprimento COMUM,
-- chamado direto da tela do caixa por brizu_movimentar_caixa, não tinha chave nenhuma: um clique duplo, um reenvio ou um
-- retry após resposta perdida lançava o MESMO dinheiro em dobro na gaveta. Agora cada operação leva uma chave
-- (cash_movements.chave), no mesmo padrão: trava a chave, confere se ela já entrou e, se entrou, devolve o movimento que já
-- existe sem gravar de novo. _chave nula — a porta interna do lançamento, que já tem a sua, e qualquer chamador antigo —
-- segue gravando sem deduplicar, como antes.
-- Só muda brizu_movimentar_caixa e acrescenta a coluna; o dinheiro já na gaveta não muda. A assinatura ganha _chave (padrão
-- nulo), então a chamada de 4 argumentos de brizu_gravar_lancamento resolve para esta, com _chave nula.
-- Depois da 20261124003619. Rollback: docs/deploy/rollback/20261124003620-desfaz-sangria-e-suprimento-idempotentes.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- IF NOT EXISTS: o rollback deixa a coluna quando ela já tem valor
ALTER TABLE public.cash_movements ADD COLUMN IF NOT EXISTS chave uuid;
-- uma chave entra uma vez só; o movimento do lançamento (chave nula) fica de fora do índice
CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_chave_idx ON public.cash_movements (chave) WHERE chave IS NOT NULL;
COMMENT ON COLUMN public.cash_movements.chave IS
  'A chave de idempotência da sangria/suprimento comum: repetir o mesmo pedido (clique duplo, reenvio, retry) não lança de novo. Nula no movimento que nasce de um lançamento, cuja chave é a do lançamento. Só o banco grava.';

-- a assinatura ganha _chave (padrão nulo). A chamada de 4 argumentos (brizu_gravar_lancamento e qualquer chamador antigo)
-- resolve para esta, com _chave nula. O corpo é o da 20261124003397 mais a deduplicação pela chave; não houve mudança
-- depois dela (a 3310 e a 3311 vêm antes e a 3397 as recria do zero).
DROP FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text);
CREATE FUNCTION public.brizu_movimentar_caixa(_session_id uuid, _tipo text, _valor_cents integer, _motivo text DEFAULT NULL, _chave uuid DEFAULT NULL) RETURNS jsonb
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
  -- dois cliques: o segundo espera aqui; o pedido que já entrou não lança de novo, mesmo que o caixa já tenha fechado depois.
  -- "Repetida" só quando a chave casa o MESMO caixa e o MESMO conteúdo (tipo e valor): a chave vinda da tela é um
  -- crypto.randomUUID() por pedido, então uma chave reusada com outro conteúdo é uso indevido — aqui ela não casa, segue para
  -- o INSERT e o índice único global em chave a barra (erro, não mascara o movimento de antes nem lança em dobro).
  IF _chave IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('movimento_do_caixa:' || _chave::text, 0));
    SELECT m.id INTO v_id
      FROM public.cash_movements AS m
     WHERE m.chave = _chave AND m.session_id = s.id AND m.kind = _tipo AND m.amount_cents = _valor_cents;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'repetida', true);
    END IF;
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
  INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, reason, created_by, created_at, chave)
  VALUES (s.shop_id, s.id, _tipo, _valor_cents, nullif(btrim(_motivo), ''), auth.uid(), clock_timestamp(), _chave)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text, uuid) IS
  'Sangria ou suprimento num caixa aberto. _chave identifica o pedido: repetir a mesma (clique duplo, reenvio, retry) não lança de novo. Nula = sem deduplicar (a porta interna do lançamento, que já tem a sua). Equipe do caixa (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text, uuid) TO authenticated;

COMMIT;
