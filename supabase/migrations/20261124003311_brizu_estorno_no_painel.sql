-- Estorno feito no painel da Stripe (3310, fatia B).
--
-- Antes: o estorno sem a marca do Brizu virava só um alerta. O pagamento seguia como pago, e o livro não sabia. E a
-- devolução que falhava DEPOIS de sair voltava ao livro como dinheiro do estabelecimento.
--
-- Agora são duas contas por pagamento:
--   - o que o CLIENTE recebeu (refunded_cents): saldo para estornar, situação e comprovante;
--   - o que ficou com o ESTABELECIMENTO: o pago menos o repasse revertido. É a da comanda, da conclusão, do retido e do
--     livro. No estorno pedido pelo app as duas são iguais. No painel, por padrão, o repasse não volta: o Brizu cobriu.
-- Devolução criada na Stripe que falha: o valor volta para a PLATAFORMA, e o repasse precisa ser refeito
-- (docs.stripe.com/connect/destination-charges, "Failed refunds"). O livro só volta depois disso, e até lá "Estornar" e
-- "Ficar com o valor" esperam. Refazer é a 20261124003396. Lido na documentação, a provar na conta de teste (roteiro 1.153).
-- Também: pagamento que chega depois da falta vira valor retido, pela varredura; e a contestação ganha regra de guarda.
--
-- Ordem das travas, a mesma da 20261124003156: atendimento, pagamento, estorno, receita.
-- As funções da 3156, da 3310 e da 1560 mudam só no trecho, a partir da definição em vigor.
-- Desfazer: docs/deploy/rollback/20261124003311-desfaz-estorno-no-painel.sql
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

-- 1) de onde veio o estorno e quanto do repasse voltou
ALTER TABLE public.customer_payment_refunds
  ADD COLUMN origem text NOT NULL DEFAULT 'brizu' CHECK (origem IN ('brizu', 'painel')),
  ADD COLUMN repasse_cents integer CHECK (repasse_cents BETWEEN 0 AND amount_cents),
  ADD COLUMN repasse_refeito_em timestamptz,
  ADD CONSTRAINT customer_payment_refunds_painel_diz_o_repasse CHECK (origem = 'brizu' OR repasse_cents IS NOT NULL);
COMMENT ON COLUMN public.customer_payment_refunds.origem IS
  'brizu: pedido pelo app. painel: feito fora dele, na Stripe, e registrado por brizu_registrar_estorno_do_painel.';
COMMENT ON COLUMN public.customer_payment_refunds.repasse_cents IS
  'Quanto do repasse saiu do estabelecimento com este estorno. NULL: tudo, que é o que o app sempre pede.';
COMMENT ON COLUMN public.customer_payment_refunds.repasse_refeito_em IS
  'Quando o repasse de um estorno que falhou voltou ao estabelecimento. NULL num estorno criado na Stripe que falhou: o valor ainda está com a plataforma.';

-- reaplicada depois de desfeita: a reversão guardou o repasse do painel na chave e escondeu da dona o que ainda está com a
-- plataforma. O app nunca grava conferida_em sem conferida_por, nem chave que comece por "painel:"
UPDATE public.customer_payment_refunds
   SET origem = 'painel', repasse_cents = split_part(idempotency_key, ':', 3)::integer,
       idempotency_key = 'painel:' || stripe_refund_id
 WHERE idempotency_key LIKE 'painel:%:%';
UPDATE public.customer_payment_refunds SET conferida_em = NULL
 WHERE conferida_em IS NOT NULL AND conferida_por IS NULL;

CREATE FUNCTION private.brizu_repasse_a_refazer(_payment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- sem id da Stripe, o estorno nunca saiu: o repasse não foi tocado
  SELECT coalesce(sum(coalesce(r.repasse_cents, r.amount_cents)), 0)::integer
    FROM public.customer_payment_refunds AS r
   WHERE r.payment_id = _payment_id AND r.status IN ('FAILED', 'CANCELED')
     AND r.stripe_refund_id IS NOT NULL AND r.repasse_refeito_em IS NULL
$$;
COMMENT ON FUNCTION private.brizu_repasse_a_refazer(uuid) IS
  'Centavos que saíram do estabelecimento por um estorno que falhou e ainda estão com a plataforma.';
REVOKE ALL ON FUNCTION private.brizu_repasse_a_refazer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o que separa as duas contas: soma o que o Brizu cobriu, tira o que falta refazer
CREATE FUNCTION private.brizu_diferenca_do_repasse(_payment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT (coalesce(sum(r.amount_cents - r.repasse_cents), 0) - private.brizu_repasse_a_refazer(_payment_id))::integer
    FROM public.customer_payment_refunds AS r
   WHERE r.payment_id = _payment_id AND r.status = 'SUCCEEDED' AND r.repasse_cents IS NOT NULL
$$;
REVOKE ALL ON FUNCTION private.brizu_diferenca_do_repasse(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2) as contas do estabelecimento
CREATE OR REPLACE FUNCTION private.brizu_online_com_a_loja(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- só o confirmado: a devolução pedida ainda não saiu. Contestado conta: o repasse não voltou
  SELECT coalesce(sum(p.amount_cents - p.refunded_cents + private.brizu_diferenca_do_repasse(p.id)), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
$$;

CREATE OR REPLACE FUNCTION private.brizu_pago_online_do_atendimento(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(greatest(p.amount_cents - p.refunded_cents + private.brizu_diferenca_do_repasse(p.id) - coalesce((
           SELECT sum(coalesce(e.repasse_cents, e.amount_cents)) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0), 0)), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id
     AND p.provider <> 'LOCAL'
     -- REFUNDED também: o que o Brizu devolveu sem reverter o repasse segue com o estabelecimento
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK');
$$;
COMMENT ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento: pago menos o repasse revertido, menos a devolução pedida. Contestado vale enquanto o repasse não voltar. Conta única da comanda, da conclusão e do caixa.';

SELECT pg_temp.trocar('private.brizu_online_fora_do_livro(uuid)',
  'SELECT coalesce(sum(e.amount_cents), 0) FROM public.customer_payment_refunds AS e',
  'SELECT coalesce(sum(coalesce(e.repasse_cents, e.amount_cents)), 0) FROM public.customer_payment_refunds AS e');

-- 3) aplicar o estado da Stripe
--    a reserva dada como não criada pode aparecer na Stripe já falhada: o repasse saiu, e é preciso saber
SELECT pg_temp.trocar('public.brizu_aplicar_estorno(uuid, text, text, integer, text, text)',
$de$    IF r.status IN ('FAILED', 'CANCELED') THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o dinheiro voltou ao saldo da cobrança$de$,
$para$    IF r.status IN ('FAILED', 'CANCELED') AND (r.stripe_refund_id IS NOT NULL OR _stripe_refund_id IS NULL) THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o cliente não recebeu, e o valor está com a plataforma$para$);
SELECT pg_temp.trocar('public.brizu_aplicar_estorno(uuid, text, text, integer, text, text)',
$de$    -- não saiu: num cancelado ou falta, o valor ficou com a loja
    IF novo <> 'SUCCEEDED' THEN$de$,
$para$    -- não saiu: num cancelado ou falta, o que ficou com a loja é retido
    IF novo <> 'SUCCEEDED' THEN
      -- o cliente não recebeu: a linha que continua no livro diz onde o valor está
      UPDATE public.finance_entries AS f
         SET description = 'Repasse a refazer: a devolução falhou, e o valor está com o Brizu'
       WHERE f.shop_id = r.shop_id AND f.external_ref = 'estorno:' || r.id;$para$);

-- 4) enquanto o repasse não é refeito, um estorno novo tiraria do estabelecimento um valor que não está com ele
SELECT pg_temp.trocar('public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean)',
$de$    RAISE EXCEPTION 'PAYMENT_NOT_REFUNDABLE';
  END IF;$de$,
$para$    RAISE EXCEPTION 'PAYMENT_NOT_REFUNDABLE';
  END IF;
  IF private.brizu_repasse_a_refazer(_payment_id) > 0 THEN
    RAISE EXCEPTION 'REFUND_TRANSFER_PENDING';
  END IF;$para$);
SELECT pg_temp.trocar('public.brizu_cancelar_e_devolver(uuid, uuid, integer)',
$de$    IF SQLERRM <> 'IDEMPOTENCY_KEY_REUSED' THEN$de$,
$para$    IF SQLERRM = 'REFUND_TRANSFER_PENDING' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'REPASSE_A_REFAZER');
    END IF;
    IF SQLERRM <> 'IDEMPOTENCY_KEY_REUSED' THEN$para$);

-- 5) o que a dona decide: só a devolução que ela pediu e cujo valor está com ela
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
$de$AND r.conferida_em IS NULL
$de$,
$para$AND r.conferida_em IS NULL
     AND r.origem = 'brizu' AND (r.stripe_refund_id IS NULL OR r.repasse_refeito_em IS NOT NULL)
$para$);
SELECT pg_temp.trocar('public.brizu_ficar_com_o_valor(uuid)',
$de$AND e.conferida_em IS NULL;$de$,
$para$AND e.conferida_em IS NULL
     AND e.origem = 'brizu' AND (e.stripe_refund_id IS NULL OR e.repasse_refeito_em IS NOT NULL);$para$);

-- 6) grava o estorno do painel como a Stripe respondeu. Sem linha: a cobrança não é do Brizu
CREATE FUNCTION public.brizu_registrar_estorno_do_painel(_stripe_refund_id text, _payment_intent text,
    _amount_cents integer, _stripe_status text, _repasse_cents integer, _motivo text)
    RETURNS TABLE (pagamento_id uuid, loja_id uuid, situacao text, repasse_a_refazer_cents integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p public.customer_payments%ROWTYPE;
  r public.customer_payment_refunds%ROWTYPE;
  v_situacao text;
BEGIN
  SELECT c.* INTO p FROM public.customer_payments AS c
   WHERE c.provider = 'STRIPE' AND c.provider_payment_id = _payment_intent;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.appointments AS a WHERE a.id = p.appointment_id FOR NO KEY UPDATE;
  SELECT c.* INTO p FROM public.customer_payments AS c WHERE c.id = p.id FOR UPDATE;
  IF p.status NOT IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') THEN
    -- a confirmação do pagamento ainda não chegou: quem chama tenta de novo depois dela
    RAISE EXCEPTION 'REFUND_PAYMENT_NOT_PAID';
  END IF;

  -- com a trava na mão: o mesmo aviso repetido, ou um estorno do app que perdeu a marca, acha a linha que existe
  SELECT e.* INTO r FROM public.customer_payment_refunds AS e WHERE e.stripe_refund_id = _stripe_refund_id;
  -- de outro pagamento: brizu_aplicar_estorno, no fim, recusa e desfaz tudo
  -- o do app sempre reverte tudo; no do painel, supor quanto voltou deixaria no livro um valor que saiu
  IF r.origem IS DISTINCT FROM 'brizu' THEN
    IF _repasse_cents IS NULL OR _repasse_cents < 0 OR _repasse_cents > _amount_cents THEN
      RAISE EXCEPTION 'REFUND_TRANSFER_MISMATCH';
    END IF;
    IF r.id IS NULL THEN
      INSERT INTO public.customer_payment_refunds AS e
        (payment_id, shop_id, amount_cents, status, idempotency_key, stripe_refund_id, origem, repasse_cents)
      VALUES
        (p.id, p.shop_id, _amount_cents, 'RESERVED', 'painel:' || _stripe_refund_id, _stripe_refund_id, 'painel', _repasse_cents)
      RETURNING e.* INTO r;
    ELSIF _repasse_cents > r.repasse_cents THEN
      -- a reversão pode aparecer enquanto o estorno está pendente; depois de decidido, é divergência para uma pessoa ver
      IF r.status <> 'PENDING' OR _amount_cents <> r.amount_cents THEN
        RAISE EXCEPTION 'REFUND_TRANSFER_MISMATCH';
      END IF;
      UPDATE public.customer_payment_refunds AS e SET repasse_cents = _repasse_cents WHERE e.id = r.id;
    END IF;
  END IF;

  -- daqui em diante é o caminho de sempre: repetição, ordem, falha tardia, contestação e livro
  v_situacao := public.brizu_aplicar_estorno(r.id, _stripe_refund_id,
    CASE WHEN _stripe_status IN ('succeeded', 'failed', 'canceled') THEN _stripe_status ELSE 'pending' END,
    _amount_cents, _motivo, _payment_intent);
  RETURN QUERY SELECT p.id, p.shop_id, v_situacao, private.brizu_repasse_a_refazer(p.id);
END;
$$;
COMMENT ON FUNCTION public.brizu_registrar_estorno_do_painel(text, text, integer, text, integer, text) IS
  'Registra o estorno feito fora do app, com o repasse que voltou, e acerta pagamento e livro. Repetir não duplica. Sem linha: a cobrança não é do Brizu. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_registrar_estorno_do_painel(text, text, integer, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_estorno_do_painel(text, text, integer, text, integer, text) TO service_role;

-- 7) pagou depois da falta: o valor é retido. Não é gatilho do pagamento, que pediria as travas na ordem inversa.
--    Cancelado fica fora: a varredura já devolve
SELECT pg_temp.trocar('public.brizu_cobranca_pendencias(integer)',
$de$    ORDER BY a.payment_hold_until ASC LIMIT p_limite);$de$,
$para$    ORDER BY a.payment_hold_until ASC LIMIT p_limite)
  UNION ALL
  (SELECT DISTINCT 'reter', NULL::uuid, a.id
     FROM public.customer_payments p
     JOIN public.appointments a ON a.id = p.appointment_id
    WHERE p.provider = 'STRIPE' AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
      AND p.updated_at > now() - interval '30 days'
      AND a.status = 'no_show'
      -- a mesma conta de private.brizu_reter_pago_online: só o que ainda não está no retido. Outra receita: nada a reter
      AND private.brizu_pago_online_do_atendimento(a.id) > coalesce((
        SELECT CASE WHEN f.external_ref = 'retido:' || a.id AND f.comanda_id IS NULL
                    THEN f.amount_cents - (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries d
                                            WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')
                    ELSE 2147483647 END
          FROM public.finance_entries f WHERE f.appointment_id = a.id AND f.kind = 'income'), 0)
    LIMIT p_limite);$para$);

CREATE FUNCTION public.brizu_reter_pagamento_tardio(_appointment_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  PERFORM 1 FROM public.appointments AS a WHERE a.id = _appointment_id AND a.status = 'no_show' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false; -- a falta foi desfeita entre a varredura ler e agir
  END IF;
  PERFORM private.brizu_reter_pago_online(_appointment_id);
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_reter_pagamento_tardio(uuid) IS
  'Lança como valor retido o pagamento que chegou depois da falta. Repetir não duplica. Só service_role (varredura).';
REVOKE ALL ON FUNCTION public.brizu_reter_pagamento_tardio(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_reter_pagamento_tardio(uuid) TO service_role;

-- 8) LGPD: a contestação tem a guarda do pagamento a que pertence, e não sai enquanto o banco não decide
COMMENT ON TABLE public.customer_payment_disputes IS
  'Contestações da cobrança online do cliente final, uma por id da Stripe. Escrita só por brizu_registrar_contestacao; leitura da dona e da sócia por brizu_contestacoes_da_loja. Guarda (LGPD): a do pagamento a que pertence, sem dado do cliente nem do banco; nunca apagada enquanto aberta; o titular a recebe em "baixar meus dados".';
CREATE FUNCTION private.brizu_contestacao_aberta_fica() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  RAISE EXCEPTION 'contestacao_aberta_nao_se_apaga' USING ERRCODE = '55000',
    DETAIL = 'o banco ainda não decidiu: a linha é a prova do valor em disputa';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_contestacao_aberta_fica() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_contestacao_aberta_fica BEFORE DELETE ON public.customer_payment_disputes
  FOR EACH ROW WHEN (OLD.encerrada_em IS NULL) EXECUTE FUNCTION private.brizu_contestacao_aberta_fica();

-- a seção do "baixar meus dados". A exportação em vigor é recriada inteira pela 20261124003383, que roda depois desta: quem
-- encaixa a seção é a 20261124003396
CREATE FUNCTION private.brizu_exportar_contestacoes(_user_id uuid, _fichas uuid[]) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT jsonb_build_object('contestacoes', coalesce(jsonb_agg(jsonb_build_object(
           'loja', s.name, 'agendamento_id', p.appointment_id, 'valor_centavos', d.amount_cents,
           'situacao', d.situacao, 'contestado_em', d.aberta_em, 'encerrada_em', d.encerrada_em) ORDER BY d.aberta_em, d.id), '[]'::jsonb))
    FROM public.customer_payment_disputes AS d
    JOIN public.customer_payments AS p ON p.id = d.payment_id
    JOIN public.shops AS s ON s.id = d.shop_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id
   -- a mesma regra da seção de pagamentos: de quem agendou logado; sem isso, da ficha, a partir do corte
   WHERE a.agendado_por = _user_id
      OR (a.agendado_por IS NULL AND p.client_id = ANY (_fichas)
          AND p.created_at >= private.brizu_ficha_corte(p.client_id, _user_id))
$$;
COMMENT ON FUNCTION private.brizu_exportar_contestacoes(uuid, uuid[]) IS
  'LGPD: as contestações do titular para "baixar meus dados", só que contestou, o valor, a situação e as datas. Sem motivo do banco nem código da Stripe.';
REVOKE ALL ON FUNCTION private.brizu_exportar_contestacoes(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
