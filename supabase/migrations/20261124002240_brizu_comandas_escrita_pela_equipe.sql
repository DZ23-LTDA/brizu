-- PLANO-BRIZU R28: abrir comanda, cancelar e remover item só pela EQUIPE de
-- atendimento (dona, admin, gerente e recepção), nunca pelo profissional.
--
-- Antes: dz23_open_comanda, dz23_cancel_comanda e dz23_remove_comanda_item
-- conferiam public.is_shop_member, que vale para QUALQUER linha em
-- shop_members, inclusive o profissional: pela API ele abria, cancelava e tirava
-- item de comanda, embora não leia comanda nenhuma desde a 20261124002210 (R24).
-- O fechamento (dz23_close_comanda) já exigia is_shop_staff.
--
-- Agora as três exigem public.is_shop_staff (shops.owner_id ou membro owner,
-- admin, manager ou reception; NÃO inclui professional), com a mesma
-- assinatura, SECURITY DEFINER e search_path fixo, e passam a conferir o portão de
-- escrita da loja (public.dz23_can_write; loja somente leitura = 42501
-- 'shop_is_read_only', o mesmo das outras RPCs de escrita). O resto:
--  - cancelar só age em comanda ABERTA (para qualquer papel): a recepção não
--    cancela comanda fechada ou antiga, e a cancelada ganha closed_at com o
--    relógio do banco, entrando na janela do dia da recepção (RLS da 2210);
--  - remover item só em comanda aberta da mesma loja.
-- A tela /admin/comandas passa a chamar estas RPCs no mesmo commit (antes ela
-- gravava direto nas tabelas, o que falhava por falta de privilégio).
BEGIN;

CREATE OR REPLACE FUNCTION public.dz23_open_comanda(_shop_id uuid, _client_id uuid DEFAULT NULL::uuid)
 RETURNS public.comandas
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _row public.comandas%ROWTYPE;
BEGIN
  IF _uid IS NULL OR NOT public.is_shop_staff(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- loja em modo somente leitura (plano vencido ou suspenso): nada muda, como nas
  -- outras RPCs de escrita (dz23_record_cash_entry)
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;
  IF _client_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.clients AS client
     WHERE client.id = _client_id AND client.shop_id = _shop_id
  ) THEN
    RAISE EXCEPTION 'client does not belong to shop' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.comandas(
    shop_id, client_id, opened_by, status, total_cents, discount_cents,
    payment_method, closed_at
  ) VALUES (
    _shop_id, _client_id, _uid, 'open', 0, 0, NULL, NULL
  )
  RETURNING * INTO _row;

  RETURN _row;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dz23_cancel_comanda(_shop_id uuid, _comanda_id uuid)
 RETURNS TABLE(ok boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _status text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- loja em modo somente leitura (plano vencido ou suspenso): nada muda, como nas
  -- outras RPCs de escrita (dz23_record_cash_entry)
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  SELECT c.status INTO _status
    FROM public.comandas AS c
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'comanda_nao_encontrada'::text;
    RETURN;
  END IF;
  IF _status <> 'open' THEN
    RETURN QUERY SELECT false, 'comanda_nao_esta_aberta'::text;
    RETURN;
  END IF;

  UPDATE public.comandas
     SET status = 'canceled',
         closed_at = statement_timestamp(),
         updated_at = statement_timestamp()
   WHERE id = _comanda_id AND shop_id = _shop_id;
  RETURN QUERY SELECT true, NULL::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dz23_remove_comanda_item(_shop_id uuid, _item_id uuid)
 RETURNS TABLE(ok boolean, total_cents integer, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _comanda_id uuid;
  _status text;
  _total integer;
  _apagados integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- loja em modo somente leitura (plano vencido ou suspenso): nada muda, como nas
  -- outras RPCs de escrita (dz23_record_cash_entry)
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  SELECT item.comanda_id
    INTO _comanda_id
    FROM public.comanda_items AS item
   WHERE item.id = _item_id AND item.shop_id = _shop_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 'item_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT comanda.status
    INTO _status
    FROM public.comandas AS comanda
   WHERE comanda.id = _comanda_id AND comanda.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 'comanda_nao_encontrada'::text;
    RETURN;
  END IF;
  IF _status <> 'open' THEN
    RETURN QUERY SELECT false, 0, 'comanda_nao_esta_aberta'::text;
    RETURN;
  END IF;

  DELETE FROM public.comanda_items
   WHERE id = _item_id AND shop_id = _shop_id;
  GET DIAGNOSTICS _apagados = ROW_COUNT;
  -- outra sessão tirou o mesmo item entre a leitura e o DELETE: não diz que tirou
  IF _apagados = 0 THEN
    RETURN QUERY SELECT false, 0, 'item_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT comanda.total_cents
    INTO _total
    FROM public.comandas AS comanda
   WHERE comanda.id = _comanda_id AND comanda.shop_id = _shop_id;
  RETURN QUERY SELECT true, coalesce(_total, 0), NULL::text;
END;
$function$;

COMMIT;
