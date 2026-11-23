import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Public: validate a claim token (no auth). Returns minimal shop info. */
export const inspectShopClaimInvite = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ token: z.string().min(10) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const hash = await sha256Hex(data.token);
    const { data: inv } = await supabaseAdmin
      .from("shop_claim_invites")
      .select("id, shop_id, status, expires_at")
      .eq("token_hash", hash)
      .maybeSingle();
    if (!inv) return { ok: false as const, error: "invite_not_found" };
    if (inv.status !== "active") return { ok: false as const, error: "invite_inactive" };
    if (new Date(inv.expires_at) < new Date())
      return { ok: false as const, error: "invite_expired" };

    const { data: shop } = await supabaseAdmin
      .from("shops")
      .select("id, name, address, city, state, phone, whatsapp, slug, claim_status")
      .eq("id", inv.shop_id)
      .maybeSingle();
    if (shop?.claim_status === "claimed") return { ok: false as const, error: "already_claimed" };
    return { ok: true as const, shop };
  });

/** Public: create user (or link existing) and transfer ownership of the shop. */
export const redeemShopClaimInvite = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        token: z.string().min(10),
        email: z.string().email(),
        password: z.string().min(8).max(72),
        full_name: z.string().min(2).max(120).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const hash = await sha256Hex(data.token);

    // SECURITY: validate the invite hash BEFORE touching auth — never let an
    // unauthenticated request create users or mutate passwords until the
    // token is proven valid, unused and not expired.
    const { data: inv } = await supabaseAdmin
      .from("shop_claim_invites")
      .select("id, shop_id, status, expires_at")
      .eq("token_hash", hash)
      .maybeSingle();
    if (!inv) throw new Error("invite_not_found");
    if (inv.status !== "active") throw new Error("invite_inactive");
    if (new Date(inv.expires_at) < new Date()) throw new Error("invite_expired");

    // Look up existing user FIRST. If the email already exists we MUST NOT
    // silently overwrite its password (account takeover via leaked token).
    // The original flow called `auth.admin.updateUserById(..., { password })`
    // for any pre-existing email — a critical takeover primitive. Now we
    // require the user to authenticate themselves before claiming.
    const { data: list } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 200 });
    const existing = list?.users.find((u) => u.email?.toLowerCase() === data.email.toLowerCase());

    let userId: string;
    let createdNow = false;

    if (existing) {
      throw new Error("email_exists_sign_in_required");
    } else {
      const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email: data.email,
        password: data.password,
        email_confirm: true,
        user_metadata: { full_name: data.full_name ?? null },
      });
      if (createErr || !created?.user)
        throw new Error(createErr?.message ?? "user_creation_failed");
      userId = created.user.id;
      createdNow = true;
    }

    const { data: result, error } = await supabaseAdmin.rpc("redeem_shop_claim_invite", {
      _token_hash: hash,
      _user_id: userId,
    });
    if (error) {
      if (createdNow) {
        // best-effort cleanup so a failed RPC doesn't leave an orphan auth user.
        await supabaseAdmin.auth.admin.deleteUser(userId).catch(() => {});
      }
      throw new Error(error.message);
    }
    const row = Array.isArray(result) ? result[0] : result;
    if (!row?.ok) {
      if (createdNow) await supabaseAdmin.auth.admin.deleteUser(userId).catch(() => {});
      throw new Error(row?.error ?? "claim_failed");
    }

    return { ok: true as const, shop_id: row.shop_id as string, email: data.email };
  });

/**
 * Authenticated flow: an already-logged-in user claims a shop with a token.
 * Used when the invite email matches an existing account — avoids the
 * account-takeover risk of resetting passwords from an unauthenticated path.
 */
export const claimShopAsAuthedUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ token: z.string().min(10) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const hash = await sha256Hex(data.token);
    const { data: result, error } = await supabaseAdmin.rpc("redeem_shop_claim_invite", {
      _token_hash: hash,
      _user_id: context.userId,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(result) ? result[0] : result;
    if (!row?.ok) throw new Error(row?.error ?? "claim_failed");
    return { ok: true as const, shop_id: row.shop_id as string };
  });
