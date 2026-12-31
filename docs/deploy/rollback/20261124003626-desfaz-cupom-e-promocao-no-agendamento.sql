-- Desfaz 20261124003626 (cupom e promoção no agendamento). Primeiro o app volta, depois este arquivo,
-- ANTES do desfazer da 003625 (que remove private.brizu_promocao_aplicavel, chamada por brizu_aplicar_promocao).
-- O cupom volta a valer SÓ no fechamento da comanda (caminho antigo), que nunca saiu.
-- Atendimentos que já ganharam desconto no agendamento FICAM com o price líquido; preco_cheio_cents e
-- desconto_cents somem (o detalhe cheio/desconto se perde, o valor cobrado não muda). Resgates gravados em
-- coupon_redemptions por appointment ficam (histórico); só o índice único por appointment sai.
BEGIN;
SET LOCAL lock_timeout = '10s';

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

-- tira o PERFORM da promoção das duas funções de agendamento (antes de dropar a função chamada)
SELECT pg_temp.trocar('public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text)',
$de$  ) RETURNING id INTO _appointment;

  PERFORM private.brizu_aplicar_promocao(_appointment);$de$,
$para$  ) RETURNING id INTO _appointment;$para$);

SELECT pg_temp.trocar('public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text)',
$de$  ) RETURNING id INTO _appointment;

  PERFORM private.brizu_aplicar_promocao(_appointment);$de$,
$para$  ) RETURNING id INTO _appointment;$para$);

-- tira o "vale o maior" do fechamento do dz23_redeem_coupon (volta ao desconto cheio do cupom)
SELECT pg_temp.trocar('public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid)',
$de$  v_disc := greatest(0, public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents)
            - CASE WHEN _comanda_id IS NULL THEN 0
                   ELSE coalesce((SELECT a.desconto_cents
                                    FROM public.comandas k
                                    JOIN public.appointments a ON a.id = k.appointment_id
                                   WHERE k.id = _comanda_id), 0) END);
  IF v_disc = 0 THEN
    RETURN QUERY SELECT true, 0, 'promocao_maior_ou_igual', NULL::uuid; RETURN;
  END IF;$de$,
$para$  v_disc := public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents);$para$);

DROP FUNCTION IF EXISTS public.brizu_resgatar_cupom_no_agendamento(uuid, text);
DROP FUNCTION IF EXISTS private.brizu_cupom_desconto_preview(uuid, text, integer);
DROP FUNCTION IF EXISTS private.brizu_aplicar_promocao(uuid);

DROP INDEX IF EXISTS public.coupon_redemptions_coupon_appointment_key;

ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_desconto_dominio;
ALTER TABLE public.appointments DROP COLUMN IF EXISTS desconto_cents;
ALTER TABLE public.appointments DROP COLUMN IF EXISTS preco_cheio_cents;

COMMIT;
