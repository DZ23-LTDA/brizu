
-- =========================================================
-- Consolidação do sistema de importação no domínio `shops`.
-- Trata `barbershops`/`barbershop_*`/`claim_invites` como
-- legado experimental e remove para evitar duplicidade.
-- =========================================================

-- 1) Remover legado experimental.
DROP TABLE IF EXISTS public.claim_invites CASCADE;
DROP TABLE IF EXISTS public.barbershop_images CASCADE;
DROP TABLE IF EXISTS public.barbershop_hours CASCADE;
DROP TABLE IF EXISTS public.barbershop_services CASCADE;
DROP TABLE IF EXISTS public.barbershops CASCADE;

-- 2) Extender public.shops com colunas de importação/reivindicação.
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS source_platform   TEXT,
  ADD COLUMN IF NOT EXISTS source_url        TEXT,
  ADD COLUMN IF NOT EXISTS claim_status      TEXT NOT NULL DEFAULT 'claimed',
  ADD COLUMN IF NOT EXISTS claimed_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS has_real_photos   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS photo_status      TEXT NOT NULL DEFAULT 'missing',
  ADD COLUMN IF NOT EXISTS primary_image_type TEXT NOT NULL DEFAULT 'default';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shops_claim_status_check'
  ) THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_claim_status_check
      CHECK (claim_status IN ('imported','invited','claimed','hidden','removed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shops_photo_status_check'
  ) THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_photo_status_check
      CHECK (photo_status IN ('missing','imported','pending_permission','approved'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shops_primary_image_type_check'
  ) THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_primary_image_type_check
      CHECK (primary_image_type IN ('default','imported','uploaded'));
  END IF;
END$$;

CREATE UNIQUE INDEX IF NOT EXISTS shops_source_url_uniq
  ON public.shops (source_url) WHERE source_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shops_claim_status ON public.shops (claim_status);
CREATE INDEX IF NOT EXISTS idx_shops_source_platform ON public.shops (source_platform);

-- 3) Tabela de convites de reivindicação (apontando para shops).
CREATE TABLE IF NOT EXISTS public.shop_claim_invites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('active','used','expired','revoked')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  used_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_claim_invites TO authenticated;
GRANT ALL ON public.shop_claim_invites TO service_role;

ALTER TABLE public.shop_claim_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shop_claim_invites_admin_all" ON public.shop_claim_invites;
CREATE POLICY "shop_claim_invites_admin_all"
  ON public.shop_claim_invites
  FOR ALL
  TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_shop_status
  ON public.shop_claim_invites (shop_id, status);
CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_token_hash
  ON public.shop_claim_invites (token_hash);
CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_expires_at
  ON public.shop_claim_invites (expires_at);

DROP TRIGGER IF EXISTS trg_shop_claim_invites_updated_at ON public.shop_claim_invites;
CREATE TRIGGER trg_shop_claim_invites_updated_at
  BEFORE UPDATE ON public.shop_claim_invites
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 4) RPC: redeem (executada pelo backend após criar/autenticar usuário).
CREATE OR REPLACE FUNCTION public.redeem_shop_claim_invite(
  _token_hash TEXT,
  _user_id    UUID
) RETURNS TABLE(ok BOOLEAN, shop_id UUID, error TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

REVOKE ALL ON FUNCTION public.redeem_shop_claim_invite(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_shop_claim_invite(TEXT, UUID) TO service_role;
