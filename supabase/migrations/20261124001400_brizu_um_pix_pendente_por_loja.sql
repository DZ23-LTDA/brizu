-- Um Pix (Woovi) pendente por loja (decisão do dono, 2026-11-25: um meio de
-- pagamento por vez). Duas abas/chamadas simultâneas podiam gerar dois QR codes
-- pagáveis; com este índice, o segundo registro falha e o código devolve o QR
-- que já existe — o QR "perdedor" nunca chega ao cliente, então não é pago.

-- Aplicar em horário de pouco movimento: um Pix criado entre a deduplicação e a
-- criação do índice único faria a migração falhar (basta reaplicar).

-- QR cancelado SÓ no banco (substituído) que ainda precisa ser invalidado na
-- Woovi: até ela confirmar, a loja não emite outro QR nem abre a Stripe
-- (invalidarQrsSubstituidos em src/lib/quest/billing.server.ts).
ALTER TABLE public.pix_charges
  ADD COLUMN IF NOT EXISTS invalidar_na_woovi boolean NOT NULL DEFAULT false;

-- 1) Pendências duplicadas antigas (antes desta barreira): fica a mais nova; as
-- outras viram 'cancelled' para o índice poder nascer e são marcadas para
-- invalidação na Woovi (rodar a reconciliação logo depois do deploy). Se uma
-- delas já tiver sido paga, a conferência registra o pagamento (o webhook aceita
-- cancelled → paid); dois pagamentos do mesmo período viram fila de estorno
-- (ativacao_resultado = 'duplicado_manual'). Sem isso o deploy abortaria aqui.
WITH ordenadas AS (
  SELECT id,
         row_number() OVER (PARTITION BY shop_id ORDER BY created_at DESC, id DESC) AS n
    FROM public.pix_charges
   WHERE status = 'pending'
)
UPDATE public.pix_charges c
   SET status = 'cancelled', invalidar_na_woovi = true, updated_at = now()
  FROM ordenadas o
 WHERE c.id = o.id AND o.n > 1;

-- 2) Ativação do plano separada do "pago": se a ativação falhar depois de gravar
-- "pago", o webhook seguinte ou a reconciliação tentam de novo.
ALTER TABLE public.pix_charges ADD COLUMN IF NOT EXISTS ativado_em timestamptz;
-- vencimento que ESTE Pix dá ao plano, calculado uma vez e gravado antes de
-- aplicar: repetir a ativação dá o mesmo resultado e nunca encurta o plano
ALTER TABLE public.pix_charges ADD COLUMN IF NOT EXISTS ativa_ate timestamptz;

-- o que a ativação fez com ESTE Pix (evidência por cobrança):
--   aplicado       = o plano foi gravado a partir dele;
--   ja_coberto     = o plano da loja já ia além do período dele (nada a fazer);
--   vencido_manual = o período pago acabou sem o plano refletir — fila de
--                    tratamento manual (nada é concedido sozinho);
--   duplicado_manual = segundo Pix pago para o mesmo período (ou com o plano
--                    coberto por outro meio) — fila de estorno;
--   plano_invalido_manual = pago com plan_code irreconhecível — fila manual;
--   conferir_manual = plano coberto por outro meio e data do pagamento só
--                    provisória (não dá para dizer se é antes ou depois da barreira).
ALTER TABLE public.pix_charges ADD COLUMN IF NOT EXISTS ativacao_resultado text;
-- paid_at veio da Woovi (true) ou do relógio local por falta da data (false):
-- a data provisória é corrigida pela real antes da ativação definitiva
ALTER TABLE public.pix_charges
  ADD COLUMN IF NOT EXISTS paid_at_confirmado boolean NOT NULL DEFAULT false;

-- 3) Pix já pagos antes desta migração ficam SEM marca (nenhuma suposição a
-- partir do plano da loja): a rotina de cobrança avalia cada um pelo próprio
-- pagamento (paid_at + período, sem empilhar sobre plano renovado por outro
-- pagamento) e grava ativacao_resultado.

CREATE UNIQUE INDEX IF NOT EXISTS pix_charges_um_pendente_por_loja
  ON public.pix_charges (shop_id)
  WHERE status = 'pending';

-- 4) Uma ativação de Pix por loja de cada vez: dois Pix pagos processados ao
-- mesmo tempo (webhook e reconciliação, ou duplicidade antiga) não podem os dois
-- achar a loja "sem plano" e virar 'aplicado' — o segundo, serializado, vê o
-- plano do primeiro e cai em 'duplicado_manual'. Trava com dono e prazo (10 min,
-- para não ficar presa se o processo cair), RENOVADA e conferida antes de cada
-- escrita (brizu_renovar_ativacao_pix): quem perdeu a trava não grava nada.
CREATE TABLE IF NOT EXISTS public.brizu_ativacao_pix_trava (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  dono uuid NOT NULL,
  ate timestamptz NOT NULL
);
ALTER TABLE public.brizu_ativacao_pix_trava ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_ativacao_pix_trava FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.brizu_tomar_ativacao_pix(_shop_id uuid, _dono uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ok boolean;
BEGIN
  INSERT INTO public.brizu_ativacao_pix_trava AS t (shop_id, dono, ate)
  VALUES (_shop_id, _dono, now() + interval '10 minutes')
  ON CONFLICT (shop_id) DO UPDATE
     SET dono = EXCLUDED.dono, ate = EXCLUDED.ate
   WHERE t.ate <= now()
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_renovar_ativacao_pix(_shop_id uuid, _dono uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ok boolean;
BEGIN
  UPDATE public.brizu_ativacao_pix_trava
     SET ate = now() + interval '10 minutes'
   WHERE shop_id = _shop_id AND dono = _dono AND ate > now()
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_soltar_ativacao_pix(_shop_id uuid, _dono uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.brizu_ativacao_pix_trava WHERE shop_id = _shop_id AND dono = _dono;
$$;

REVOKE ALL ON FUNCTION public.brizu_tomar_ativacao_pix(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_soltar_ativacao_pix(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_renovar_ativacao_pix(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_renovar_ativacao_pix(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_tomar_ativacao_pix(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_soltar_ativacao_pix(uuid, uuid) TO service_role;
