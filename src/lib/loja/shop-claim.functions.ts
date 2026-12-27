import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { lerComRamos, RamosEscolhidos } from "@/lib/loja/ramos-escolhidos";
import { sha256Hex } from "@/lib/seguranca/hash-de-token";

/** Public: validate a claim token (no auth). Returns minimal shop info. */
export const inspectShopClaimInvite = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ token: z.string().min(10) }).parse(d))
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
      .select("id, name, address, city, state, phone, whatsapp, slug, claim_status, ramos")
      .eq("id", inv.shop_id)
      .maybeSingle();
    if (shop?.claim_status === "claimed") return { ok: false as const, error: "already_claimed" };
    // a mesma regra da RPC: só loja a reivindicar (oculta ou removida do catálogo não)
    if (shop?.claim_status !== "imported" && shop?.claim_status !== "invited")
      return { ok: false as const, error: "invite_inactive" };
    return { ok: true as const, shop };
  });

/**
 * O ÚNICO resgate: com sessão. A página do convite não cria conta (até o R64-A criava, já confirmada,
 * com o e-mail que a pessoa digitasse). Quem não tem conta passa pelo cadastro normal (/login), prova
 * o e-mail e volta ao convite; a RPC recusa conta sem o canal provado, sem gastar o convite (3321).
 */
export const claimShopAsAuthedUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    lerComRamos(z.object({ token: z.string().min(10), ramos: RamosEscolhidos }), d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const hash = await sha256Hex(data.token);
    const { data: result, error } = await supabaseAdmin.rpc("redeem_shop_claim_invite", {
      _token_hash: hash,
      _user_id: context.userId,
      _ramos: data.ramos,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(result) ? result[0] : result;
    if (!row?.ok) throw new Error(row?.error ?? "claim_failed");
    return { ok: true as const, shop_id: row.shop_id as string };
  });
