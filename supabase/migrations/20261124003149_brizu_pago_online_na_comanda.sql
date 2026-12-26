-- O que já foi pago online desconta na comanda (20261124003149).
--
-- Antes: a comanda pedia o total cheio de quem já tinha pago o sinal pelo site, a recepção não via esse
-- pagamento, e o caixa esperava em dinheiro um valor que nunca passou pela gaveta.
--
-- Agora:
--   - a receita continua UMA linha, com o total do atendimento; pago_online_cents (em comandas e em
--     finance_entries) diz quanto dela veio online. É PARTE do valor: nunca se soma a ele;
--   - a conta do que vale está num lugar só, private.brizu_pago_online_do_atendimento: pago menos
--     devolvido menos devolução já pedida; contestado não vale;
--   - o caixa espera o total menos a parte online; pago todo online não entra na sessão do caixa;
--   - pago a mais: a receita é o total, e a sobra volta no aviso para a dona devolver;
--   - cancelar o atendimento (ou marcar falta) cancela a comanda aberta que só tem o serviço dele. Com
--     produto ou outro serviço ela continua aberta, e a tela avisa;
--   - "qualquer profissional" conta os atendimentos do dia no relógio da loja, não em UTC;
--   - Pagamentos por forma (tela e Sofia) separa as duas partes e conta cada comanda uma vez.
--
-- Fora daqui (20261124003156): sinal retido na falta, devolução depois da comanda fechada, e a decisão de
-- devolver gravada junto do cancelamento. Pagamento que chegue depois da conclusão ou do fechamento não
-- muda a linha já lançada.
--
-- Travas: atendimento, comanda, pagamentos, sessão de caixa. O estorno (20261124001550) trava pagamento e
-- depois a reserva, e nunca o atendimento: não há ciclo.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- 1) as colunas
ALTER TABLE public.comandas ADD COLUMN IF NOT EXISTS pago_online_cents integer NOT NULL DEFAULT 0;
ALTER TABLE public.comandas DROP CONSTRAINT IF EXISTS comandas_pago_online_no_total;
ALTER TABLE public.comandas ADD CONSTRAINT comandas_pago_online_no_total
  CHECK (pago_online_cents >= 0 AND (pago_online_cents = 0 OR pago_online_cents <= total_cents));
COMMENT ON COLUMN public.comandas.pago_online_cents IS
  'Quanto de total_cents já tinha sido pago online. Gravado só no fechamento (dz23_close_comanda).';
ALTER TABLE public.finance_entries ADD COLUMN IF NOT EXISTS pago_online_cents integer NOT NULL DEFAULT 0;
ALTER TABLE public.finance_entries DROP CONSTRAINT IF EXISTS finance_entries_pago_online_no_valor;
ALTER TABLE public.finance_entries ADD CONSTRAINT finance_entries_pago_online_no_valor
  CHECK (pago_online_cents >= 0 AND pago_online_cents <= amount_cents);
COMMENT ON COLUMN public.finance_entries.pago_online_cents IS
  'Quanto de amount_cents veio de pagamento online. É parte do valor, nunca some a ele. O caixa espera amount_cents - pago_online_cents.';

-- 'online': o pagamento pelo site cobriu tudo. Só o fechamento grava; a tela não oferece
ALTER TABLE public.comandas DROP CONSTRAINT comandas_payment_method_check;
ALTER TABLE public.comandas ADD CONSTRAINT comandas_payment_method_check
  CHECK (payment_method = ANY (ARRAY['cash'::text, 'pix'::text, 'credit'::text, 'debit'::text, 'other'::text, 'online'::text]));

-- 2) a conta, num lugar só
CREATE FUNCTION private.brizu_pago_online_do_atendimento(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(greatest(p.amount_cents - p.refunded_cents - coalesce((
           SELECT sum(e.amount_cents) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0), 0)), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id
     AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED');
$$;
COMMENT ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento: pago menos devolvido menos devolução pedida. Contestado vale zero. Conta única da comanda, da conclusão e do caixa.';
REVOKE ALL ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_travar_pago_online(_appointment_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  -- a mesma linha que brizu_reservar_estorno trava: devolução e cobrança se enfileiram
  PERFORM 1 FROM public.customer_payments AS p
    WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
    ORDER BY p.id
    FOR UPDATE;
  RETURN private.brizu_pago_online_do_atendimento(_appointment_id);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_travar_pago_online(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3) o que a tela da comanda mostra. Só centavos e o aviso de contestação: a leitura de
--    customer_payments continua sendo só da dona
CREATE FUNCTION public.brizu_pago_online_da_comanda(_shop_id uuid, _comanda_id uuid)
    RETURNS TABLE(pago_cents integer, contestado boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT private.brizu_pago_online_do_atendimento(c.appointment_id),
           EXISTS (SELECT 1 FROM public.customer_payments AS p
                    WHERE p.appointment_id = c.appointment_id AND p.provider <> 'LOCAL'
                      AND p.status = 'CHARGEBACK')
      FROM public.comandas AS c
     WHERE c.id = _comanda_id AND c.shop_id = _shop_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) IS
  'Quanto o atendimento da comanda já tem pago online, em centavos, e se há pagamento contestado. Equipe de atendimento (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) TO authenticated;

-- 4) guardas: a API não grava a parte online, e a comanda fechada não a muda. O gatilho da primeira já
--    existe (20261124003148, BEFORE INSERT em finance_entries) e segue valendo; UPDATE no livro e escrita em
--    comandas a API não tem
CREATE OR REPLACE FUNCTION private.brizu_receita_do_atendimento_so_servidor()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF NEW.appointment_id IS NOT NULL AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'appointment_id_so_pelo_atendimento' USING ERRCODE = '42501',
      DETAIL = 'o vínculo com o atendimento é gravado só pela conclusão e pelo fechamento da comanda';
  END IF;
  IF NEW.pago_online_cents <> 0 AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'pago_online_so_pelo_atendimento' USING ERRCODE = '42501',
      DETAIL = 'a parte paga online é gravada só pela conclusão e pelo fechamento da comanda';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.brizu_comanda_fechada_imutavel()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- só a exclusão em cascata da loja passa: quando a cascata chega à comanda, a
    -- linha da loja já foi apagada no mesmo comando e não é mais visível
    IF OLD.status = 'closed'
       AND EXISTS (SELECT 1 FROM public.shops AS sh WHERE sh.id = OLD.shop_id) THEN
      RAISE EXCEPTION 'comanda_fechada_imutavel' USING ERRCODE = '55000',
        DETAIL = 'comanda fechada não pode ser apagada';
    END IF;
    RETURN OLD;
  END IF;

  -- não fecha sem receita: total zero, ou a receita da comanda já gravada com o
  -- mesmo valor (dz23_close_comanda grava antes de fechar)
  IF OLD.status <> 'closed' AND NEW.status = 'closed'
     AND coalesce(NEW.total_cents, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM public.finance_entries AS f
                      WHERE f.comanda_id = NEW.id AND f.kind = 'income'
                        AND f.amount_cents = NEW.total_cents) THEN
    RAISE EXCEPTION 'comanda_fecha_so_com_receita' USING ERRCODE = '55000',
      DETAIL = 'feche a comanda por dz23_close_comanda, que grava a receita';
  END IF;

  IF OLD.status = 'closed' AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
    OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.pago_online_cents IS DISTINCT FROM OLD.pago_online_cents
    OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
    OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
  ) THEN
    RAISE EXCEPTION 'comanda_fechada_imutavel' USING ERRCODE = '55000',
      DETAIL = 'status, total, desconto, forma de pagamento, data de fechamento e loja de comanda fechada não mudam';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER brizu_comanda_fechada_imutavel ON public.comandas;
CREATE TRIGGER brizu_comanda_fechada_imutavel
  BEFORE UPDATE OF status, total_cents, discount_cents, payment_method, pago_online_cents, closed_at, shop_id ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION private.brizu_comanda_fechada_imutavel();

-- 5) o caixa espera só o que passou pela gaveta
CREATE OR REPLACE FUNCTION private.brizu_esperado_do_caixa(_session_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  -- a parte paga online de uma receita em dinheiro não passou pela gaveta
  -- só o dinheiro físico mexe na gaveta: abertura + vendas e despesas em
  -- dinheiro da sessão + suprimentos - sangrias. Pix, débito e crédito ficam no
  -- financeiro e nunca entram aqui. Sem a sessão, NULL.
  SELECT s.opening_amount_cents::bigint
         + coalesce((SELECT sum(CASE e.kind
                                  WHEN 'income' THEN (e.amount_cents - e.pago_online_cents)::bigint
                                  WHEN 'expense' THEN -e.amount_cents::bigint
                                  ELSE 0::bigint
                                END)
                       FROM public.finance_entries AS e
                      WHERE e.cash_session_id = s.id
                        AND e.shop_id = s.shop_id
                        AND e.payment_method = 'cash'), 0)
         + coalesce((SELECT sum(m.amount_cents)
                       FROM public.cash_movements AS m
                      WHERE m.session_id = s.id
                        AND m.shop_id = s.shop_id
                        AND m.kind = 'suprimento'), 0)
         - coalesce((SELECT sum(m.amount_cents)
                       FROM public.cash_movements AS m
                      WHERE m.session_id = s.id
                        AND m.shop_id = s.shop_id
                        AND m.kind = 'sangria'), 0)
    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;
$function$;

-- 6) concluir
CREATE OR REPLACE FUNCTION public.on_appointment_completed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _points int;
  _cat_id uuid;
  _prof_pct numeric;
  _svc_pct numeric;
  _pct numeric;
  _commission numeric;
  _cashback_pct numeric;
  _cashback_cents int;
  _valor int;
  _online int;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      SELECT cashback_pct INTO _cashback_pct FROM public.shops WHERE id = NEW.shop_id;
      _cashback_cents := ROUND((NEW.price * 100) * (COALESCE(_cashback_pct, 0) / 100.0))::int;
      INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id)
      VALUES (NEW.shop_id, NEW.client_id, 'earn_points', _points, COALESCE(_cashback_cents, 0), 'Atendimento concluído', NEW.id);
    END IF;
    -- a receita do atendimento é uma só: se a comanda que cobra este atendimento já fechou,
    -- o dinheiro está lá (ou o desconto foi de 100%) e a conclusão não lança. O fechamento
    -- trava a linha do atendimento antes, então aqui ele já terminou ou ainda não começou
    IF NEW.price IS NOT NULL AND NEW.price > 0
       AND NOT private.brizu_comanda_fechada_cobra(NEW.id) THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      -- a receita é o total do atendimento; pago_online_cents diz quanto dela já veio online
      _valor := (NEW.price * 100)::int;
      _online := least(private.brizu_travar_pago_online(NEW.id), _valor);
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, pago_online_cents, payment_method, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', _valor, _online, CASE WHEN _online = _valor THEN 'online' END,
              'Atendimento concluído', private.brizu_dia_da_loja(NEW.shop_id, NEW.starts_at), NEW.id);
    END IF;
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _prof_pct FROM public.professionals WHERE id = NEW.professional_id;
      IF NEW.service_id IS NOT NULL THEN
        SELECT commission_pct INTO _svc_pct FROM public.services WHERE id = NEW.service_id;
      END IF;
      _pct := COALESCE(_svc_pct, _prof_pct);
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- 7) fechar a comanda. Assinatura nova (_pago_online_esperado, o que a tela mostrou): DROP e CREATE, para
--    não sobrar a versão que cobra o total cheio. A tela antiga segue fechando o que não tem
--    pagamento online; com ele é recusada, porque mostrou o total cheio
DROP FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid);
CREATE FUNCTION public.dz23_close_comanda(_shop_id uuid, _comanda_id uuid, _payment_method text, _discount_cents integer DEFAULT 0, _coupon_code text DEFAULT NULL::text, _created_by uuid DEFAULT NULL::uuid, _pago_online_esperado integer DEFAULT NULL::integer)
 RETURNS TABLE(ok boolean, total_cents integer, discount_cents integer, coupon_error text, cash_linked boolean, reason text, pago_online_cents integer, sobra_online_cents integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  c public.comandas%ROWTYPE;
  v_subtotal integer := 0;
  v_discount integer := greatest(coalesce(_discount_cents, 0), 0);
  v_total integer := 0;
  v_coupon_err text := NULL;
  v_session uuid;
  v_cash boolean := false;
  v_redeem record;
  v_actor uuid := coalesce(auth.uid(), _created_by);
  v_fechou timestamptz;
  v_atendimento uuid;
  v_cobra_atendimento boolean := false;
  v_antes public.finance_entries%ROWTYPE;
  v_dia date;
  v_categoria uuid;
  v_lancamento uuid;
  v_saldo_online integer := 0;
  v_online integer := 0;
  v_forma text := _payment_method;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
    OR (
      auth.uid() IS NOT NULL
      AND public.is_shop_staff(_shop_id, auth.uid())
    )
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_actor := auth.uid();
  END IF;

  -- sem forma só passa quando o pagamento online cobre tudo (conferido adiante, com o valor final)
  IF _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida', 0, 0;
    RETURN;
  END IF;

  -- a ordem das travas é sempre atendimento e depois comanda (a conclusão já segura a linha
  -- do atendimento quando lança a receita): fechar e concluir ao mesmo tempo não se cruzam
  SELECT k.appointment_id INTO v_atendimento
    FROM public.comandas AS k
   WHERE k.id = _comanda_id AND k.shop_id = _shop_id;
  IF v_atendimento IS NOT NULL THEN
    PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR UPDATE;
  END IF;

  SELECT *
    INTO c
    FROM public.comandas
   WHERE id = _comanda_id
     AND shop_id = _shop_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'comanda_nao_encontrada', 0, 0;
    RETURN;
  END IF;
  -- o atendimento foi apagado entre a leitura e a trava: segue como comanda avulsa
  v_atendimento := c.appointment_id;
  IF c.status <> 'open' THEN
    RETURN QUERY
      SELECT false, c.total_cents, c.discount_cents, NULL::text, false,
             'comanda_nao_esta_aberta', c.pago_online_cents, 0;
    RETURN;
  END IF;

  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal
    FROM public.comanda_items AS i
   WHERE i.comanda_id = _comanda_id
     AND i.shop_id = _shop_id;

  IF v_subtotal <= 0 THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'comanda_sem_itens', 0, 0;
    RETURN;
  END IF;

  -- a comanda cobra o atendimento quando está ligada a ele e tem serviço; só com produto,
  -- a venda é outra receita e a do atendimento continua sendo a da conclusão
  v_cobra_atendimento := v_atendimento IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.comanda_items AS i
     WHERE i.comanda_id = _comanda_id AND i.shop_id = _shop_id AND i.kind = 'service');

  -- o que já foi pago online, com os pagamentos travados (um estorno pedido agora espera). ANTES do
  -- cupom, para a recusa não gastar o resgate
  IF v_cobra_atendimento THEN
    v_saldo_online := private.brizu_travar_pago_online(v_atendimento);
  END IF;
  -- quem não manda o valor é a tela antiga (aba aberta desde antes): ela cobrou o total cheio
  IF coalesce(_pago_online_esperado, 0) <> v_saldo_online THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'pago_online_mudou', v_saldo_online, 0;
    RETURN;
  END IF;
  IF _payment_method IS NULL AND v_saldo_online = 0 THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida', 0, 0;
    RETURN;
  END IF;

  IF _coupon_code IS NOT NULL AND btrim(_coupon_code) <> '' THEN
    SELECT *
      INTO v_redeem
      FROM public.dz23_redeem_coupon(
        _shop_id,
        _coupon_code,
        v_subtotal,
        _comanda_id
      );
    IF v_redeem.ok THEN
      v_discount := v_redeem.discount_cents;
    ELSE
      v_coupon_err := v_redeem.reason;
    END IF;
  END IF;

  v_discount := least(greatest(v_discount, 0), v_subtotal);
  v_total := v_subtotal - v_discount;
  v_fechou := statement_timestamp();
  v_dia := private.brizu_dia_da_loja(_shop_id, v_fechou);

  -- o online cobre até o total; o que passar é sobra a devolver, nunca receita
  v_online := least(v_saldo_online, v_total);
  IF v_total > 0 AND v_online = v_total THEN
    v_forma := 'online';
  ELSIF _payment_method IS NULL AND v_total > 0 THEN
    -- o desconto mudou a conta: desfaz tudo, inclusive o resgate do cupom
    RAISE EXCEPTION 'forma_de_pagamento_invalida' USING ERRCODE = '22023';
  END IF;

  IF v_cobra_atendimento THEN
    SELECT f.* INTO v_antes
      FROM public.finance_entries AS f
     WHERE f.appointment_id = v_atendimento AND f.kind = 'income'
     FOR UPDATE;
  END IF;

  -- desconto de 100%: a receita da conclusão sai do livro, com o rastro de quem deu
  IF v_total = 0 AND v_antes.id IS NOT NULL THEN
    INSERT INTO public.brizu_historico_do_livro
      (shop_id, lancamento_id, appointment_id, comanda_id, motivo,
       valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
       valor_depois_cents, desconto_cents, cupom, feito_por)
    VALUES
      (_shop_id, v_antes.id, v_atendimento, _comanda_id, 'desconto_total',
       v_antes.amount_cents, v_antes.entry_date, v_antes.description, v_antes.category_id,
       v_antes.payment_method, v_antes.cash_session_id,
       0, v_discount, CASE WHEN v_coupon_err IS NULL THEN nullif(btrim(_coupon_code), '') END, v_actor);
    DELETE FROM public.finance_entries WHERE id = v_antes.id;
  END IF;

  IF v_total > 0 THEN
    -- a sessão de caixa aberta da loja, se houver (a mais recente). Com o caixa
    -- fechando ao mesmo tempo, o FOR UPDATE reavalia a linha depois da espera: a
    -- sessão já fechada sai do resultado e a receita fica sem sessão
    SELECT s.id
      INTO v_session
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id
       AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
    -- pago todo online: nada passou pelo caixa
    IF v_forma = 'online' THEN
      v_session := NULL;
    END IF;

    -- a categoria Comandas da loja (reativada se estava arquivada); o mesmo
    -- ON CONFLICT (shop_id, name, kind) de on_appointment_completed
    SELECT fc.id
      INTO v_categoria
      FROM public.finance_categories AS fc
     WHERE fc.shop_id = _shop_id
       AND fc.kind = 'income'
       AND lower(fc.name) = 'comandas'
     ORDER BY fc.active DESC, fc.id
     LIMIT 1;
    IF v_categoria IS NOT NULL THEN
      UPDATE public.finance_categories SET active = true
       WHERE id = v_categoria AND active IS DISTINCT FROM true;
    ELSE
      INSERT INTO public.finance_categories (shop_id, name, kind, color)
      VALUES (_shop_id, 'Comandas', 'income', '#0ea5e9')
      ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true
      RETURNING id INTO v_categoria;
    END IF;

    IF v_antes.id IS NOT NULL THEN
      -- o atendimento já tinha sido concluído: a comanda assume a linha dele (valor cobrado,
      -- forma, sessão e o dia do pagamento) e o que havia antes fica no histórico
      INSERT INTO public.brizu_historico_do_livro
        (shop_id, lancamento_id, appointment_id, comanda_id, motivo,
         valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
         valor_depois_cents, dia_depois, desconto_cents, cupom, feito_por)
      VALUES
        (_shop_id, v_antes.id, v_atendimento, _comanda_id, 'comanda_assumiu',
         v_antes.amount_cents, v_antes.entry_date, v_antes.description, v_antes.category_id,
         v_antes.payment_method, v_antes.cash_session_id,
         v_total, v_dia, v_discount,
         CASE WHEN v_coupon_err IS NULL THEN nullif(btrim(_coupon_code), '') END, v_actor);
      -- comanda_id já preenchido seria outra comanda cobrando o mesmo atendimento: não casa e
      -- o fechamento aborta abaixo
      UPDATE public.finance_entries AS f
         SET cash_session_id = v_session,
             category_id = v_categoria,
             amount_cents = v_total,
             pago_online_cents = v_online,
             description = 'Comanda ' || left(_comanda_id::text, 8) || ' (' || v_forma || ')',
             payment_method = v_forma,
             entry_date = v_dia,
             created_by = v_actor,
             comanda_id = _comanda_id
       WHERE f.id = v_antes.id AND f.comanda_id IS NULL
      RETURNING f.id INTO v_lancamento;
    ELSE
      INSERT INTO public.finance_entries
        (shop_id, cash_session_id, category_id, kind, amount_cents, pago_online_cents, description,
         payment_method, entry_date, created_by, comanda_id, appointment_id)
      VALUES
        (_shop_id, v_session, v_categoria, 'income', v_total, v_online,
         'Comanda ' || left(_comanda_id::text, 8) || ' (' || v_forma || ')',
         v_forma, v_dia, v_actor, _comanda_id,
         CASE WHEN v_cobra_atendimento THEN v_atendimento END)
      ON CONFLICT (comanda_id) WHERE kind = 'income' AND comanda_id IS NOT NULL
      DO NOTHING
      RETURNING id INTO v_lancamento;
    END IF;

    -- a comanda estava aberta (FOR UPDATE acima): uma receita prévia com o mesmo
    -- comanda_id é estado inconsistente; aborta tudo em vez de fechar sem lançamento
    IF v_lancamento IS NULL THEN
      RAISE EXCEPTION 'receita_da_comanda_ja_existe' USING ERRCODE = '23505',
        DETAIL = 'já existe receita para esta comanda; o fechamento foi desfeito';
    END IF;

    v_cash := v_session IS NOT NULL;
  END IF;

  -- fecha depois de gravar a receita: o gatilho brizu_comanda_fechada_imutavel só
  -- aceita a comanda fechada com a receita dela já no livro (ou total zero)
  UPDATE public.comandas
     SET status = 'closed',
         payment_method = v_forma,
         discount_cents = v_discount,
         total_cents = v_total,
         pago_online_cents = v_online,
         closed_at = v_fechou,
         updated_at = v_fechou
   WHERE id = _comanda_id;


  RETURN QUERY
    SELECT true, v_total, v_discount, v_coupon_err, v_cash, NULL::text, v_online, v_saldo_online - v_online;
END;
$function$;
COMMENT ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) IS
  'Fecha a comanda e grava UMA receita (comanda_id e, com serviço, appointment_id), com a parte paga online em pago_online_cents. Recusa pago_online_mudou quando o valor não é o que a tela mostrou.';
REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) TO authenticated, service_role;

-- 8) atendimento cancelado ou falta: a comanda aberta que só tem o serviço dele sai junto. Qualquer outro
--    item é venda que aconteceu: a comanda fica aberta para a equipe decidir
CREATE FUNCTION private.brizu_comanda_sai_com_o_atendimento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  UPDATE public.comandas AS c
     SET status = 'canceled', closed_at = statement_timestamp(), updated_at = statement_timestamp()
   WHERE c.appointment_id = NEW.id
     AND c.status = 'open'
     AND NOT EXISTS (SELECT 1 FROM public.comanda_items AS i
                      WHERE i.comanda_id = c.id
                        AND (i.kind <> 'service' OR i.service_id IS DISTINCT FROM NEW.service_id));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comanda_sai_com_o_atendimento() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_comanda_sai_com_o_atendimento
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (NEW.status IN ('canceled', 'no_show') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.brizu_comanda_sai_com_o_atendimento();

-- 9) pagamentos por forma: o sinal aparece como online, não na forma do restante
CREATE OR REPLACE FUNCTION public.brizu_financeiro_pagamentos(_shop_id uuid, _inicio timestamp with time zone, _fim timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_resultado jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  IF _inicio IS NULL OR _fim IS NULL OR _fim <= _inicio
     OR _fim - _inicio > interval '367 days' THEN
    RAISE EXCEPTION 'financeiro: período inválido (até 1 ano)' USING ERRCODE = '22023';
  END IF;

  -- uma instrução só: as linhas e a comanda fechada sem data no mesmo snapshot
  SELECT jsonb_build_object(
           'linhas',
           coalesce((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'metodo', g.metodo,
                        'quantidade', g.quantidade,
                        'liquido_cents', g.liquido_cents
                      )
                      ORDER BY g.metodo NULLS LAST
                    )
               FROM (
                 -- a comanda com sinal entra em duas linhas: o que veio online e o que veio no balcão
                 SELECT parte.metodo,
                        count(*)::bigint AS quantidade,
                        sum(parte.valor)::bigint AS liquido_cents
                   FROM public.comandas c
                  CROSS JOIN LATERAL (
                    SELECT c.payment_method AS metodo, c.total_cents - c.pago_online_cents AS valor
                     WHERE c.payment_method IS DISTINCT FROM 'online'
                    UNION ALL
                    SELECT 'online', c.pago_online_cents WHERE c.pago_online_cents > 0
                  ) AS parte
                  WHERE c.shop_id = _shop_id
                    AND c.status = 'closed'
                    AND c.closed_at >= _inicio
                    AND c.closed_at < _fim
                    AND c.closed_at <= statement_timestamp()
                    AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
                  GROUP BY parte.metodo
               ) g
           ), '[]'::jsonb),
           -- quantas comandas: não é a soma das linhas, a paga em duas partes aparece em duas
           'comandas',
           (SELECT count(*)
              FROM public.comandas n
             WHERE n.shop_id = _shop_id
               AND n.status = 'closed'
               AND n.closed_at >= _inicio
               AND n.closed_at < _fim
               AND n.closed_at <= statement_timestamp()
               AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())),
           'fechada_sem_data',
           (SELECT s.id
              FROM public.comandas s
             WHERE s.shop_id = _shop_id
               AND s.status = 'closed'
               AND s.closed_at IS NULL
               AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
             LIMIT 1)
         )
    INTO v_resultado;

  RETURN v_resultado;
END;
$function$;

-- 10) "qualquer profissional": o dia da loja
CREATE OR REPLACE FUNCTION public.book_appointment_any_professional(_shop_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _prof record;
  _res record;
  _fuso text;
  _dia timestamptz;
  _dia_seguinte timestamptz;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 IF _shop_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'shop_required'::text; RETURN;
  END IF;
  -- o MESMO cliente com pagamento online em andamento nesse horário: não
  -- marca outro profissional por cima (como na versão do painel)
  -- (horário inválido segue para a validação de sempre, na função de dentro)
  IF _starts_at IS NOT NULL AND _ends_at IS NOT NULL AND _ends_at > _starts_at THEN
    IF EXISTS (
      SELECT 1 FROM public.appointment_holds h
       WHERE h.shop_id = _shop_id
         AND h.client_id = _client_id
         AND h.expires_at > clock_timestamp()
         AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
    END IF;
  END IF;
  -- o dia é o do relógio da loja (contava em UTC: à noite, o de amanhã)
  SELECT s.timezone INTO _fuso FROM public.shops s WHERE s.id = _shop_id;
  _dia := date_trunc('day', _starts_at AT TIME ZONE _fuso) AT TIME ZONE _fuso;
  _dia_seguinte := (date_trunc('day', _starts_at AT TIME ZONE _fuso) + interval '1 day') AT TIME ZONE _fuso;
  FOR _prof IN
    SELECT p.id
      FROM public.professionals p
     WHERE p.shop_id = _shop_id AND p.active = true
     ORDER BY (
       SELECT count(*) FROM public.appointments a
        WHERE a.professional_id = p.id
          AND a.starts_at >= _dia AND a.starts_at < _dia_seguinte
          AND a.status NOT IN ('canceled','no_show')
     ) ASC, random()
  LOOP
    -- um bloco por candidato: na recusa ele é desfeito e a trava do
    -- profissional sai junto (uma trava de profissional por vez, sem ciclo)
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_safe(
        _shop_id, _prof.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      );
      IF _res.ok THEN
        RETURN QUERY SELECT true, _res.appointment_id, _prof.id, NULL::text; RETURN;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0B15';
    EXCEPTION WHEN SQLSTATE 'P0B15' THEN
      NULL;
    END;
  END LOOP;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'no_professional_available'::text;
END; $function$;

-- 11) contrato: o dia da loja é um só
COMMENT ON FUNCTION private.brizu_dia_da_loja(uuid, timestamptz) IS
  'O dia do estabelecimento num instante, no fuso dele. Única função do "dia da loja": outras migrações a chamam, então nome, parâmetros e tipo não mudam.';

COMMIT;
