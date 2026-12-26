-- Um meio de pagamento por loja de cada vez (decisão do dono, 2026-11-25).
--
-- A variável CHECKOUT_GATEWAY decide qual meio o site oferece, mas sozinha não
-- impede duas cobranças: durante a troca de meio (ou com instâncias em
-- configurações diferentes) a Stripe e a Woovi poderiam, cada uma, achar que
-- não há nada pendente e emitir um instrumento pagável para a mesma loja.
--
-- Esta reserva é a barreira: ANTES de chamar o provedor, quem vai cobrar
-- reserva o meio da loja, numa única operação atômica no banco.
--   - Livre (sem linha ou vencida): qualquer meio reserva.
--   - Stripe reservada: outra requisição Stripe também passa (a intenção de
--     checkout já serializa a Stripe por rodada); a Woovi é recusada.
--   - Woovi reservada: tudo é recusado, exceto o próprio dono (que estende a
--     reserva até o Pix vencer) — também serializa Pix contra Pix.
-- A reserva vale enquanto o instrumento pode ser pago: sessão da Stripe = 24 h;
-- Pix = até vencer, com folga.

-- Marco da transição: sessões da Stripe abertas ANTES desta migração não têm
-- reserva (não existiam a tabela de intenções nem esta), mas uma sessão de
-- checkout da Stripe vale no máximo 24 h. Então a Woovi só pode reservar o meio
-- depois de 24 h + 10 min deste marco — trava verificável no banco, sem depender
-- do roteiro de deploy nem da API da Stripe.
CREATE TABLE IF NOT EXISTS public.brizu_marcos (
  nome text PRIMARY KEY,
  em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.brizu_marcos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_marcos FROM anon, authenticated;
INSERT INTO public.brizu_marcos (nome) VALUES ('checkout_um_meio')
ON CONFLICT (nome) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.brizu_checkout_meio (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  gateway text NOT NULL CHECK (gateway IN ('stripe', 'woovi')),
  dono uuid NOT NULL,
  ate timestamptz NOT NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.brizu_checkout_meio ENABLE ROW LEVEL SECURITY;
-- sem políticas: só o servidor (service_role) lê e escreve
REVOKE ALL ON public.brizu_checkout_meio FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.brizu_reservar_meio(
  _shop_id uuid,
  _gateway text,
  _dono uuid,
  _ate timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF _gateway NOT IN ('stripe', 'woovi') THEN
    RAISE EXCEPTION 'gateway inválido: %', _gateway;
  END IF;
  -- transição: sessões da Stripe anteriores a esta migração ainda podem estar
  -- abertas (sem marco = falha fechada)
  IF _gateway = 'woovi' AND coalesce(
       (SELECT em FROM public.brizu_marcos WHERE nome = 'checkout_um_meio'),
       now()
     ) > now() - interval '24 hours 10 minutes' THEN
    RETURN false;
  END IF;
  INSERT INTO public.brizu_checkout_meio AS m (shop_id, gateway, dono, ate)
  VALUES (_shop_id, _gateway, _dono, _ate)
  ON CONFLICT (shop_id) DO UPDATE
     SET gateway = EXCLUDED.gateway,
         -- reserva viva do mesmo meio: o dono original continua (outra requisição
         -- não consegue apagar, ao falhar, a reserva que protege a sessão de outra)
         dono = CASE
                  WHEN m.ate > now() AND m.gateway = EXCLUDED.gateway THEN m.dono
                  ELSE EXCLUDED.dono
                END,
         -- nunca encurta uma reserva viva do mesmo meio
         ate = CASE
                 WHEN m.ate > now() AND m.gateway = EXCLUDED.gateway
                   THEN greatest(m.ate, EXCLUDED.ate)
                 ELSE EXCLUDED.ate
               END,
         atualizado_em = now()
   WHERE m.ate <= now()
      OR m.dono = EXCLUDED.dono
      OR (m.gateway = 'stripe' AND EXCLUDED.gateway = 'stripe')
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END;
$$;

-- Libera a reserva só se ainda for do mesmo dono (nada foi emitido). Para uma
-- reserva da Stripe, também exige que nenhuma sessão Stripe recente esteja
-- gravada para a loja (outra requisição pode ter criado uma sessão protegida
-- por esta mesma reserva). A reserva da Woovi não depende disso.
CREATE OR REPLACE FUNCTION public.brizu_liberar_meio(
  _shop_id uuid,
  _dono uuid
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  -- Só o dono libera (Woovi: o registro do Pix; Stripe: quem criou a reserva).
  -- Uma reserva Stripe que ninguém consegue liberar expira sozinha (24 h): perde
  -- disponibilidade da troca de meio, nunca a barreira — uma sessão criada cuja
  -- gravação falhou continua protegida.
  DELETE FROM public.brizu_checkout_meio m
   WHERE m.shop_id = _shop_id
     AND m.dono = _dono
     AND (m.gateway <> 'stripe' OR NOT EXISTS (
       SELECT 1
         FROM public.brizu_checkout_intencoes i
        WHERE i.shop_id = _shop_id
          AND i.session_id IS NOT NULL
          AND i.atualizada_em > now() - interval '24 hours'
     ));
$$;

REVOKE ALL ON FUNCTION public.brizu_reservar_meio(uuid, text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_liberar_meio(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_meio(uuid, text, uuid, timestamptz)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_meio(uuid, uuid) TO service_role;
