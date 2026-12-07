import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { termoDeBuscaSeguro } from "@/lib/busca-segura";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/platform-auth.server";
import { checkRateLimit } from "@/lib/rate-limit.server";

const TOKEN = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export type PublicPreRegistration = {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  readiness: string;
  status: string;
  services: Array<{
    nome?: string;
    categoria?: string;
    valor_exibicao?: string;
    duracao_min?: number;
  }>;
  professionals: Array<{ nome?: string }>;
  media: Array<{ kind?: string; storage_status?: string }>;
  opening_hours: Record<string, string>;
  needs_owner_review: boolean;
  ownership_verified: boolean;
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  const binary = Array.from(buffer, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function inspectPreRegistrationToken(
  rawToken: string,
): Promise<
  { ok: true; business: PublicPreRegistration; expires_at: string } | { ok: false; error: string }
> {
  const token = TOKEN.safeParse(rawToken);
  if (!token.success) return { ok: false, error: "invite_not_found" };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const hash = await sha256Hex(token.data);
  const { data: rawInvite, error } = await supabaseAdmin
    .from("pre_registration_claim_invites")
    .select("id,pre_registration_id,status,expires_at,opened_at")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) throw new Error("invite_lookup_failed");
  const invite = rawInvite as unknown as {
    id: string;
    pre_registration_id: string;
    status: string;
    expires_at: string;
    opened_at: string | null;
  } | null;
  if (!invite) return { ok: false, error: "invite_not_found" };
  if (invite.status !== "ACTIVE") return { ok: false, error: "invite_inactive" };
  if (new Date(invite.expires_at) <= new Date()) return { ok: false, error: "invite_expired" };

  const { data: rawBusiness } = await supabaseAdmin
    .from("pre_registered_businesses")
    .select(
      "id,name,address,city,state,phone,readiness,status,services,professionals,media,opening_hours,needs_owner_review,ownership_verified_at",
    )
    .eq("id", invite.pre_registration_id)
    .maybeSingle();
  const business = rawBusiness as unknown as
    | (Omit<PublicPreRegistration, "ownership_verified"> & {
        ownership_verified_at: string | null;
      })
    | null;
  if (!business) return { ok: false, error: "pre_registration_not_found" };
  if (["INVALID", "DUPLICATE", "OPTED_OUT", "SUSPENDED"].includes(business.status)) {
    return { ok: false, error: "pre_registration_ineligible" };
  }

  if (!invite.opened_at) {
    await supabaseAdmin
      .from("pre_registration_claim_invites")
      .update({ opened_at: new Date().toISOString() })
      .eq("id", invite.id)
      .eq("status", "ACTIVE");
    if (business.status === "INVITED") {
      await supabaseAdmin
        .from("pre_registered_businesses")
        .update({ status: "LINK_OPENED" })
        .eq("id", business.id)
        .eq("status", "INVITED");
      business.status = "LINK_OPENED";
    }
  }

  const { ownership_verified_at, ...safeBusiness } = business;
  return {
    ok: true,
    business: { ...safeBusiness, ownership_verified: Boolean(ownership_verified_at) },
    expires_at: invite.expires_at,
  };
}

export const claimPreRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => z.object({ token: TOKEN }).parse(value))
  .handler(async ({ data, context }) => {
    const hash = await sha256Hex(data.token);
    const limit = await checkRateLimit(
      `pre_registration_claim:${context.userId}:${hash.slice(0, 16)}`,
      10,
      3600,
    );
    if (!limit.allowed) throw new Error("rate_limit_exceeded");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawResult, error } = await supabaseAdmin.rpc("redeem_pre_registration_claim", {
      _token_hash: hash,
      _user_id: context.userId,
    });
    if (error) throw new Error(error.message);
    const result = (Array.isArray(rawResult) ? rawResult[0] : rawResult) as unknown as {
      ok: boolean;
      shop_id: string | null;
      error: string | null;
    };
    return result;
  });

export const listPreRegistrations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        page: z.number().int().min(0).default(0),
        page_size: z.number().int().min(1).max(100).default(50),
        status: z.string().max(40).optional(),
        state: z.string().length(2).optional(),
        search: z.string().max(120).optional(),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let query = supabaseAdmin
      .from("pre_registered_businesses")
      .select(
        "id,name,slug,status,readiness,identity_classification,phone_e164,email,city,state,validation_issues,catalog_classification,provenance_status,catalog_visible,seo_indexable,claimed_shop_id,ownership_verified_at,published_at,created_at",
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      .range(data.page * data.page_size, (data.page + 1) * data.page_size - 1);
    if (data.status) query = query.eq("status", data.status);
    if (data.state) query = query.eq("state", data.state);
    // O termo entra no filtro textual do PostgREST: só letras, números, espaço,
    // "+" e "-" (lista do que é PERMITIDO). Aspas, ponto, vírgula, parênteses,
    // curingas e barras mudariam a sintaxe do filtro (AppSec item 11).
    const termo = termoDeBuscaSeguro(data.search ?? "");
    if (termo) query = query.or(`name.ilike.%${termo}%,phone_e164.ilike.%${termo}%`);
    const { data: rows, count, error } = await query;
    if (error) throw new Error(error.message);
    return { rows: rows ?? [], total: count ?? 0 };
  });

export const getPreRegistrationMetrics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("pre_registration_metrics");
    if (error) throw new Error(error.message);
    return data as unknown as Record<string, number | boolean>;
  });

export const issuePreRegistrationInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({ id: z.string().uuid(), expires_days: z.number().int().min(1).max(90).default(30) })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawBusiness } = await supabaseAdmin
      .from("pre_registered_businesses")
      .select("id,status,readiness")
      .eq("id", data.id)
      .maybeSingle();
    const business = rawBusiness as unknown as {
      id: string;
      status: string;
      readiness: string;
    } | null;
    if (!business) throw new Error("pre_registration_not_found");
    if (business.status !== "READY_FOR_INVITE" || business.readiness !== "READY") {
      throw new Error("pre_registration_not_ready");
    }
    await supabaseAdmin
      .from("pre_registration_claim_invites")
      .update({ status: "REVOKED" })
      .eq("pre_registration_id", data.id)
      .eq("status", "ACTIVE");
    const token = randomToken();
    const expiresAt = new Date(Date.now() + data.expires_days * 86400000).toISOString();
    const { error } = await supabaseAdmin.from("pre_registration_claim_invites").insert({
      pre_registration_id: data.id,
      token_hash: await sha256Hex(token),
      status: "ACTIVE",
      expires_at: expiresAt,
      created_by: context.userId,
    });
    if (error) throw new Error(error.message);
    await supabaseAdmin
      .from("pre_registered_businesses")
      .update({ status: "INVITED" })
      .eq("id", data.id);
    return { token, claim_url: `/ativar/${token}`, expires_at: expiresAt };
  });

export const verifyPreRegistrationOwnership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        method: z.enum(["MANUAL_REVIEW", "PHONE_OTP", "EMAIL_CONFIRMATION", "CNPJ_CHALLENGE"]),
      })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("pre_registered_businesses")
      .update({
        ownership_verified_at: new Date().toISOString(),
        ownership_verified_by: context.userId,
        ownership_verification_method: data.method,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
