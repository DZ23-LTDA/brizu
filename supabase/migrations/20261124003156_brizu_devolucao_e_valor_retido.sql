-- 20261124003156: a devolução ao cliente entra no livro, e o valor retido vira receita (G0 da 3156, 25/12)
--
-- Antes: devolver um pagamento online mudava só customer_payments. O Financeiro e os Relatórios seguiam contando
-- o dinheiro devolvido, e o sinal que ficava na falta ou no cancelamento não aparecia em lugar nenhum. A
-- cobrança da falta cobrava por cima do sinal retido. E "cancelar e devolver" eram dois passos.
--
-- Agora:
--   - a devolução confirmada é uma despesa no dia em que foi confirmada, e devolve_receita_id diz qual receita ela
--     reduz. A receita e o mês dela não mudam. Só a parte que virou receita: a sobra sai antes;
--   - comanda que assume a receita depois da devolução cobra o total no balcão: a devolução anterior sai, com
--     registro em brizu_historico_do_livro;
--   - falta e cancelamento (equipe ou cliente) com valor retido: receita só do que ficou, no dia, sem comissão nem
--     pontos. Desfazer ou reativar tira. Regra reversível pela dona;
--   - a cobrança da falta desconta o retido; se ele cobre, não há cobrança;
--   - brizu_cancelar_e_devolver: o cancelamento e a decisão de devolver na mesma transação;
--   - devolvem a dona e a sócia (brizu_dona_da_loja), e a sócia passa a ler customer_payments, que é o que a tela
--     do estorno mostra;
--   - devolução que falha e ninguém refez aparece para a gestão (brizu_devolucoes_que_falharam) até a dona ou a
--     sócia devolver de novo ou ficar com o valor. Ficando, o que não estava em receita nenhuma entra na hora. Num
--     atendimento concluído sem comanda, o preço já está no livro: o valor passa a ser a parte online dele;
--   - cancelar ou marcar falta tira o serviço do atendimento da comanda aberta e a solta: o que sobra é venda avulsa.
--     O valor retido não é dinheiro dela, e fechar a comanda nunca mexe nele.
--
-- A regra, em qualquer ordem: receitas menos devoluções = o que ficou online + o que entrou no balcão. A prova é
-- tests/sql/livro-bate-com-o-dinheiro.sql.
--
-- Ordem das travas, sempre: atendimento, pagamento, estorno, receita.
-- Exceção à promessa: o estorno feito direto no painel da Stripe ainda só gera alerta interno e NÃO muda o livro.
-- A 20261124003310 registra esse estorno e a contestação de cartão, uma vez só, pelo id do provedor.
-- Fora também: pagamento que chega depois de cancelado e a devolução do que foi recebido no estabelecimento
-- (provider LOCAL e balcão: 20261124003161). Até lá o servidor recusa devolver LOCAL, sem gravar nada.
-- Desfazer: docs/deploy/rollback/20261124003156-desfaz-devolucao-e-valor-retido.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) a marca da devolução. Adiável: apagar a receita e as devoluções dela é uma operação só
ALTER TABLE public.finance_entries ADD COLUMN devolve_receita_id uuid
  REFERENCES public.finance_entries (id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.finance_entries ADD CONSTRAINT finance_entries_so_despesa_devolve
  CHECK (devolve_receita_id IS NULL OR kind = 'expense');
CREATE INDEX finance_entries_devolve_receita_idx ON public.finance_entries (devolve_receita_id)
  WHERE devolve_receita_id IS NOT NULL;
COMMENT ON COLUMN public.finance_entries.devolve_receita_id IS
  'A receita que esta despesa devolve ao cliente. Preenchida = devolução. Uma linha por devolução; quem impede repetir é external_ref (estorno:<id>). Só o servidor grava.';

ALTER TABLE public.barber_no_show_events ADD COLUMN sinal_retido_cents integer NOT NULL DEFAULT 0
  CHECK (sinal_retido_cents >= 0);
COMMENT ON COLUMN public.barber_no_show_events.sinal_retido_cents IS
  'Pago online e retido quando a falta foi registrada. charge_amount já vem com ele descontado.';

ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check
  CHECK (motivo IN ('comanda_assumiu', 'desconto_total', 'comanda_refez_devolucao', 'receita_saiu',
                    'devolucao_desfeita', 'retido_desfeito', 'retido_corrigido'));

-- 2) as guardas: quem grava pela API não marca devolução nem referência externa
CREATE OR REPLACE FUNCTION public.brizu_referencia_externa_so_servidor()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- a função do banco que lança a pedido da equipe (SECURITY DEFINER) também é servidor: vale quem
  -- está gravando, não quem abriu a sessão
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.external_ref IS NOT NULL THEN
    RAISE EXCEPTION 'a referência externa do lançamento só é gravada pelo servidor'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.external_ref IS DISTINCT FROM OLD.external_ref THEN
    RAISE EXCEPTION 'a referência externa do lançamento só é gravada pelo servidor'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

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
  IF NEW.devolve_receita_id IS NOT NULL AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'devolucao_so_pelo_servidor' USING ERRCODE = '42501',
      DETAIL = 'a devolução ao cliente é gravada só quando o dinheiro volta';
  END IF;
  RETURN NEW;
END;
$function$;

-- 3) tirar (ou diminuir) um lançamento com o rastro de quem e por quê
CREATE FUNCTION private.brizu_tirar_do_livro(_lancamento_id uuid, _appointment_id uuid, _comanda_id uuid, _valor_depois integer, _motivo text)
    RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  l public.finance_entries%ROWTYPE;
BEGIN
  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.id = _lancamento_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO public.brizu_historico_do_livro
    (shop_id, lancamento_id, appointment_id, comanda_id, motivo,
     valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
     valor_depois_cents, dia_depois, feito_por)
  VALUES
    (l.shop_id, l.id, _appointment_id, _comanda_id, _motivo,
     l.amount_cents, l.entry_date, l.description, l.category_id, l.payment_method, l.cash_session_id,
     _valor_depois, CASE WHEN _valor_depois > 0 THEN l.entry_date END, auth.uid());
  IF _valor_depois > 0 THEN
    UPDATE public.finance_entries AS f SET amount_cents = _valor_depois WHERE f.id = l.id;
  ELSE
    DELETE FROM public.finance_entries AS f WHERE f.id = l.id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_tirar_do_livro(uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;

-- a categoria pelo nome, criada na primeira vez (o mesmo ON CONFLICT da conclusão e da comanda)
CREATE FUNCTION private.brizu_categoria_do_livro(_shop_id uuid, _nome text, _kind text, _cor text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (_shop_id, _nome, _kind, _cor)
  ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_categoria_do_livro(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 4) o que ficou com a loja num atendimento cancelado ou em falta. Quem chama já segura o atendimento
CREATE FUNCTION private.brizu_reter_pago_online(_appointment_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  l public.finance_entries%ROWTYPE;
  v_ficou integer := private.brizu_travar_pago_online(_appointment_id);
  v_devolvido integer;
BEGIN
  -- relido depois da trava do pagamento: desfazer e cancelar ao mesmo tempo se enfileiram ali
  SELECT p.* INTO a FROM public.appointments AS p WHERE p.id = _appointment_id;
  IF v_ficou <= 0 OR a.status IS NULL OR a.status NOT IN ('canceled', 'no_show') THEN
    RETURN;
  END IF;
  SELECT f.* INTO l FROM public.finance_entries AS f
   WHERE f.appointment_id = _appointment_id AND f.kind = 'income' FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.finance_entries
      (shop_id, category_id, kind, amount_cents, pago_online_cents, payment_method, description, entry_date,
       appointment_id, external_ref)
    VALUES
      (a.shop_id, private.brizu_categoria_do_livro(a.shop_id, 'Sinal retido', 'income', '#f59e0b'), 'income',
       v_ficou, v_ficou, 'online',
       CASE a.status WHEN 'no_show' THEN 'Valor retido na falta' ELSE 'Valor retido no cancelamento' END,
       private.brizu_dia_da_loja(a.shop_id, statement_timestamp()), _appointment_id, 'retido:' || _appointment_id);
    RETURN;
  END IF;
  -- a receita que já existia (concluído ou comanda) é outra coisa; a do retido acompanha o que ficou
  IF l.external_ref IS DISTINCT FROM 'retido:' || _appointment_id OR l.comanda_id IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(f.amount_cents), 0) INTO v_devolvido
    FROM public.finance_entries AS f WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
  IF v_ficou + v_devolvido > l.amount_cents THEN
    INSERT INTO public.brizu_historico_do_livro
      (shop_id, lancamento_id, appointment_id, motivo, valor_antes_cents, dia_antes, descricao_antes,
       categoria_antes_id, forma_antes, valor_depois_cents, dia_depois, feito_por)
    VALUES
      (l.shop_id, l.id, _appointment_id, 'retido_corrigido', l.amount_cents, l.entry_date, l.description,
       l.category_id, l.payment_method, v_ficou + v_devolvido, l.entry_date, auth.uid());
    UPDATE public.finance_entries AS f
       SET amount_cents = v_ficou + v_devolvido, pago_online_cents = v_ficou + v_devolvido
     WHERE f.id = l.id;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.brizu_reter_pago_online(uuid) IS
  'Lança como receita, sem comissão nem pontos, o que ficou com a loja num atendimento cancelado ou em falta (pago menos devolvido menos devolução pedida). Ponto único das duas regras; reversível pela dona.';
REVOKE ALL ON FUNCTION private.brizu_reter_pago_online(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_valor_retido_segue_o_atendimento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NEW.status IN ('canceled', 'no_show') THEN
    PERFORM private.brizu_reter_pago_online(NEW.id);
    RETURN NULL;
  END IF;
  -- falta desfeita ou cancelado reativado: o valor volta a ser sinal
  PERFORM private.brizu_travar_pago_online(NEW.id);
  SELECT f.id INTO v_id FROM public.finance_entries AS f
   WHERE f.appointment_id = NEW.id AND f.external_ref = 'retido:' || NEW.id AND f.comanda_id IS NULL;
  IF FOUND THEN
    PERFORM private.brizu_tirar_do_livro(v_id, NEW.id, NULL, 0, 'retido_desfeito');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_valor_retido_segue_o_atendimento() FROM PUBLIC, anon, authenticated, service_role;
-- o nome vem antes de trg_*: ao concluir direto uma falta, o retido sai antes de a conclusão lançar
CREATE TRIGGER brizu_valor_retido_segue_o_atendimento
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN ((NEW.status IN ('canceled', 'no_show')) IS DISTINCT FROM (OLD.status IN ('canceled', 'no_show')))
  EXECUTE FUNCTION private.brizu_valor_retido_segue_o_atendimento();

-- a comanda aberta de um atendimento que não vai acontecer. A trava dela vem depois da do atendimento, como no fechamento
CREATE OR REPLACE FUNCTION private.brizu_comanda_do_atendimento_coerente() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.appointment_id IS NULL THEN
    -- cancelado ou em falta, o atendimento solta a comanda (brizu_soltar_comanda); fora disso o vínculo não muda
    IF TG_OP = 'UPDATE' AND OLD.appointment_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.appointments AS a
                    WHERE a.id = OLD.appointment_id AND NOT (a.status IN ('canceled', 'no_show') AND OLD.status = 'open')) THEN
      RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.appointment_id IS DISTINCT FROM OLD.appointment_id THEN
    RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.id = NEW.appointment_id AND a.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'atendimento_de_outra_loja' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.brizu_soltar_comanda(_appointment_id uuid, _service_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_comanda uuid;
BEGIN
  SELECT c.id INTO v_comanda FROM public.comandas AS c
   WHERE c.appointment_id = _appointment_id AND c.status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- um item só, o primeiro: outro igual foi incluído à parte (o corte do acompanhante) e continua devido
  DELETE FROM public.comanda_items AS i
   WHERE i.id = (SELECT s.id FROM public.comanda_items AS s
                  WHERE s.comanda_id = v_comanda AND s.kind = 'service' AND s.service_id IS NOT DISTINCT FROM _service_id
                  ORDER BY s.created_at, s.id LIMIT 1);
  IF EXISTS (SELECT 1 FROM public.comanda_items AS i WHERE i.comanda_id = v_comanda) THEN
    UPDATE public.comandas AS c SET appointment_id = NULL, updated_at = statement_timestamp() WHERE c.id = v_comanda;
  ELSE
    UPDATE public.comandas AS c
       SET status = 'canceled', closed_at = statement_timestamp(), updated_at = statement_timestamp()
     WHERE c.id = v_comanda;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.brizu_soltar_comanda(uuid, uuid) IS
  'Tira o serviço do atendimento cancelado ou em falta da comanda aberta. Sem mais nada, a comanda é cancelada; com produto ou outro serviço, segue aberta como venda avulsa, sem o vínculo.';
REVOKE ALL ON FUNCTION private.brizu_soltar_comanda(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_comanda_sai_com_o_atendimento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  PERFORM private.brizu_soltar_comanda(NEW.id, NEW.service_id);
  RETURN NULL;
END;
$$;
-- as que já estavam abertas assim, para fecharem pela regra nova
DO $$
BEGIN
  PERFORM private.brizu_soltar_comanda(a.id, a.service_id)
     FROM public.comandas AS c JOIN public.appointments AS a ON a.id = c.appointment_id
    WHERE c.status = 'open' AND a.status IN ('canceled', 'no_show');
END $$;

-- 5) a devolução no livro. Uma conta só: a parte online lançada, menos as devoluções lançadas, nunca passa do que a
--    loja ainda tem do cliente. Serve à parcial, à sobra (sai antes) e ao estorno desfeito pela Stripe.
--    Quem chama já segura atendimento e pagamento
--    O que a dona decidiu manter depois de uma devolução falhar (ficou:<estorno>, seção 10) é receita também
CREATE FUNCTION private.brizu_online_com_a_loja(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- só o confirmado: a devolução pedida ainda não saiu. Contestado conta como está até a 003310, para uma
  -- devolução ao lado dele não lançar o que é da contestação
  SELECT coalesce(sum(p.amount_cents - p.refunded_cents), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
$$;
REVOKE ALL ON FUNCTION private.brizu_online_com_a_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_mantido_no_livro(_appointment_id uuid)
    RETURNS TABLE (lancamento_id uuid, valor_cents integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT f.id, f.amount_cents
    FROM public.customer_payments AS p
    JOIN public.customer_payment_refunds AS r ON r.payment_id = p.id
    JOIN public.finance_entries AS f ON f.shop_id = p.shop_id AND f.external_ref = 'ficou:' || r.id
   -- a que é a própria receita do atendimento (seção 10) já é contada como tal
   WHERE p.appointment_id = _appointment_id AND f.appointment_id IS NULL
$$;
REVOKE ALL ON FUNCTION private.brizu_mantido_no_livro(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_acertar_devolucoes(_appointment_id uuid, _refund_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  l public.finance_entries%ROWTYPE;
  d record;
  v_com_a_loja integer;
  v_online integer;
  v_lancado integer;
  v_diferenca integer;
BEGIN
  SELECT f.* INTO l FROM public.finance_entries AS f
   WHERE f.appointment_id = _appointment_id AND f.kind = 'income' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN; -- nunca virou receita: nada a devolver no livro
  END IF;
  v_com_a_loja := private.brizu_online_com_a_loja(_appointment_id);
  SELECT l.pago_online_cents + coalesce(sum(m.valor_cents), 0) INTO v_online
    FROM private.brizu_mantido_no_livro(_appointment_id) AS m;
  SELECT coalesce(sum(f.amount_cents), 0) INTO v_lancado
    FROM public.finance_entries AS f
   WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
  v_diferenca := greatest(v_online - v_com_a_loja, 0) - v_lancado;

  IF v_diferenca > 0 THEN
    INSERT INTO public.finance_entries
      (shop_id, category_id, kind, amount_cents, payment_method, description, entry_date, created_by,
       external_ref, devolve_receita_id)
    SELECT l.shop_id, private.brizu_categoria_do_livro(l.shop_id, 'Devoluções', 'expense', '#f97316'), 'expense',
           v_diferenca, 'online', 'Devolução ao cliente',
           private.brizu_dia_da_loja(l.shop_id, statement_timestamp()), r.requested_by,
           'estorno:' || r.id, l.id
      FROM public.customer_payment_refunds AS r
     WHERE r.id = _refund_id;
    RETURN;
  END IF;

  -- o dinheiro voltou para a loja: sai primeiro a linha deste estorno, depois as mais novas
  FOR d IN
    SELECT f.id, f.amount_cents FROM public.finance_entries AS f
     WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%'
     ORDER BY (f.external_ref = 'estorno:' || _refund_id) DESC, f.created_at DESC, f.id
  LOOP
    EXIT WHEN v_diferenca >= 0;
    PERFORM private.brizu_tirar_do_livro(d.id, _appointment_id, l.comanda_id,
      greatest(d.amount_cents + v_diferenca, 0), 'devolucao_desfeita');
    v_diferenca := v_diferenca + d.amount_cents;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_acertar_devolucoes(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_aplicar_estorno(_refund_id uuid, _stripe_refund_id text, _stripe_status text, _amount_cents integer, _failure_reason text, _payment_intent text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r public.customer_payment_refunds%ROWTYPE;
  p public.customer_payments%ROWTYPE;
  novo text;
  total integer;
  recalcula boolean;
  v_atendimento uuid;
BEGIN
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_FOUND';
  END IF;
  -- o livro aponta para o atendimento, e cancelar ou cobrar trava o atendimento ANTES do pagamento:
  -- aqui também, para os dois não se cruzarem
  SELECT c.appointment_id INTO v_atendimento FROM public.customer_payments AS c WHERE c.id = r.payment_id;
  IF v_atendimento IS NOT NULL THEN
    PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR NO KEY UPDATE;
  END IF;
  -- mesma ordem de trava da reserva (pagamento, depois estorno): sem deadlock
  SELECT * INTO p FROM public.customer_payments WHERE customer_payments.id = r.payment_id FOR UPDATE;
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id FOR UPDATE;

  IF _payment_intent IS NOT NULL AND _payment_intent IS DISTINCT FROM p.provider_payment_id THEN
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_status <> 'nao_criado' AND _payment_intent IS NULL THEN
    -- estado vindo da Stripe tem de dizer de qual cobrança é
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_refund_id IS NOT NULL AND r.stripe_refund_id IS NOT NULL
     AND r.stripe_refund_id <> _stripe_refund_id THEN
    RAISE EXCEPTION 'REFUND_STRIPE_ID_MISMATCH';
  END IF;
  IF _amount_cents IS NOT NULL AND _amount_cents <> r.amount_cents THEN
    RAISE EXCEPTION 'REFUND_AMOUNT_MISMATCH';
  END IF;

  novo := CASE _stripe_status
    WHEN 'succeeded' THEN 'SUCCEEDED'
    WHEN 'failed' THEN 'FAILED'
    WHEN 'canceled' THEN 'CANCELED'
    WHEN 'nao_criado' THEN 'FAILED'
    WHEN 'pending' THEN 'PENDING'
    WHEN 'requires_action' THEN 'PENDING'
    ELSE NULL
  END;
  IF novo IS NULL THEN
    RETURN r.status; -- estado desconhecido: nada muda
  END IF;

  -- 'nao_criado' só fecha reserva que nunca chegou à Stripe
  IF _stripe_status = 'nao_criado' AND (r.status <> 'RESERVED' OR r.stripe_refund_id IS NOT NULL) THEN
    RETURN r.status;
  END IF;

  recalcula := p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED');

  IF novo = 'SUCCEEDED' THEN
    IF r.status = 'SUCCEEDED' THEN
      RETURN r.status;
    END IF;
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NOT NULL THEN
      -- fechado pela própria Stripe: ela não confirma estorno que deu como falho
      RETURN r.status;
    END IF;
    -- RESERVED/PENDING, ou reserva fechada como 'nao_criado' que a Stripe acabou
    -- criando (chamada que demorou): o dinheiro saiu, conta se couber no saldo.
    -- As outras devoluções pedidas não entram na conta: esta já é fato, e recusá-la deixaria o livro dizendo que o
    -- dinheiro ficou. Se uma delas também passar do pago, quem recusa é a Stripe, e aqui o REFUND_OVER_BALANCE
    total := p.refunded_cents + r.amount_cents;
    IF total > p.amount_cents THEN
      RAISE EXCEPTION 'REFUND_OVER_BALANCE';
    END IF;
    UPDATE public.customer_payments
       SET refunded_cents = total,
           status = CASE
             WHEN NOT recalcula THEN customer_payments.status
             WHEN total >= p.amount_cents THEN 'REFUNDED'
             ELSE 'PARTIALLY_REFUNDED'
           END,
           updated_at = now()
     WHERE customer_payments.id = p.id;
  ELSIF novo IN ('FAILED', 'CANCELED') THEN
    IF r.status IN ('FAILED', 'CANCELED') THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o dinheiro voltou ao saldo da cobrança
      total := GREATEST(p.refunded_cents - r.amount_cents, 0);
      UPDATE public.customer_payments
         SET refunded_cents = total,
             status = CASE
               WHEN NOT recalcula THEN customer_payments.status
               WHEN total = 0 THEN 'PAID'
               ELSE 'PARTIALLY_REFUNDED'
             END,
             updated_at = now()
       WHERE customer_payments.id = p.id;
    END IF;
  ELSE
    -- PENDING. Reserva fechada como 'nao_criado' (FAILED/CANCELED sem id da
    -- Stripe) que a Stripe acabou criando: o dinheiro está saindo, então ela
    -- REABRE como PENDING e volta a segurar o saldo, se ainda couber; senão,
    -- REFUND_OVER_BALANCE (alerta). Sem isto, o id ficava gravado numa reserva
    -- FAILED e o 'succeeded' seguinte era ignorado: estorno fora do livro.
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NULL THEN
      SELECT COALESCE(SUM(x.amount_cents), 0) INTO total
        FROM public.customer_payment_refunds x
       WHERE x.payment_id = p.id AND x.status IN ('RESERVED', 'PENDING');
      IF p.refunded_cents + total + r.amount_cents > p.amount_cents THEN
        RAISE EXCEPTION 'REFUND_OVER_BALANCE';
      END IF;
      -- segue para a gravação de PENDING abaixo
    ELSIF r.status <> 'RESERVED' THEN
      UPDATE public.customer_payment_refunds
         SET stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
             updated_at = now()
       WHERE customer_payment_refunds.id = r.id AND customer_payment_refunds.stripe_refund_id IS NULL;
      RETURN r.status;
    END IF;
  END IF;

  UPDATE public.customer_payment_refunds
     SET status = novo,
         stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
         failure_reason = CASE WHEN novo IN ('FAILED', 'CANCELED') THEN _failure_reason ELSE NULL END,
         -- mudou de estado: "ficar com o valor" valia para a falha anterior
         conferida_em = NULL,
         conferida_por = NULL,
         updated_at = now()
   WHERE customer_payment_refunds.id = r.id;
  -- o livro acompanha o dinheiro na mesma transação
  IF v_atendimento IS NOT NULL AND novo IN ('SUCCEEDED', 'FAILED', 'CANCELED') THEN
    PERFORM private.brizu_acertar_devolucoes(v_atendimento, r.id);
    -- não saiu: num cancelado ou falta, o valor ficou com a loja
    IF novo <> 'SUCCEEDED' THEN
      PERFORM private.brizu_reter_pago_online(v_atendimento);
    END IF;
  END IF;
  RETURN novo;
END;
$function$;

-- 6) a receita que a comanda assume é recalculada com o que entrou de fato, e a que sai do livro não deixa
--    devolução para trás
CREATE FUNCTION private.brizu_devolucoes_saem_com_a_receita() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN SELECT f.id FROM public.finance_entries AS f WHERE f.devolve_receita_id = OLD.id
              UNION ALL SELECT m.lancamento_id FROM private.brizu_mantido_no_livro(OLD.appointment_id) AS m LOOP
    PERFORM private.brizu_tirar_do_livro(v_id, OLD.appointment_id,
      CASE WHEN TG_OP = 'UPDATE' THEN NEW.comanda_id ELSE OLD.comanda_id END, 0,
      CASE WHEN TG_OP = 'UPDATE' THEN 'comanda_refez_devolucao' ELSE 'receita_saiu' END);
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_devolucoes_saem_com_a_receita() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_devolucoes_saem_com_a_comanda
  AFTER UPDATE OF comanda_id ON public.finance_entries
  FOR EACH ROW WHEN (NEW.kind = 'income' AND OLD.comanda_id IS NULL AND NEW.comanda_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_devolucoes_saem_com_a_receita();
CREATE TRIGGER brizu_devolucoes_saem_com_a_receita
  AFTER DELETE ON public.finance_entries
  FOR EACH ROW WHEN (OLD.kind = 'income')
  EXECUTE FUNCTION private.brizu_devolucoes_saem_com_a_receita();

-- 7) a cobrança da falta desconta o retido
CREATE OR REPLACE FUNCTION public.brizu_gravar_evento_de_falta(_appointment_id uuid, _service_value numeric, _charge_percent integer, _charge_amount numeric, _reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _apt record;
  _evt record;
  _tem_evento boolean;
  _id uuid;
  _percent_agora integer;
  _retido integer;
  _situacao text;
BEGIN
  IF _charge_amount IS NULL OR _charge_amount < 0 OR _charge_percent IS NULL
     OR _charge_percent < 0 OR _service_value IS NULL OR _service_value < 0 THEN
    RAISE EXCEPTION 'valores da falta inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.service_id, a.starts_at, a.status,
         a.price
    INTO _apt
    FROM public.appointments a
   WHERE a.id = _appointment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  SELECT e.id, e.charge_amount, e.charge_percent, e.desfeita_em, e.motivo_desfeita, e.notes
    INTO _evt
    FROM public.barber_no_show_events e
   WHERE e.appointment_id = _apt.id
   FOR UPDATE;
  _tem_evento := FOUND;

  -- já registrada (não desfeita): devolve o valor GRAVADO
  IF _tem_evento AND _evt.desfeita_em IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'event_id', _evt.id, 'ja_registrada', true,
      'charge_amount', _evt.charge_amount, 'charge_percent', _evt.charge_percent);
  END IF;

  -- só grava para atendimento que ESTÁ em falta (lido com a trava)
  IF _apt.status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ESTA_EM_FALTA');
  END IF;

  -- compara-e-troca do VALOR: preço (atendimento travado) e política (FOR SHARE,
  -- com a trava consultiva da loja que também serializa a criação da primeira
  -- política) relidos aqui; se mudaram desde a leitura do chamador, VALOR_MUDOU
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _apt.shop_id::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent_agora
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _apt.shop_id
   FOR SHARE;
  IF NOT FOUND THEN
    _percent_agora := 0;
  END IF;
  IF coalesce(_apt.price, 0) <> _service_value OR _percent_agora <> _charge_percent THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_MUDOU');
  END IF;
  -- o valor também é conferido, pela regra única
  IF _charge_amount <> public.brizu_valor_da_falta(_service_value, _charge_percent) THEN
    RAISE EXCEPTION 'valor da falta não confere com preço x percentual' USING ERRCODE = '22023';
  END IF;

  -- o que a loja já reteve online desconta: cobra só o que falta, e se o retido cobre não há cobrança
  _retido := private.brizu_travar_pago_online(_apt.id);
  _situacao := CASE WHEN _charge_amount > 0 AND _retido >= round(_charge_amount * 100) THEN 'waived' ELSE 'registered' END;
  _charge_amount := round(greatest(round(_charge_amount * 100) - _retido, 0) / 100, 2);

  IF _tem_evento THEN
    -- falta desfeita e marcada de novo: reabre a MESMA linha (índice único), com o
    -- valor de agora; o registro do desfazer vai para notes
    PERFORM set_config('brizu.desfazendo_falta', 'on', true);
    UPDATE public.barber_no_show_events
       SET charge_status = _situacao,
           sinal_retido_cents = _retido,
           service_value = _service_value,
           charge_percent = _charge_percent,
           charge_amount = _charge_amount,
           scheduled_at = _apt.starts_at,
           reason = _reason,
           notes = concat_ws(E'\n', nullif(_evt.notes, ''),
                     'Falta desfeita em ' || _evt.desfeita_em::text || ': '
                     || coalesce(_evt.motivo_desfeita, '')),
           desfeita_em = NULL,
           desfeita_por = NULL,
           motivo_desfeita = NULL,
           stripe_error = NULL,
           updated_at = now()
     WHERE id = _evt.id;
    PERFORM set_config('brizu.desfazendo_falta', '', true);
    _id := _evt.id;
  ELSE
    INSERT INTO public.barber_no_show_events (
      shop_id, appointment_id, client_id, professional_id, service_id, scheduled_at,
      service_value, charge_percent, charge_amount, charge_status, reason, sinal_retido_cents
    ) VALUES (
      _apt.shop_id, _apt.id, _apt.client_id, _apt.professional_id, _apt.service_id,
      _apt.starts_at, _service_value, _charge_percent, _charge_amount, _situacao, _reason, _retido
    )
    RETURNING id INTO _id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'event_id', _id, 'ja_registrada', false,
    'charge_amount', _charge_amount, 'charge_percent', _charge_percent);
END;
$function$;

-- o que a prévia da falta mostra. Só o servidor chama, depois de conferir quem pede
CREATE FUNCTION public.brizu_sinal_do_atendimento(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT private.brizu_pago_online_do_atendimento(_appointment_id);
$$;
COMMENT ON FUNCTION public.brizu_sinal_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento (private.brizu_pago_online_do_atendimento), para a prévia da falta. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_sinal_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sinal_do_atendimento(uuid) TO service_role;

-- 8) cancelar e devolver: a decisão é gravada com o cancelamento. O servidor pede à Stripe em seguida, com a mesma
--    chave; se ele cair no meio, a varredura conclui a reserva
CREATE FUNCTION public.brizu_cancelar_e_devolver(_appointment_id uuid, _payment_id uuid, _saldo_cents integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_saldo integer;
  v_criado boolean;
  v_ok boolean;
  v_erro text;
BEGIN
  SELECT p.* INTO a FROM public.appointments AS p WHERE p.id = _appointment_id FOR UPDATE;
  -- sem atendimento e sem permissão respondem igual: não revela o que existe
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(a.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF a.status = 'canceled' THEN
    -- outra pessoa pode ter escolhido manter o valor: não devolve agora
    RETURN jsonb_build_object('ok', true, 'code', 'JA_CANCELADO');
  END IF;
  IF a.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO');
  END IF;

  -- trava primeiro e lê depois: o saldo lido junto com a espera seria o de antes de um estorno que acabou de entrar
  PERFORM 1 FROM public.customer_payments AS p
   WHERE p.id = _payment_id AND p.appointment_id = _appointment_id AND p.shop_id = a.shop_id FOR UPDATE;
  SELECT p.amount_cents - p.refunded_cents - coalesce((
           SELECT sum(e.amount_cents) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0)
    INTO v_saldo
    FROM public.customer_payments AS p
   WHERE p.id = _payment_id AND p.appointment_id = _appointment_id AND p.shop_id = a.shop_id
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED');
  -- devolve só o valor que a pessoa leu na tela
  IF v_saldo IS NULL OR v_saldo <= 0 OR v_saldo IS DISTINCT FROM _saldo_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_MUDOU');
  END IF;
  -- só cancela com uma devolução NOVA. A chave já usada (cancelou, a devolução falhou e o atendimento voltou)
  -- devolveria a reserva antiga e fechada: cancelaria sem devolver
  BEGIN
    SELECT r.criado INTO v_criado FROM public.brizu_reservar_estorno(_payment_id, _saldo_cents,
      _payment_id || ':cancelamento:' || _appointment_id || ':' || _payment_id, auth.uid(), true) AS r;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'IDEMPOTENCY_KEY_REUSED' THEN
      RAISE;
    END IF;
  END;
  IF v_criado IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DEVOLUCAO_JA_PEDIDA');
  END IF;

  SELECT c.ok, c.error INTO v_ok, v_erro FROM public.cancel_appointment(_appointment_id, 'cancelado pela equipe') AS c;
  IF v_ok IS NOT TRUE THEN
    -- desfaz também a reserva: nunca devolver sem cancelar
    RAISE EXCEPTION 'cancelar_e_devolver: %', coalesce(v_erro, 'sem resposta');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_cancelar_e_devolver(uuid, uuid, integer) IS
  'Cancela o atendimento e reserva a devolução do valor lido na tela, na mesma transação. Só a dona e a sócia (brizu_dona_da_loja).';
REVOKE ALL ON FUNCTION public.brizu_cancelar_e_devolver(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_e_devolver(uuid, uuid, integer) TO authenticated;

-- 9) a sócia também devolve (decisão da dona, 25/12): lê o pagamento que a tela do estorno mostra
DROP POLICY "customer_payments: primary owner read" ON public.customer_payments;
CREATE POLICY "customer_payments: dona e socia leem" ON public.customer_payments
  FOR SELECT TO authenticated USING (public.brizu_dona_da_loja(shop_id, auth.uid()));
DROP POLICY "customer_payment_refunds: primary owner read" ON public.customer_payment_refunds;
CREATE POLICY "customer_payment_refunds: dona e socia leem" ON public.customer_payment_refunds
  FOR SELECT TO authenticated USING (public.brizu_dona_da_loja(shop_id, auth.uid()));

-- 10) devolução que falhou e ninguém refez: o dinheiro ficou no estabelecimento sem ninguém saber
ALTER TABLE public.customer_payment_refunds
  ADD COLUMN conferida_em timestamptz,
  ADD COLUMN conferida_por uuid;
COMMENT ON COLUMN public.customer_payment_refunds.conferida_em IS
  'Quando a dona ou a sócia decidiu ficar com o valor de uma devolução que falhou. Some do aviso à gestão.';
CREATE INDEX customer_payment_refunds_falhas_idx ON public.customer_payment_refunds (shop_id)
  WHERE status IN ('FAILED', 'CANCELED') AND conferida_em IS NULL;

-- o online que ficou com a loja e não está em receita nenhuma, e quanto dele cabe na receita que já existe.
--   fora_cents: sem contar o que ainda está sendo devolvido. Atendimento em aberto sem receita: é sinal, dá zero;
--   cabe_cents: concluído sem comanda, o livro já tem o preço inteiro, suposto recebido no balcão. O que chegou online
--     é esse mesmo preço, até o total. Com a comanda fechada houve recebimento no balcão, e o valor é outro dinheiro.
CREATE FUNCTION private.brizu_online_fora_do_livro(_appointment_id uuid)
    RETURNS TABLE (receita_id uuid, fora_cents integer, cabe_cents integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT f.id,
         CASE WHEN f.id IS NULL AND a.status <> 'completed' AND NOT private.brizu_comanda_fechada_cobra(a.id) THEN 0
              ELSE greatest(0, private.brizu_online_com_a_loja(a.id) - coalesce(f.pago_online_cents, 0)
                - (SELECT coalesce(sum(e.amount_cents), 0) FROM public.customer_payment_refunds AS e
                     JOIN public.customer_payments AS p ON p.id = e.payment_id
                    WHERE p.appointment_id = a.id AND e.status IN ('RESERVED', 'PENDING'))
                - (SELECT coalesce(sum(m.valor_cents), 0) FROM private.brizu_mantido_no_livro(a.id) AS m)
                + (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries AS d
                    WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%'))
         END::integer,
         CASE WHEN f.comanda_id IS NULL THEN coalesce(f.amount_cents - f.pago_online_cents, 0) ELSE 0 END
    FROM public.appointments AS a
    LEFT JOIN public.finance_entries AS f ON f.appointment_id = a.id AND f.kind = 'income'
   WHERE a.id = _appointment_id
$$;
COMMENT ON FUNCTION private.brizu_online_fora_do_livro(uuid) IS
  'O pago online que ficou com a loja e não está em receita nenhuma (fora_cents), e quanto dele é o preço que a conclusão já lançou (cabe_cents). Usada no aviso e em "Ficar com o valor".';
REVOKE ALL ON FUNCTION private.brizu_online_fora_do_livro(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_devolucoes_que_falharam(_shop_id uuid)
    RETURNS TABLE (estorno_id uuid, pagamento_id uuid, atendimento_id uuid, cliente text, inicio timestamptz,
                   situacao text, valor_cents integer, fora_do_livro_cents integer, pode_devolver boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT r.id, p.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, a.status::text,
         least(r.amount_cents, p.amount_cents - p.refunded_cents),
         -- só o que entraria como receita NOVA: o que cabe na que já existe não muda o total do Financeiro
         coalesce(greatest(least(r.amount_cents, o.fora_cents) - o.cabe_cents, 0), 0),
         public.brizu_dona_da_loja(_shop_id, auth.uid())
    FROM public.customer_payment_refunds AS r
    JOIN public.customer_payments AS p ON p.id = r.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
    LEFT JOIN LATERAL private.brizu_online_fora_do_livro(a.id) AS o ON true
   WHERE r.shop_id = _shop_id AND r.status IN ('FAILED', 'CANCELED') AND r.conferida_em IS NULL
     AND public.is_shop_manager(_shop_id, auth.uid())
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED') AND p.amount_cents > p.refunded_cents
     -- quem tentou de novo depois da falha já sabe: vale a última tentativa
     AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds AS n
                      WHERE n.payment_id = r.payment_id AND n.id <> r.id AND n.created_at > r.updated_at)
   ORDER BY r.updated_at DESC, r.id
$$;
COMMENT ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) IS
  'Devoluções online que falharam, com o dinheiro ainda no estabelecimento e sem nova tentativa. Lê a gestão; pode_devolver só para a dona e a sócia.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) TO authenticated;

CREATE FUNCTION public.brizu_ficar_com_o_valor(_estorno_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  r public.customer_payment_refunds%ROWTYPE;
  v_atendimento uuid;
  o record;
  v_fora integer;
  v_cabe integer;
BEGIN
  SELECT e.* INTO r FROM public.customer_payment_refunds AS e WHERE e.id = _estorno_id;
  IF NOT FOUND OR public.brizu_dona_da_loja(r.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN false;
  END IF;
  -- a mesma ordem de sempre: atendimento, pagamento, estorno, receita
  SELECT p.appointment_id INTO v_atendimento FROM public.customer_payments AS p WHERE p.id = r.payment_id;
  PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    -- sem o atendimento, o livro não sabe o que já entrou por ele: nada muda e o aviso continua, para devolver. Nenhum
    -- caminho do app cria pagamento sem atendimento nem apaga atendimento
    RETURN false;
  END IF;
  PERFORM 1 FROM public.customer_payments AS p WHERE p.id = r.payment_id FOR UPDATE;
  UPDATE public.customer_payment_refunds AS e SET conferida_em = now(), conferida_por = auth.uid()
   WHERE e.id = _estorno_id AND e.status IN ('FAILED', 'CANCELED') AND e.conferida_em IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT * INTO o FROM private.brizu_online_fora_do_livro(v_atendimento);
  v_fora := least(r.amount_cents, o.fora_cents);
  v_cabe := least(v_fora, o.cabe_cents);
  IF v_cabe > 0 THEN
    UPDATE public.finance_entries AS f
       SET pago_online_cents = f.pago_online_cents + v_cabe,
           payment_method = CASE WHEN f.pago_online_cents + v_cabe = f.amount_cents THEN 'online' ELSE f.payment_method END
     WHERE f.id = o.receita_id;
  END IF;
  IF v_fora > v_cabe THEN
    INSERT INTO public.finance_entries
      (shop_id, category_id, kind, amount_cents, pago_online_cents, payment_method, description, entry_date,
       created_by, appointment_id, external_ref)
    VALUES
      (r.shop_id, private.brizu_categoria_do_livro(r.shop_id, 'Sinal retido', 'income', '#f59e0b'), 'income',
       v_fora - v_cabe, v_fora - v_cabe, 'online', 'Valor online mantido depois de a devolução falhar',
       private.brizu_dia_da_loja(r.shop_id, statement_timestamp()), auth.uid(),
       -- sem receita (comanda com 100% de desconto), esta passa a ser a do atendimento: a devolução a acha
       CASE WHEN o.receita_id IS NULL THEN v_atendimento END, 'ficou:' || r.id);
  END IF;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_ficar_com_o_valor(uuid) IS
  'A dona ou a sócia decide não refazer uma devolução que falhou: sai do aviso à gestão, e o valor que não estava em receita nenhuma entra na mesma transação: primeiro como parte online do preço que a conclusão já lançou, e só o que passar, como receita do dia.';
REVOKE ALL ON FUNCTION public.brizu_ficar_com_o_valor(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ficar_com_o_valor(uuid) TO authenticated;

COMMIT;
