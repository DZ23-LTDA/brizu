-- Desfaz 20261124003321 (o convite de posse exige canal provado e loja sem dona).
-- ATENÇÃO: reabre a brecha. Conta de e-mail não confirmado volta a poder virar dona, e um segundo
-- convite ativo volta a tomar a loja. O app novo precisa das rotinas de emitir e revogar: volte o app antes.
-- Nada gravado se perde.
BEGIN;
CREATE OR REPLACE FUNCTION public.redeem_shop_claim_invite(_token_hash text, _user_id uuid)
RETURNS TABLE(ok boolean, shop_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_inv public.shop_claim_invites%ROWTYPE;
BEGIN
  SELECT * INTO v_inv
    FROM public.shop_claim_invites
   WHERE token_hash = _token_hash
   FOR UPDATE;

  IF v_inv.id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN;
  END IF;
  IF v_inv.status <> 'active' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN;
  END IF;
  IF v_inv.expires_at < now() THEN
    UPDATE public.shop_claim_invites SET status='expired' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  UPDATE public.shops
     SET owner_id    = _user_id,
         claim_status = 'claimed',
         claimed_at   = now(),
         updated_at   = now()
   WHERE id = v_inv.shop_id;

  INSERT INTO public.shop_members(shop_id, user_id, role)
    VALUES (v_inv.shop_id, _user_id, 'owner')
    ON CONFLICT DO NOTHING;

  UPDATE public.shop_claim_invites
     SET status='used', used_at=now(), used_by=_user_id
   WHERE id = v_inv.id;

  RETURN QUERY SELECT true, v_inv.shop_id, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_shop_claim_invite(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_shop_claim_invite(text, uuid) TO service_role;
DROP FUNCTION public.brizu_emitir_convite_de_posse(uuid, text, timestamptz, uuid, text);
DROP FUNCTION public.brizu_revogar_convite_de_posse(uuid);
DROP FUNCTION private.brizu_prender_loja_a_reivindicar(uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
