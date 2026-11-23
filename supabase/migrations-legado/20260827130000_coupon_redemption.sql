-- =====================================================================
-- CUPONS — validação e resgate no SERVIDOR, com livro de resgates.
--
-- Estado antes: `coupons` era CRUD puro nos dois produtos. Nenhum lugar do
-- código lia o cupom; `used_count` nunca saía de zero; nenhuma função do banco
-- mencionava cupom. A tela prometia "aplicáveis em comandas e no booking".
--
-- O desconto da comanda já existe nos dois produtos, mas hoje o VALOR vem do
-- cliente (Beleza: closeComanda recebe `discountCents`; Barber: a tela grava
-- `comandas.discount_cents`). Um cupom não pode depender disso: quem decide o
-- desconto de um código é o servidor.
--
-- Esta migration NÃO muda o modelo de desconto manual que já existe — ela
-- acrescenta a origem "cupom", com limite de uso, validade e livro de resgate.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id        uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  coupon_id      uuid NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
  comanda_id     uuid REFERENCES public.comandas(id) ON DELETE SET NULL,
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  client_id      uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  subtotal_cents integer NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents integer NOT NULL CHECK (discount_cents >= 0),
  redeemed_by    uuid,
  redeemed_at    timestamptz NOT NULL DEFAULT now()
);
-- Um cupom não pode ser resgatado duas vezes na MESMA comanda: é o que impede
-- que um duplo clique (ou um retry) desconte duas vezes.
CREATE UNIQUE INDEX IF NOT EXISTS coupon_redemptions_coupon_comanda_key
  ON public.coupon_redemptions(coupon_id, comanda_id) WHERE comanda_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS coupon_redemptions_shop_idx ON public.coupon_redemptions(shop_id, redeemed_at DESC);

ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "coupon_redemptions: equipe da loja lê" ON public.coupon_redemptions;
CREATE POLICY "coupon_redemptions: equipe da loja lê" ON public.coupon_redemptions
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
-- Escrita SÓ pela função de resgate (SECURITY DEFINER) ou service_role.
REVOKE ALL ON public.coupon_redemptions FROM PUBLIC, anon;
GRANT SELECT ON public.coupon_redemptions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.coupon_redemptions TO service_role;

-- Cálculo do desconto a partir do cupom. Uma única definição, usada pela
-- validação (dry-run) e pelo resgate — não dá para divergirem.
CREATE OR REPLACE FUNCTION public.dz23_coupon_discount(_kind text, _value numeric, _subtotal_cents integer)
RETURNS integer
LANGUAGE sql IMMUTABLE
AS $function$
  SELECT LEAST(
    GREATEST(0, _subtotal_cents),
    CASE lower(coalesce(_kind,'percent'))
      WHEN 'percent'    THEN floor(_subtotal_cents * LEAST(GREATEST(_value,0),100) / 100.0)::integer
      WHEN 'percentage' THEN floor(_subtotal_cents * LEAST(GREATEST(_value,0),100) / 100.0)::integer
      WHEN 'fixed'      THEN floor(GREATEST(_value,0) * 100)::integer
      WHEN 'amount'     THEN floor(GREATEST(_value,0) * 100)::integer
      ELSE 0
    END
  )::integer;
$function$;
ALTER FUNCTION public.dz23_coupon_discount(text, numeric, integer) OWNER TO supabase_admin;

-- Validação sem gravar nada (para a tela mostrar o desconto antes de fechar).
CREATE OR REPLACE FUNCTION public.dz23_validate_coupon(_shop_id uuid, _code text, _subtotal_cents integer)
RETURNS TABLE(valid boolean, discount_cents integer, reason text, coupon_id uuid)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c public.coupons%ROWTYPE;
BEGIN
  IF NOT (coalesce(auth.role(),'') = 'service_role'
          OR session_user IN ('supabase_admin','postgres')
          OR (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM public.coupons
   WHERE shop_id = _shop_id AND upper(btrim(code)) = upper(btrim(_code)) LIMIT 1;

  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'nao_encontrado', NULL::uuid; RETURN; END IF;
  IF NOT coalesce(c.active, false) THEN RETURN QUERY SELECT false, 0, 'inativo', c.id; RETURN; END IF;
  IF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN
    RETURN QUERY SELECT false, 0, 'expirado', c.id; RETURN; END IF;
  IF c.max_uses IS NOT NULL AND coalesce(c.used_count,0) >= c.max_uses THEN
    RETURN QUERY SELECT false, 0, 'limite_atingido', c.id; RETURN; END IF;

  RETURN QUERY SELECT true, public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents), NULL::text, c.id;
END
$function$;
ALTER FUNCTION public.dz23_validate_coupon(uuid, text, integer) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_validate_coupon(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dz23_validate_coupon(uuid, text, integer) TO authenticated, service_role;

-- Resgate atômico: revalida, incrementa o uso e grava o livro na MESMA transação.
CREATE OR REPLACE FUNCTION public.dz23_redeem_coupon(
  _shop_id uuid, _code text, _subtotal_cents integer,
  _comanda_id uuid DEFAULT NULL, _appointment_id uuid DEFAULT NULL, _client_id uuid DEFAULT NULL
)
RETURNS TABLE(ok boolean, discount_cents integer, reason text, redemption_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c public.coupons%ROWTYPE; v_disc integer; v_id uuid;
BEGIN
  IF NOT (coalesce(auth.role(),'') = 'service_role'
          OR session_user IN ('supabase_admin','postgres')
          OR (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- FOR UPDATE fecha a corrida: dois caixas fechando ao mesmo tempo não passam
  -- do max_uses.
  SELECT * INTO c FROM public.coupons
   WHERE shop_id = _shop_id AND upper(btrim(code)) = upper(btrim(_code))
   FOR UPDATE;

  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'nao_encontrado', NULL::uuid; RETURN; END IF;
  IF NOT coalesce(c.active,false) THEN RETURN QUERY SELECT false, 0, 'inativo', NULL::uuid; RETURN; END IF;
  IF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN
    RETURN QUERY SELECT false, 0, 'expirado', NULL::uuid; RETURN; END IF;
  IF c.max_uses IS NOT NULL AND coalesce(c.used_count,0) >= c.max_uses THEN
    RETURN QUERY SELECT false, 0, 'limite_atingido', NULL::uuid; RETURN; END IF;

  -- idempotência por comanda: se já foi resgatado nesta comanda, devolve o mesmo
  -- desconto sem contar de novo.
  IF _comanda_id IS NOT NULL THEN
    SELECT r.id, r.discount_cents INTO v_id, v_disc
      FROM public.coupon_redemptions r
     WHERE r.coupon_id = c.id AND r.comanda_id = _comanda_id LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT true, v_disc, 'ja_resgatado_nesta_comanda', v_id; RETURN;
    END IF;
  END IF;

  v_disc := public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents);

  INSERT INTO public.coupon_redemptions(shop_id, coupon_id, comanda_id, appointment_id, client_id,
                                        subtotal_cents, discount_cents, redeemed_by)
  VALUES (_shop_id, c.id, _comanda_id, _appointment_id, _client_id,
          GREATEST(_subtotal_cents,0), v_disc, auth.uid())
  RETURNING id INTO v_id;

  UPDATE public.coupons SET used_count = coalesce(used_count,0) + 1, updated_at = now()
   WHERE id = c.id;

  RETURN QUERY SELECT true, v_disc, NULL::text, v_id;
END
$function$;
ALTER FUNCTION public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid) TO authenticated, service_role;
