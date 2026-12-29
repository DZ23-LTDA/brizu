-- Desfaz 20261124003475. Primeiro o app: Pacotes vendidos lê brizu_venda_de_pacotes. Vender pacote volta a ser só da gestão e a
-- escolha de cada estabelecimento se perde. Os pacotes que a recepção vendeu ficam, com a receita e quem vendeu.
-- Depois, regere a ACL do corte: o roteiro atual cita a função que sai daqui.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3475: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  IF v_recepcao AND (coalesce(v_pkg.price_cents, 0) <= 0 OR _price_paid_cents IS DISTINCT FROM v_pkg.price_cents) THEN
    RETURN QUERY SELECT false,
                        CASE WHEN coalesce(v_pkg.price_cents, 0) <= 0 THEN ''cortesia_so_da_gestao'' ELSE ''preco_so_da_gestao'' END,
                        NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;
  v_preco := coalesce(_price_paid_cents, v_pkg.price_cents, 0);
',
  '  v_preco := coalesce(_price_paid_cents, v_pkg.price_cents, 0);
');
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  v_recepcao := public.is_shop_manager(_shop_id, v_uid) IS NOT TRUE;
  IF v_recepcao THEN
    -- a dona que desliga agora espera esta venda; a venda que vier depois já encontra desligado
    SELECT s.recepcao_vende_pacote INTO v_chave FROM public.shops AS s WHERE s.id = _shop_id FOR SHARE;
    IF v_chave IS NOT TRUE THEN
      RETURN QUERY SELECT false, ''recepcao_nao_vende''::text, NULL::uuid, NULL::uuid, false, false;
      RETURN;
    END IF;
  END IF;

  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
',
  '  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
');
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  'IF v_uid IS NULL OR public.is_shop_staff(_shop_id, v_uid) IS NOT TRUE THEN',
  'IF v_uid IS NULL OR public.is_shop_manager(_shop_id, v_uid) IS NOT TRUE THEN');
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  v_preco integer;
  v_recepcao boolean;
  v_chave boolean;
',
  '  v_preco integer;
');
COMMENT ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) IS
  'Vende um pacote e lança a receita na mesma transação (forma de pagamento, quem vendeu, dia da loja; em dinheiro, só com caixa aberto). Só a gestão (is_shop_manager). O mesmo _pedido_id devolve a venda já feita.';

DROP FUNCTION public.brizu_definir_recepcao_vende_pacote(uuid, boolean);
DROP FUNCTION public.brizu_venda_de_pacotes(uuid);
ALTER TABLE public.shops DROP COLUMN recepcao_vende_pacote;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
