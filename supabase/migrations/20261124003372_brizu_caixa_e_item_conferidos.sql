-- 20261124003372: caixa sem lançamento forjado e item de comanda com valor coerente (auditoria de segurança, A5 e A6)
--
-- Antes: cash_register_sessions e cash_movements aceitavam INSERT direto da equipe com autor, data, situação e
-- valores livres. A recepção podia registrar uma sangria em nome de outra pessoa, com data passada ou numa sessão já
-- fechada, ou criar uma sessão "fechada" sem diferença. E o item da comanda aceitava preço negativo e total diferente
-- de preço vezes quantidade: a conta baixava sem aparecer como desconto.
--
-- Agora:
--   - o caixa abre por brizu_abrir_caixa e movimenta por brizu_movimentar_caixa; o INSERT direto acaba. Autor, data e
--     situação saem do banco, e movimento só entra em sessão aberta, com a sessão travada (o fechamento espera);
--   - item de comanda: preço nunca negativo e total sempre preço vezes quantidade (CHECK, vale para qualquer caminho);
--   - quem atende o balcão PODE cobrar preço diferente do cadastro (decidido, reversível): o banco grava quem incluiu
--     e o preço do cadastro naquela hora, e a gestão vê em brizu_precos_diferentes o que saiu do cadastro: preço
--     mudado e item avulso (sem cadastro para comparar, e por onde um serviço escaparia da lista). O nome de um item
--     do cadastro também é o do cadastro: cobrar a barba com o nome do corte não aparecia na lista;
--   - no livro, o lançamento feito pela API não escolhe a sessão do caixa nem a hora do registro: a dona e a sócia
--     mudavam o esperado de um caixa já fechado. O dia (entry_date) continua livre: lançar a despesa de ontem é uso
--     normal.
--
-- Fora: o preço combinado no agendamento não é diferença do balcão, e o que foi incluído antes desta migração não
-- tem autor gravado.
-- Item antigo incoerente para a migração (pré-voo, passo 71).
-- Desfazer: docs/deploy/rollback/20261124003372-desfaz-caixa-e-item-conferidos.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) caixa: só pelas funções
REVOKE INSERT ON public.cash_register_sessions, public.cash_movements FROM PUBLIC, anon, authenticated;
DROP POLICY "cash_sessions: staff insert" ON public.cash_register_sessions;
DROP POLICY "cash_movements: staff manage" ON public.cash_movements;
CREATE POLICY "cash_movements: staff select" ON public.cash_movements
  FOR SELECT TO authenticated USING (public.is_shop_staff(shop_id, auth.uid()));

CREATE FUNCTION public.brizu_abrir_caixa(_shop_id uuid, _abertura_cents integer, _observacao text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _abertura_cents IS NULL OR _abertura_cents < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF length(_observacao) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opened_at, opening_amount_cents, status, notes)
  VALUES (_shop_id, auth.uid(), now(), _abertura_cents, 'open', nullif(btrim(_observacao), ''))
  ON CONFLICT (shop_id) WHERE status = 'open' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_ABERTO');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_abrir_caixa(uuid, integer, text) IS
  'Abre o caixa do estabelecimento em nome de quem pede, agora. Um caixa aberto por vez. Equipe (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_abrir_caixa(uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_caixa(uuid, integer, text) TO authenticated;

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
  IF public.dz23_can_write(s.shop_id) IS NOT TRUE THEN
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
COMMENT ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) IS
  'Sangria ou suprimento na sessão de caixa ABERTA, em nome de quem pede, agora. A loja vem da sessão. Equipe (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_movimentar_caixa(uuid, text, integer, text) TO authenticated;

-- quem liga um lançamento à sessão são as funções do banco (fechar a comanda, dz23_record_cash_entry, devolver)
CREATE FUNCTION private.brizu_caixa_do_lancamento_so_servidor() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.cash_session_id IS NOT NULL THEN
    RAISE EXCEPTION 'caixa_so_pelo_servidor' USING ERRCODE = '42501',
      DETAIL = 'a sessão do caixa é gravada só por quem recebe ou paga pelo caixa';
  END IF;
  -- now() é o valor que o banco põe quando o pedido não traz a hora
  IF NEW.created_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'hora_so_pelo_servidor' USING ERRCODE = '42501',
      DETAIL = 'a hora do registro é a do banco; o dia do lançamento vai em entry_date';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_caixa_do_lancamento_so_servidor() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_caixa_do_lancamento_so_servidor
  BEFORE INSERT ON public.finance_entries
  FOR EACH ROW WHEN (current_user IN ('authenticated', 'anon'))
  EXECUTE FUNCTION private.brizu_caixa_do_lancamento_so_servidor();

-- 2) item da comanda: conta que fecha
ALTER TABLE public.comanda_items
  ADD COLUMN preco_cadastro_cents integer,
  ADD COLUMN incluido_por uuid,
  ADD CONSTRAINT comanda_items_preco_nao_negativo CHECK (unit_price_cents >= 0),
  ADD CONSTRAINT comanda_items_total_confere CHECK (total_cents = unit_price_cents::bigint * quantity);
COMMENT ON COLUMN public.comanda_items.preco_cadastro_cents IS
  'Preço do serviço ou produto no cadastro quando a equipe incluiu o item. Diferente de unit_price_cents = preço mudado no balcão. Nulo: item avulso, vindo do agendamento ou anterior à 20261124003372. Só o banco grava.';
COMMENT ON COLUMN public.comanda_items.incluido_por IS
  'Quem incluiu o item. Só o banco grava. Sem chave estrangeira: zerar o autor numa comanda fechada é recusado (guard_open_comanda_item_mutation) e travaria a exclusão da conta.';
-- avulso é o incluído pela equipe sem preço de cadastro: serviço e produto do cadastro sempre têm preço (NOT NULL)
CREATE INDEX comanda_items_fora_do_cadastro_idx ON public.comanda_items (shop_id, created_at DESC, id DESC)
  WHERE incluido_por IS NOT NULL AND preco_cadastro_cents IS DISTINCT FROM unit_price_cents;

CREATE FUNCTION private.brizu_item_da_comanda_registra() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  -- o que veio no pedido não vale: autor, hora, e nome e preço do cadastro saem daqui
  NEW.incluido_por := auth.uid();
  NEW.created_at := clock_timestamp();
  NEW.preco_cadastro_cents := NULL;
  -- serviço diz qual serviço, e um item não é serviço e produto ao mesmo tempo: senão a diferença se escondia
  IF (NEW.kind = 'service') <> (NEW.service_id IS NOT NULL) OR (NEW.product_id IS NOT NULL AND NEW.kind <> 'product') THEN
    RAISE EXCEPTION 'item_sem_cadastro_coerente' USING ERRCODE = '23514';
  END IF;
  IF NEW.service_id IS NOT NULL THEN
    SELECT round(s.price * 100)::integer, s.name INTO NEW.preco_cadastro_cents, NEW.name
      FROM public.services AS s WHERE s.id = NEW.service_id AND s.shop_id = NEW.shop_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'servico_de_outra_loja' USING ERRCODE = '23503';
    END IF;
  END IF;
  IF NEW.product_id IS NOT NULL THEN
    SELECT p.price_cents, p.name INTO NEW.preco_cadastro_cents, NEW.name
      FROM public.products AS p WHERE p.id = NEW.product_id AND p.shop_id = NEW.shop_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'produto_de_outra_loja' USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_item_da_comanda_registra() FROM PUBLIC, anon, authenticated, service_role;
-- só o que vem pela API: a comanda aberta pelo atendimento traz o preço combinado, que não é mudança do balcão
CREATE TRIGGER brizu_item_da_comanda_registra
  BEFORE INSERT ON public.comanda_items
  FOR EACH ROW WHEN (current_user IN ('authenticated', 'anon'))
  EXECUTE FUNCTION private.brizu_item_da_comanda_registra();

-- 3) a gestão vê
-- em páginas de 100: lista cortada em silêncio deixaria empurrar uma diferença antiga para fora dela
CREATE FUNCTION public.brizu_precos_diferentes(_shop_id uuid, _antes_de timestamp with time zone DEFAULT NULL, _antes_id uuid DEFAULT NULL,
                                               _tipo text DEFAULT NULL)
    RETURNS TABLE (item_id uuid, comanda_id uuid, quando timestamp with time zone, item text, quantidade integer,
                   cadastro_cents integer, cobrado_cents integer, quem text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _tipo NOT IN ('preco', 'avulso') THEN
    RAISE EXCEPTION 'tipo_invalido' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT i.id, i.comanda_id, i.created_at, i.name, i.quantity, i.preco_cadastro_cents, i.unit_price_cents,
           nullif(btrim(p.full_name), '')
      FROM public.comanda_items AS i
      JOIN public.comandas AS c ON c.id = i.comanda_id AND c.status <> 'canceled'
      LEFT JOIN public.profiles AS p ON p.id = i.incluido_por
     WHERE i.shop_id = _shop_id
       AND i.incluido_por IS NOT NULL AND i.preco_cadastro_cents IS DISTINCT FROM i.unit_price_cents
       AND (_tipo IS NULL OR (_tipo = 'avulso') = (i.preco_cadastro_cents IS NULL))
       AND (_antes_de IS NULL OR (i.created_at, i.id) < (_antes_de, _antes_id))
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT 100;
END;
$$;
COMMENT ON FUNCTION public.brizu_precos_diferentes(uuid, timestamp with time zone, uuid, text) IS
  'Itens de comanda fora do cadastro: preço mudado no balcão e item avulso (cadastro_cents nulo), ou só um deles (_tipo preco ou avulso), com quem incluiu, do mais novo ao mais antigo, 100 por vez: a página seguinte pede o que vem antes do último item recebido (quando, item_id). Comanda cancelada fica fora. Só gestão (is_shop_manager).';
REVOKE ALL ON FUNCTION public.brizu_precos_diferentes(uuid, timestamp with time zone, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_precos_diferentes(uuid, timestamp with time zone, uuid, text) TO authenticated;

COMMIT;
