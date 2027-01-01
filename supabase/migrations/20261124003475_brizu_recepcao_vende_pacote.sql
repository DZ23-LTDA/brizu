-- A recepção vende pacote pelo preço do catálogo (item 1.215). Reverte a decisão de 24/12 (R59 item 13).
--  1. shops.recepcao_vende_pacote liga e desliga, ligada de fábrica. Só a dona e a sócia mudam, por
--     brizu_definir_recepcao_vende_pacote (a coluna não entra no UPDATE da API: 20261124003331).
--  2. brizu_vender_pacote aceita a recepção. Ela manda o preço que a tela mostrou: diferente do catálogo recusa, então nem
--     muda o preço nem cobra outro valor se a gestão mexeu no meio. Pacote de preço zero é cortesia, só da gestão.
--     Quantidade e validade já saíam do catálogo. Caixa aberto, pedido único e plano em dia valem igual para todos.
--  3. brizu_venda_de_pacotes entrega à tela o catálogo e o que a pessoa pode fazer: a recepção não lê service_packages.
-- Cancelar pacote não muda: continua fora do alcance da recepção.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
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

ALTER TABLE public.shops ADD COLUMN recepcao_vende_pacote boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.shops.recepcao_vende_pacote IS
  'A recepção vende pacote, pelo preço do catálogo. Só muda por brizu_definir_recepcao_vende_pacote (dona e sócia).';

SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  v_preco integer;
',
  '  v_preco integer;
  v_recepcao boolean;
  v_chave boolean;
');
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  'IF v_uid IS NULL OR public.is_shop_manager(_shop_id, v_uid) IS NOT TRUE THEN',
  'IF v_uid IS NULL OR public.is_shop_staff(_shop_id, v_uid) IS NOT TRUE THEN');
-- depois da repetição do pedido: se a chave for desligada entre dois cliques, a venda que já entrou ainda é dita
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
',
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
');
SELECT pg_temp.trocar(
  'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '  v_preco := coalesce(_price_paid_cents, v_pkg.price_cents, 0);
',
  '  IF v_recepcao AND (coalesce(v_pkg.price_cents, 0) <= 0 OR _price_paid_cents IS DISTINCT FROM v_pkg.price_cents) THEN
    RETURN QUERY SELECT false,
                        CASE WHEN coalesce(v_pkg.price_cents, 0) <= 0 THEN ''cortesia_so_da_gestao'' ELSE ''preco_so_da_gestao'' END,
                        NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;
  v_preco := coalesce(_price_paid_cents, v_pkg.price_cents, 0);
');
COMMENT ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) IS
  'Vende um pacote e lança a receita na mesma transação (forma de pagamento, quem vendeu, dia da loja; em dinheiro, só com caixa aberto). A gestão (is_shop_manager), a qualquer preço; a recepção, com shops.recepcao_vende_pacote ligada, só pelo preço do catálogo e nunca cortesia. O mesmo _pedido_id devolve a venda já feita.';

CREATE FUNCTION public.brizu_venda_de_pacotes(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_gestao boolean;
  v_chave boolean;
BEGIN
  IF v_uid IS NULL OR public.is_shop_staff(_shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_gestao := public.is_shop_manager(_shop_id, v_uid) IS TRUE;
  SELECT s.recepcao_vende_pacote INTO STRICT v_chave FROM public.shops AS s WHERE s.id = _shop_id;
  RETURN jsonb_build_object(
    'recepcao_vende', v_chave,
    'pode_mudar', public.brizu_dona_da_loja(_shop_id, v_uid) IS TRUE,
    'pode_vender', v_gestao OR v_chave,
    'preco_livre', v_gestao,
    -- o que saiu do catálogo só vem se já foi vendido: a tela precisa do nome e dos serviços dele
    'pacotes', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', sp.id, 'name', sp.name, 'price_cents', coalesce(sp.price_cents, 0), 'validity_days', sp.validity_days,
               'total_sessions', sp.total_sessions, 'service_ids', coalesce(to_jsonb(sp.service_ids), '[]'::jsonb),
               'a_venda', sp.active IS TRUE AND (v_gestao OR (v_chave AND coalesce(sp.price_cents, 0) > 0)))
             ORDER BY sp.name, sp.id), '[]'::jsonb)
        FROM public.service_packages AS sp
       WHERE sp.shop_id = _shop_id
         AND (v_gestao OR sp.active IS TRUE
              OR EXISTS (SELECT 1 FROM public.client_packages AS cp WHERE cp.package_id = sp.id AND cp.shop_id = _shop_id))));
END;
$$;
COMMENT ON FUNCTION public.brizu_venda_de_pacotes(uuid) IS
  'Catálogo de pacotes e o que quem pede pode fazer na tela Pacotes vendidos. Gestão e recepção; os outros recebem 42501.';
REVOKE ALL ON FUNCTION public.brizu_venda_de_pacotes(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_venda_de_pacotes(uuid) TO authenticated;

CREATE FUNCTION public.brizu_definir_recepcao_vende_pacote(_shop_id uuid, _ligada boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ligada IS NULL THEN
    RAISE EXCEPTION 'pacotes: escolha ligada ou desligada' USING ERRCODE = '22023';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE public.shops AS s SET recepcao_vende_pacote = _ligada
   WHERE s.id = _shop_id AND s.recepcao_vende_pacote <> _ligada;
  RETURN _ligada;
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_recepcao_vende_pacote(uuid, boolean) IS
  'Liga ou desliga a venda de pacote pela recepção. Só a dona e a sócia (42501).';
REVOKE ALL ON FUNCTION public.brizu_definir_recepcao_vende_pacote(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_recepcao_vende_pacote(uuid, boolean) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
