import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { logger } from "@/lib/logger";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Shop } from "@/integrations/supabase/types-helpers";

// Safe column list — explicitly excludes sensitive columns
// (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance, whatsapp_instance_name)
// revoked from `authenticated` at the column-grant level and only readable by
// owners/admins via the `get_shop_sensitive_settings` RPC.
const SHOP_SAFE_COLUMNS =
  "id, owner_id, name, slug, phone, plan, plan_status, logo_url, primary_color, address, " +
  "created_at, updated_at, cover_url, city, state, zip, instagram_url, facebook_url, tiktok_url, " +
  "website_url, business_hours, branding, public_domain, onboarding_completed_at, automations, " +
  "latitude, longitude, whatsapp_status, ai_auto_reply_enabled, ai_paused_until, ai_resume_minutes, " +
  "business_type, ai_voice_enabled, ai_voice_id, ai_voice_provider, ai_voice_mode, ai_voice_profile, " +
  "trial_ends_at, plan_cycle, marketplace_visible, marketplace_premium, marketplace_premium_until, " +
  "source, import_id, amenities, cashback_pct, payment_methods, source_platform, source_url, " +
  "claim_status, claimed_at, has_real_photos, photo_status, primary_image_type, whatsapp, " +
  "description, neighborhood, rating, bookings_enabled, ramos";

/**
 * Resolve the shop the current user is operating in.
 *
 * IMPORTANT: callers MUST pass `activeShopId` from `useUserContexts().active?.shopId`
 * so the hook honors the context the user selected in the ContextSwitcher.
 * Without it, multi-shop users would silently read/write to the wrong shop.
 *
 * Behavior:
 *  - With activeShopId: validate membership in shop_members; if missing, return
 *    shop=null with an explicit access error (never falls back to "any shop").
 *  - Without activeShopId (legacy): fetch via shop_members ordered by created_at
 *    for deterministic results and log a logger.warn.
 */
export function useCurrentShop(userId: string | null | undefined, activeShopId?: string | null) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) {
      setShop(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      // Path 1: explicit active shop — validate membership, then fetch.
      if (activeShopId) {
        const { data: membership, error: mErr } = await supabase
          .from("shop_members")
          .select("shop_id")
          .eq("user_id", userId)
          .eq("shop_id", activeShopId)
          .limit(1)
          .maybeSingle();
        if (cancelled) return;
        if (mErr) {
          setShop(null);
          setError(mErr.message);
          setLoading(false);
          return;
        }
        if (!membership) {
          setShop(null);
          setError("sem acesso a esta loja");
          setLoading(false);
          return;
        }
        const { data: s, error: sErr } = await supabase
          .from("shops")
          .select(SHOP_SAFE_COLUMNS)
          .eq("id", activeShopId)
          .eq("business_type", MOTOR_DE_AGENDA)
          .maybeSingle();
        if (cancelled) return;
        setShop((s as unknown as Shop | null) ?? null);
        setError(sErr?.message ?? null);
        setLoading(false);
        return;
      }

      // Path 2: legacy fallback — deterministic but ambiguous for multi-shop users.
      logger.warn(
        "[useCurrentShop] chamada sem activeShopId; o caller deveria passar useUserContexts().active?.shopId",
      );
      const { data: memberships, error: mErr } = await supabase
        .from("shop_members")
        .select("shop_id, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .limit(100);
      if (cancelled) return;
      if (mErr || !memberships?.length) {
        setShop(null);
        setError(mErr?.message ?? null);
        setLoading(false);
        return;
      }
      const { data: candidateShops, error: sErr } = await supabase
        .from("shops")
        .select(SHOP_SAFE_COLUMNS)
        .in(
          "id",
          memberships.map((member) => member.shop_id),
        )
        .eq("business_type", MOTOR_DE_AGENDA);
      if (cancelled) return;
      const typedCandidateShops = (candidateShops ?? []) as unknown as Shop[];
      const shopsById = new Map(
        typedCandidateShops.map((candidate) => [candidate.id, candidate] as const),
      );
      const s = memberships.map((member) => shopsById.get(member.shop_id)).find(Boolean) ?? null;
      setShop((s as unknown as Shop | null) ?? null);
      setError(sErr?.message ?? null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, activeShopId]);

  return { shop, loading, error };
}
