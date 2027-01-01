-- Contestação de pagamento registrada e avisada (3310, fatia A).
--
-- Antes: nenhum evento de contestação da Stripe era tratado. O pagamento seguia como pago, "Estornar" continuava
-- aberto e a dona só sabia se olhasse a Stripe. A comanda tratava pagamento contestado como dinheiro perdido, mas o
-- status CHARGEBACK nunca era gravado.
--
-- Agora:
--   - cada contestação é uma linha, pelo id da Stripe. A situação vem sempre da leitura da Stripe, com a hora da leitura:
--     a repetida não duplica, e a leitura antiga que chega atrasada não apaga a nova;
--   - contestação aberta ou perdida deixa o pagamento CHARGEBACK; quando não sobra nenhuma, ele volta ao estado que o já
--     devolvido manda. A consulta do banco (warning_*) avisa e não muda nada;
--   - o livro acompanha o dinheiro do estabelecimento. Na cobrança de destino, a Stripe tira o valor contestado da conta
--     da PLATAFORMA; o repasse só volta se for revertido. Por isso o contestado continua valendo na comanda, na conclusão
--     e no retido, e nada aqui lança nem tira receita. A reversão do repasse é a 20261124003396;
--   - contestação aberta trava "Estornar" (brizu_reservar_estorno já recusa CHARGEBACK) e "Ficar com o valor". Perdida, o
--     banco já devolveu ao cliente: só resta registrar que o valor ficou;
--   - a dona e a sócia veem valor, atendimento, prazo e resultado. O motivo do banco e dado de cartão não são guardados.
--
-- Ordem das travas, a mesma da 20261124003156: atendimento, pagamento, contestação.
-- Fora: estorno feito no painel da Stripe (fatia B); quem paga a contestação perdida (20261124003396).
-- Desfazer: docs/deploy/rollback/20261124003310-desfaz-contestacao-registrada.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) o registro. Só as funções daqui leem e gravam
CREATE TABLE public.customer_payment_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.customer_payments (id),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  stripe_dispute_id text NOT NULL UNIQUE,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  stripe_status text NOT NULL,
  situacao text NOT NULL CHECK (situacao IN ('consulta', 'aberta', 'ganha', 'perdida', 'encerrada')),
  prazo timestamptz,
  aberta_em timestamptz NOT NULL,
  encerrada_em timestamptz,
  lida_em timestamptz NOT NULL,
  conferir_em timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_payment_disputes_encerrada_com_data
    CHECK ((situacao IN ('ganha', 'perdida', 'encerrada')) = (encerrada_em IS NOT NULL))
);
CREATE INDEX customer_payment_disputes_payment_idx ON public.customer_payment_disputes (payment_id);
CREATE INDEX customer_payment_disputes_shop_idx ON public.customer_payment_disputes (shop_id);
CREATE INDEX customer_payment_disputes_conferir_idx ON public.customer_payment_disputes (conferir_em);
COMMENT ON TABLE public.customer_payment_disputes IS
  'Contestações da cobrança online do cliente final, uma por id da Stripe. Escrita só por brizu_registrar_contestacao; leitura da dona e da sócia por brizu_contestacoes_da_loja.';
COMMENT ON COLUMN public.customer_payment_disputes.situacao IS
  'consulta: o banco só perguntou (não debita). aberta e perdida deixam o pagamento CHARGEBACK. encerrada: a consulta fechou, ou a contestação foi evitada.';
COMMENT ON COLUMN public.customer_payment_disputes.lida_em IS
  'Quando a Stripe foi lida, antes do pedido. Leitura mais antiga que esta não muda a linha.';
COMMENT ON COLUMN public.customer_payment_disputes.conferir_em IS
  'Quando a varredura relê esta contestação na Stripe, para o caso de o aviso dela se perder.';
ALTER TABLE public.customer_payment_disputes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_payment_disputes FROM PUBLIC, anon, authenticated, service_role;

-- a que decide o que se pode fazer com o pagamento: a aberta manda na perdida; sem nenhuma das duas, NULL
CREATE FUNCTION private.brizu_contestacao_do_pagamento(_payment_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT min(d.situacao) FROM public.customer_payment_disputes AS d
   WHERE d.payment_id = _payment_id AND d.situacao IN ('aberta', 'perdida')
$$;
REVOKE ALL ON FUNCTION private.brizu_contestacao_do_pagamento(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2) grava o que a Stripe respondeu. Sem linha: a cobrança não é do Brizu
CREATE FUNCTION public.brizu_registrar_contestacao(_stripe_dispute_id text, _payment_intent text, _charge text,
    _amount_cents integer, _stripe_status text, _prazo timestamptz, _aberta_em timestamptz, _lida_em timestamptz)
    RETURNS TABLE (pagamento_id uuid, loja_id uuid, situacao text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p public.customer_payments%ROWTYPE;
  v_situacao text;
  v_encerrou boolean;
BEGIN
  SELECT c.* INTO p FROM public.customer_payments AS c
   WHERE c.provider = 'STRIPE' AND (c.provider_payment_id = _payment_intent OR c.provider_charge_id = _charge)
   ORDER BY c.provider_payment_id IS NOT DISTINCT FROM _payment_intent DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.appointments AS a WHERE a.id = p.appointment_id FOR NO KEY UPDATE;
  SELECT c.* INTO p FROM public.customer_payments AS c WHERE c.id = p.id FOR UPDATE;
  IF p.status NOT IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') THEN
    -- a confirmação do pagamento ainda não chegou: quem chama tenta de novo depois dela
    RAISE EXCEPTION 'DISPUTE_PAYMENT_NOT_PAID';
  END IF;

  v_situacao := CASE
    WHEN _stripe_status = 'won' THEN 'ganha'
    WHEN _stripe_status = 'lost' THEN 'perdida'
    WHEN _stripe_status IN ('warning_closed', 'prevented') THEN 'encerrada'
    WHEN starts_with(_stripe_status, 'warning_') THEN 'consulta'
    -- needs_response, under_review e o que a Stripe criar: na dúvida, o valor segue em disputa
    ELSE 'aberta'
  END;
  v_encerrou := v_situacao IN ('ganha', 'perdida', 'encerrada');

  INSERT INTO public.customer_payment_disputes AS d
    (payment_id, shop_id, stripe_dispute_id, amount_cents, stripe_status, situacao, prazo, aberta_em, encerrada_em,
     lida_em, conferir_em)
  VALUES
    (p.id, p.shop_id, _stripe_dispute_id, _amount_cents, _stripe_status, v_situacao, _prazo, _aberta_em,
     CASE WHEN v_encerrou THEN statement_timestamp() END, _lida_em,
     statement_timestamp() + CASE WHEN v_encerrou THEN interval '1 day' ELSE interval '1 hour' END)
  ON CONFLICT (stripe_dispute_id) DO UPDATE
     SET amount_cents = excluded.amount_cents, stripe_status = excluded.stripe_status, situacao = excluded.situacao,
         prazo = excluded.prazo,
         encerrada_em = CASE WHEN d.situacao = excluded.situacao THEN d.encerrada_em ELSE excluded.encerrada_em END,
         lida_em = excluded.lida_em, conferir_em = excluded.conferir_em, updated_at = statement_timestamp()
   WHERE d.payment_id = excluded.payment_id AND d.lida_em <= excluded.lida_em;

  UPDATE public.customer_payments AS c
     SET status = n.novo, updated_at = statement_timestamp()
    FROM (SELECT CASE
             WHEN private.brizu_contestacao_do_pagamento(p.id) IS NOT NULL THEN 'CHARGEBACK'
             WHEN p.refunded_cents >= p.amount_cents THEN 'REFUNDED'
             WHEN p.refunded_cents > 0 THEN 'PARTIALLY_REFUNDED'
             ELSE 'PAID' END AS novo) AS n
   WHERE c.id = p.id AND c.status <> n.novo;

  RETURN QUERY SELECT d.payment_id, d.shop_id, d.situacao FROM public.customer_payment_disputes AS d
    WHERE d.stripe_dispute_id = _stripe_dispute_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_registrar_contestacao(text, text, text, integer, text, timestamptz, timestamptz, timestamptz) IS
  'Grava a contestação como a Stripe respondeu em _lida_em e acerta o status do pagamento. Não mexe no livro. Sem linha: a cobrança não é do Brizu. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_registrar_contestacao(text, text, text, integer, text, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_contestacao(text, text, text, integer, text, timestamptz, timestamptz, timestamptz) TO service_role;

-- 3) o rodízio da varredura. Marca a próxima vez antes de entregar: a que falha sempre não prende a fila
CREATE FUNCTION public.brizu_contestacoes_a_conferir(_limite integer) RETURNS SETOF text
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  UPDATE public.customer_payment_disputes AS d
     SET conferir_em = statement_timestamp()
           + CASE WHEN d.encerrada_em IS NULL THEN interval '1 hour' ELSE interval '1 day' END
   WHERE d.id IN (SELECT x.id FROM public.customer_payment_disputes AS x
                   WHERE x.conferir_em <= statement_timestamp()
                     -- a perdida ainda pode virar ganha por semanas
                     AND (x.encerrada_em IS NULL OR x.encerrada_em > statement_timestamp() - interval '120 days')
                   ORDER BY x.conferir_em LIMIT greatest(_limite, 0) FOR UPDATE SKIP LOCKED)
  RETURNING d.stripe_dispute_id
$$;
COMMENT ON FUNCTION public.brizu_contestacoes_a_conferir(integer) IS
  'Ids da Stripe a reler agora: abertas a cada hora, encerradas uma vez por dia durante 120 dias. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_contestacoes_a_conferir(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contestacoes_a_conferir(integer) TO service_role;

-- 4) o que a dona e a sócia veem. O resultado fica 7 dias
CREATE FUNCTION public.brizu_contestacoes_da_loja(_shop_id uuid)
    RETURNS TABLE (contestacao_id uuid, atendimento_id uuid, cliente text, inicio timestamptz, valor_cents integer,
                   situacao text, pede_provas boolean, provas_ate timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT d.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, d.amount_cents,
         d.situacao, d.stripe_status IN ('needs_response', 'warning_needs_response') AND coalesce(d.prazo > statement_timestamp(), false),
         -- quem responde à Stripe é o Brizu: sobram 3 dias para montar a resposta. Dentro deles, é para hoje
         greatest(d.prazo - interval '3 days', least(d.prazo, statement_timestamp()))
    FROM public.customer_payment_disputes AS d
    JOIN public.customer_payments AS p ON p.id = d.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
   WHERE d.shop_id = _shop_id AND public.brizu_dona_da_loja(_shop_id, auth.uid())
     AND (d.situacao IN ('consulta', 'aberta')
          OR (d.situacao IN ('ganha', 'perdida') AND d.encerrada_em > statement_timestamp() - interval '7 days'))
   ORDER BY d.encerrada_em IS NOT NULL, d.prazo NULLS LAST, d.aberta_em, d.id
$$;
COMMENT ON FUNCTION public.brizu_contestacoes_da_loja(uuid) IS
  'Contestações abertas, consultas do banco e resultados dos últimos 7 dias. Só a dona e a sócia (brizu_dona_da_loja); para os outros, nenhuma linha.';
REVOKE ALL ON FUNCTION public.brizu_contestacoes_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contestacoes_da_loja(uuid) TO authenticated;

-- 5) contestado ainda vale: o repasse não voltou. Antes valia zero, e cobrar tudo de novo pesaria no cliente quando o banco
--    desse razão ao estabelecimento. A tela segue avisando (contestado)
CREATE OR REPLACE FUNCTION private.brizu_pago_online_do_atendimento(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(greatest(p.amount_cents - p.refunded_cents - coalesce((
           SELECT sum(e.amount_cents) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0), 0)), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id
     AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK');
$$;
COMMENT ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento: pago menos devolvido menos devolução pedida. Contestado vale enquanto o repasse não voltar. Conta única da comanda, da conclusão e do caixa.';

-- 6) a devolução que falhou segue no aviso durante a contestação, com a situação dela
DROP FUNCTION public.brizu_devolucoes_que_falharam(uuid);
CREATE FUNCTION public.brizu_devolucoes_que_falharam(_shop_id uuid)
    RETURNS TABLE (estorno_id uuid, pagamento_id uuid, atendimento_id uuid, cliente text, inicio timestamptz,
                   situacao text, valor_cents integer, fora_do_livro_cents integer, pode_devolver boolean, contestacao text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT r.id, p.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, a.status::text,
         least(r.amount_cents, p.amount_cents - p.refunded_cents),
         -- só o que entraria como receita NOVA: o que cabe na que já existe não muda o total do Financeiro
         coalesce(greatest(least(r.amount_cents, o.fora_cents) - o.cabe_cents, 0), 0),
         public.brizu_dona_da_loja(_shop_id, auth.uid()),
         private.brizu_contestacao_do_pagamento(p.id)
    FROM public.customer_payment_refunds AS r
    JOIN public.customer_payments AS p ON p.id = r.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
    LEFT JOIN LATERAL private.brizu_online_fora_do_livro(a.id) AS o ON true
   WHERE r.shop_id = _shop_id AND r.status IN ('FAILED', 'CANCELED') AND r.conferida_em IS NULL
     AND public.is_shop_manager(_shop_id, auth.uid())
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK') AND p.amount_cents > p.refunded_cents
     -- quem tentou de novo depois da falha já sabe: vale a última tentativa
     AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds AS n
                      WHERE n.payment_id = r.payment_id AND n.id <> r.id AND n.created_at > r.updated_at)
   ORDER BY r.updated_at DESC, r.id
$$;
COMMENT ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) IS
  'Devoluções online que falharam, com o dinheiro ainda no estabelecimento e sem nova tentativa. Lê a gestão; pode_devolver só para a dona e a sócia. contestacao: aberta trava a decisão; perdida só deixa ficar com o valor.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_ficar_com_o_valor(_estorno_id uuid) RETURNS boolean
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
  -- com a contestação aberta, o destino do valor ainda é do banco: a decisão espera
  IF private.brizu_contestacao_do_pagamento(r.payment_id) = 'aberta' THEN
    RETURN false;
  END IF;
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

COMMIT;
