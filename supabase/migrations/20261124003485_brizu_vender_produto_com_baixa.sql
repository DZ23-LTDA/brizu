-- 20261124003485: vender produto do estoque na comanda, com baixa (PLANO-BRIZU, item 1.226, primeira parte)
--
-- Antes: a tela da comanda só incluía o avulso, digitado à mão, e fechar a comanda não mexia no estoque.
--
-- Agora:
--   - fechar a comanda dá baixa em cada produto do cadastro que está nela, na mesma transação, uma saída por produto;
--   - estoque menor que a venda NÃO impede o fechamento: sai o que há, o estoque para em zero e a diferença fica guardada
--     para a gestão conferir em Produtos / Estoque;
--   - item avulso continua sem estoque, e cancelar comanda aberta não mexe em nada.
--
-- Nada retroativo: comanda já fechada não baixa. A comissão sobre a venda é a segunda parte.
-- Desfazer: docs/deploy/rollback/20261124003485-desfaz-vender-produto-com-baixa.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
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

-- IF NOT EXISTS: o arquivo que desfaz guarda a tabela quando ainda há venda por conferir
CREATE TABLE IF NOT EXISTS private.brizu_vendas_sem_estoque (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  comanda_id uuid NOT NULL REFERENCES public.comandas (id) ON DELETE CASCADE,
  -- o produto pode ser excluído do cadastro antes de a gestão conferir: o nome e a unidade da venda ficam aqui
  product_id uuid REFERENCES public.products (id) ON DELETE SET NULL,
  produto text NOT NULL,
  unidade text NOT NULL,
  vendido numeric(14,3) NOT NULL CHECK (vendido > 0),
  baixado numeric(14,3) NOT NULL CHECK (baixado >= 0 AND baixado < vendido),
  criada_em timestamp with time zone NOT NULL DEFAULT now(),
  conferida_em timestamp with time zone,
  conferida_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  UNIQUE (comanda_id, product_id)
);
CREATE INDEX IF NOT EXISTS brizu_vendas_sem_estoque_a_conferir_idx ON private.brizu_vendas_sem_estoque (shop_id, id DESC) WHERE conferida_em IS NULL;
CREATE INDEX IF NOT EXISTS brizu_vendas_sem_estoque_produto_idx ON private.brizu_vendas_sem_estoque (product_id);
CREATE INDEX IF NOT EXISTS brizu_vendas_sem_estoque_conferida_por_idx ON private.brizu_vendas_sem_estoque (conferida_por);
ALTER TABLE private.brizu_vendas_sem_estoque ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_vendas_sem_estoque FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_vendas_sem_estoque IS
  'Produto vendido na comanda além do que o estoque tinha: quanto saiu do cadastro e quanto foi vendido. A gestão confere e a linha sai da lista. Sem dado do cliente. Só as funções do banco leem e gravam.';

-- NÃO confere papel: quem chama já conferiu, e já segura a comanda
CREATE FUNCTION private.brizu_baixar_produtos_da_comanda(_shop_id uuid, _comanda_id uuid, _quem uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  r record;
  p record;
  v_sai numeric;
BEGIN
  -- sempre na mesma ordem: duas comandas com os mesmos produtos não se travam
  FOR r IN
    SELECT i.product_id, sum(i.quantity)::numeric AS vendido
      FROM public.comanda_items AS i
     WHERE i.comanda_id = _comanda_id AND i.shop_id = _shop_id AND i.product_id IS NOT NULL
     GROUP BY i.product_id ORDER BY i.product_id
  LOOP
    SELECT x.stock_qty, x.name, x.unit INTO p FROM public.products AS x
     WHERE x.id = r.product_id AND x.shop_id = _shop_id FOR UPDATE;
    -- a inclusão já recusa produto de outro estabelecimento (20261124003372): se um passar por outro caminho, não some calado
    IF NOT FOUND THEN
      RAISE EXCEPTION 'produto_de_outra_loja' USING ERRCODE = '23503';
    END IF;
    v_sai := least(r.vendido, greatest(p.stock_qty, 0));
    IF v_sai > 0 THEN
      INSERT INTO public.stock_movements (shop_id, product_id, kind, quantity, reason, comanda_id, created_by)
      VALUES (_shop_id, r.product_id, 'out', v_sai, 'Venda na comanda ' || left(_comanda_id::text, 8), _comanda_id, _quem);
    END IF;
    IF v_sai < r.vendido THEN
      INSERT INTO private.brizu_vendas_sem_estoque (shop_id, comanda_id, product_id, produto, unidade, vendido, baixado)
      VALUES (_shop_id, _comanda_id, r.product_id, p.name, p.unit, r.vendido, v_sai);
    END IF;
  END LOOP;
END;
$$;
COMMENT ON FUNCTION private.brizu_baixar_produtos_da_comanda(uuid, uuid, uuid) IS
  'Baixa do estoque o que a comanda vendeu, sem passar de zero; o que faltou vai para private.brizu_vendas_sem_estoque. NÃO confere papel: quem chama confere e já segura a comanda.';
REVOKE ALL ON FUNCTION private.brizu_baixar_produtos_da_comanda(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- por último, depois do caixa: a ordem das travas é atendimento, comanda, caixa e produto
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  RETURN QUERY
    SELECT true, v_total, v_discount,$de$,
$para$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);

  RETURN QUERY
    SELECT true, v_total, v_discount,$para$);

CREATE FUNCTION public.brizu_vendas_sem_estoque(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF public.can_manage_inventory(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM private.brizu_vendas_sem_estoque AS v WHERE v.shop_id = _shop_id AND v.conferida_em IS NULL),
    'vendas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', x.id, 'comanda_id', x.comanda_id, 'produto', x.produto, 'unidade', x.unidade,
                                          'vendido', x.vendido, 'baixado', x.baixado, 'em', x.criada_em) ORDER BY x.id DESC)
        FROM (SELECT v.* FROM private.brizu_vendas_sem_estoque AS v
               WHERE v.shop_id = _shop_id AND v.conferida_em IS NULL ORDER BY v.id DESC LIMIT 50) AS x), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_vendas_sem_estoque(uuid) IS
  'Vendas na comanda maiores que o estoque, ainda não conferidas: o total e as 50 mais novas. Só quem gerencia o estoque (can_manage_inventory).';
REVOKE ALL ON FUNCTION public.brizu_vendas_sem_estoque(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_vendas_sem_estoque(uuid) TO authenticated;

CREATE FUNCTION public.brizu_conferir_venda_sem_estoque(_id bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT v.shop_id INTO v_loja FROM private.brizu_vendas_sem_estoque AS v WHERE v.id = _id;
  -- linha que não existe e linha de outro estabelecimento respondem igual
  IF v_loja IS NULL OR public.can_manage_inventory(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE private.brizu_vendas_sem_estoque AS v SET conferida_em = now(), conferida_por = auth.uid()
   WHERE v.id = _id AND v.conferida_em IS NULL;
END;
$$;
COMMENT ON FUNCTION public.brizu_conferir_venda_sem_estoque(bigint) IS
  'Tira da lista uma venda maior que o estoque, com quem conferiu e quando. Não mexe no estoque. Só quem gerencia o estoque.';
REVOKE ALL ON FUNCTION public.brizu_conferir_venda_sem_estoque(bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conferir_venda_sem_estoque(bigint) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
