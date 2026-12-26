-- A venda do pacote e a receita dela numa transação só (public.brizu_vender_pacote).
--
-- Defeito: purchaseClientPackage (src/lib/financeiro/packages.functions.ts) gravava o
-- pacote vendido e DEPOIS, "best-effort", a receita no livro, pela sessão de quem
-- vende. O INSERT em finance_entries ia sem created_by e a política só deixa a dona
-- primária lançar: para a gerência a receita nunca entrava (a venda ficava, o caixa
-- não batia, e só um log registrava). Mesmo para a dona, cair entre os dois INSERTs
-- deixava pacote vendido sem receita, e dois cliques vendiam dois pacotes.
--
-- 1) public.brizu_vender_pacote: quem vende é a gestão (is_shop_manager: dona,
--    owner, admin, manager), a mesma régua da antiga política "ClientPkg: gestao vende"
--    (20261124003125). Loja em modo leitura não vende. Grava o pacote e, com preço
--    acima de zero, UMA receita (categoria Pacotes) com a forma de pagamento, quem
--    vendeu (auth.uid()) e o dia no fuso da loja (private.brizu_dia_da_loja, da
--    20261124003148). Em dinheiro, exige a sessão de caixa aberta e liga a receita a
--    ela (o fechamento soma o dinheiro da sessão); sem caixa aberto, recusa.
-- 2) Dois cliques: o app manda um _pedido_id por venda; o mesmo pedido devolve a
--    venda já feita (client_packages_um_por_pedido), sem vender de novo.
-- 3) Uma receita por pacote vendido (finance_entries.client_package_id, índice
--    único parcial), como a comanda e o atendimento.
-- 4) O INSERT direto em client_packages pela sessão SAI (GRANT e política): por ele
--    a gestão ainda criaria, pela API, venda sem receita e sem caixa. Sai também do
--    servidor (service_role), que não o usa. Só a função vende. O app anterior
--    vendia por ele: a migração roda com o app parado e o app novo sobe antes de
--    religar (roteiro 1.84).
-- Nada retroativo: as vendas antigas
-- sem receita aparecem no relatório só de leitura
-- (docs/deploy/relatorio-venda-de-pacote-sem-receita.sql) para a dona decidir.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- IF NOT EXISTS: o rollback deixa as colunas quando já guardam vendas (reaplicar as reaproveita)
ALTER TABLE public.client_packages ADD COLUMN IF NOT EXISTS pedido_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS client_packages_um_por_pedido
  ON public.client_packages (shop_id, pedido_id)
  WHERE pedido_id IS NOT NULL;
COMMENT ON COLUMN public.client_packages.pedido_id IS
  'Identificador da venda mandado pelo app (brizu_vender_pacote): o mesmo pedido não vende duas vezes.';

ALTER TABLE public.finance_entries
  ADD COLUMN IF NOT EXISTS client_package_id uuid REFERENCES public.client_packages (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS finance_entries_uma_receita_por_pacote
  ON public.finance_entries (client_package_id)
  WHERE kind = 'income' AND client_package_id IS NOT NULL;
COMMENT ON COLUMN public.finance_entries.client_package_id IS
  'Pacote vendido que gerou esta receita (brizu_vender_pacote): uma receita por venda.';

DROP POLICY IF EXISTS "ClientPkg: gestao vende" ON public.client_packages;
REVOKE INSERT ON public.client_packages FROM authenticated, anon, service_role;

CREATE FUNCTION public.brizu_vender_pacote(
  _shop_id uuid,
  _client_id uuid,
  _package_id uuid,
  _payment_method text,
  _pedido_id uuid,
  _price_paid_cents integer DEFAULT NULL
)
RETURNS TABLE(
  ok boolean,
  erro text,
  client_package_id uuid,
  finance_entry_id uuid,
  ja_vendido boolean,
  caixa_ligado boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_pkg record;
  v_cp public.client_packages%ROWTYPE;
  v_preco integer;
  v_sessao uuid;
  v_categoria uuid;
  v_lancamento uuid;
BEGIN
  IF v_uid IS NULL OR public.is_shop_manager(_shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _pedido_id IS NULL THEN
    RETURN QUERY SELECT false, 'pedido_obrigatorio'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;
  IF _payment_method IS NULL OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN QUERY SELECT false, 'forma_de_pagamento_invalida'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  -- o mesmo pedido (dois cliques, repetição da rede): uma venda só
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_vender_pacote:' || _shop_id::text || ':' || _pedido_id::text, 0));
  SELECT cp.* INTO v_cp
    FROM public.client_packages AS cp
   WHERE cp.shop_id = _shop_id AND cp.pedido_id = _pedido_id;
  IF FOUND THEN
    -- o pedido é a venda inteira: cliente, pacote, valor e forma de pagamento. Com
    -- qualquer um diferente, não é repetição: recusa em vez de dizer "vendido" com
    -- o que já estava gravado. Sem valor informado não há o que comparar: a venda
    -- saiu pelo preço do pacote naquela hora, que pode ter mudado desde então
    IF v_cp.client_id IS DISTINCT FROM _client_id OR v_cp.package_id IS DISTINCT FROM _package_id
       OR (_price_paid_cents IS NOT NULL AND v_cp.price_paid_cents IS DISTINCT FROM _price_paid_cents)
       OR EXISTS (SELECT 1 FROM public.finance_entries AS fe
                   WHERE fe.client_package_id = v_cp.id AND fe.kind = 'income'
                     AND fe.payment_method IS DISTINCT FROM _payment_method) THEN
      RETURN QUERY SELECT false, 'pedido_de_outra_venda'::text, NULL::uuid, NULL::uuid, false, false;
      RETURN;
    END IF;
    RETURN QUERY
      SELECT true, NULL::text, v_cp.id,
             (SELECT fe.id FROM public.finance_entries AS fe
               WHERE fe.client_package_id = v_cp.id AND fe.kind = 'income'),
             true,
             EXISTS (SELECT 1 FROM public.finance_entries AS fe
                      WHERE fe.client_package_id = v_cp.id AND fe.kind = 'income'
                        AND fe.cash_session_id IS NOT NULL);
    RETURN;
  END IF;

  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'read_only'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  SELECT sp.id, sp.name, sp.price_cents, sp.validity_days, sp.total_sessions
    INTO v_pkg
    FROM public.service_packages AS sp
   WHERE sp.id = _package_id AND sp.shop_id = _shop_id AND sp.active
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'pacote_indisponivel'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = _client_id AND c.shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, 'cliente_nao_encontrado'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  v_preco := coalesce(_price_paid_cents, v_pkg.price_cents, 0);
  IF v_preco < 0 THEN
    RETURN QUERY SELECT false, 'preco_invalido'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  -- dinheiro entra no caixa aberto; sem caixa aberto, a venda em dinheiro não sai
  -- (o fechamento soma só o dinheiro da sessão). O FOR UPDATE espera um fechamento
  -- em curso: sessão já fechada sai do resultado.
  IF _payment_method = 'cash' AND v_preco > 0 THEN
    SELECT s.id INTO v_sessao
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
    IF v_sessao IS NULL THEN
      RETURN QUERY SELECT false, 'caixa_fechado'::text, NULL::uuid, NULL::uuid, false, false;
      RETURN;
    END IF;
  END IF;

  INSERT INTO public.client_packages
    (shop_id, client_id, package_id, total_sessions, price_paid_cents, expires_at, pedido_id)
  VALUES
    (_shop_id, _client_id, v_pkg.id, v_pkg.total_sessions, v_preco,
     -- validade vazia ou 0 é "sem validade", como o app sempre tratou
     CASE WHEN v_pkg.validity_days > 0
          THEN statement_timestamp() + make_interval(days => v_pkg.validity_days) END,
     _pedido_id)
  RETURNING * INTO v_cp;

  IF v_preco > 0 THEN
    SELECT fc.id INTO v_categoria
      FROM public.finance_categories AS fc
     WHERE fc.shop_id = _shop_id AND fc.kind = 'income' AND lower(fc.name) = 'pacotes'
     ORDER BY fc.active DESC, fc.id
     LIMIT 1;
    IF v_categoria IS NOT NULL THEN
      UPDATE public.finance_categories SET active = true
       WHERE id = v_categoria AND active IS DISTINCT FROM true;
    ELSE
      INSERT INTO public.finance_categories (shop_id, name, kind, color)
      VALUES (_shop_id, 'Pacotes', 'income', '#6366f1')
      ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true
      RETURNING id INTO v_categoria;
    END IF;

    INSERT INTO public.finance_entries
      (shop_id, cash_session_id, category_id, kind, amount_cents, description, payment_method,
       entry_date, created_by, client_package_id)
    VALUES
      (_shop_id, v_sessao, v_categoria, 'income', v_preco, 'Venda de pacote: ' || v_pkg.name,
       _payment_method, private.brizu_dia_da_loja(_shop_id, statement_timestamp()), v_uid, v_cp.id)
    RETURNING id INTO v_lancamento;
  END IF;

  RETURN QUERY SELECT true, NULL::text, v_cp.id, v_lancamento, false, v_sessao IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) IS
  'Vende um pacote e lança a receita na mesma transação (forma de pagamento, quem vendeu, dia da loja; em dinheiro, só com caixa aberto). Só a gestão (is_shop_manager). O mesmo _pedido_id devolve a venda já feita.';
REVOKE ALL ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) TO authenticated;

COMMIT;
