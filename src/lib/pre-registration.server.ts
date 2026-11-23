import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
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
    .from("pre_registration_claim_invites" as never)
    .select("id,pre_registration_id,status,expires_at,opened_at" as never)
    .eq("token_hash" as never, hash as never)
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
    .from("pre_registered_businesses" as never)
    .select(
      "id,name,address,city,state,phone,readiness,status,services,professionals,media,opening_hours,needs_owner_review,ownership_verified_at" as never,
    )
    .eq("id" as never, invite.pre_registration_id as never)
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
      .from("pre_registration_claim_invites" as never)
      .update({ opened_at: new Date().toISOString() } as never)
      .eq("id" as never, invite.id as never)
      .eq("status" as never, "ACTIVE" as never);
    if (business.status === "INVITED") {
      await supabaseAdmin
        .from("pre_registered_businesses" as never)
        .update({ status: "LINK_OPENED" } as never)
        .eq("id" as never, business.id as never)
        .eq("status" as never, "INVITED" as never);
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
  .inputValidator((value: unknown) => z.object({ token: TOKEN }).parse(value))
  .handler(async ({ data, context }) => {
    const hash = await sha256Hex(data.token);
    const limit = await checkRateLimit(
      `pre_registration_claim:${context.userId}:${hash.slice(0, 16)}`,
      10,
      3600,
    );
    if (!limit.allowed) throw new Error("rate_limit_exceeded");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawResult, error } = await supabaseAdmin.rpc(
      "redeem_pre_registration_claim" as never,
      { _token_hash: hash, _user_id: context.userId } as never,
    );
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
  .inputValidator((value: unknown) =>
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
      .from("pre_registered_businesses" as never)
      .select(
        "id,name,slug,status,readiness,identity_classification,phone_e164,email,city,state,validation_issues,catalog_classification,provenance_status,catalog_visible,seo_indexable,claimed_shop_id,ownership_verified_at,published_at,created_at" as never,
        { count: "exact" },
      )
      .order("created_at" as never, { ascending: false })
      .range(data.page * data.page_size, (data.page + 1) * data.page_size - 1);
    if (data.status) query = query.eq("status" as never, data.status as never);
    if (data.state) query = query.eq("state" as never, data.state as never);
    if (data.search)
      query = query.or(
        `name.ilike.%${data.search.replace(/[%_,()]/g, "")}%,phone_e164.ilike.%${data.search.replace(/[%_,()]/g, "")}%` as never,
      );
    const { data: rows, count, error } = await query;
    if (error) throw new Error(error.message);
    return { rows: rows ?? [], total: count ?? 0 };
  });

export const getPreRegistrationMetrics = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("pre_registration_metrics" as never);
    if (error) throw new Error(error.message);
    return data as unknown as Record<string, number | boolean>;
  });

export const issuePreRegistrationInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) =>
    z
      .object({ id: z.string().uuid(), expires_days: z.number().int().min(1).max(90).default(30) })
      .parse(value),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rawBusiness } = await supabaseAdmin
      .from("pre_registered_businesses" as never)
      .select("id,status,readiness" as never)
      .eq("id" as never, data.id as never)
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
      .from("pre_registration_claim_invites" as never)
      .update({ status: "REVOKED" } as never)
      .eq("pre_registration_id" as never, data.id as never)
      .eq("status" as never, "ACTIVE" as never);
    const token = randomToken();
    const expiresAt = new Date(Date.now() + data.expires_days * 86400000).toISOString();
    const { error } = await supabaseAdmin.from("pre_registration_claim_invites" as never).insert({
      pre_registration_id: data.id,
      token_hash: await sha256Hex(token),
      status: "ACTIVE",
      expires_at: expiresAt,
      created_by: context.userId,
    } as never);
    if (error) throw new Error(error.message);
    await supabaseAdmin
      .from("pre_registered_businesses" as never)
      .update({ status: "INVITED" } as never)
      .eq("id" as never, data.id as never);
    return { token, claim_url: `/ativar/${token}`, expires_at: expiresAt };
  });

export const verifyPreRegistrationOwnership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) =>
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
      .from("pre_registered_businesses" as never)
      .update({
        ownership_verified_at: new Date().toISOString(),
        ownership_verified_by: context.userId,
        ownership_verification_method: data.method,
      } as never)
      .eq("id" as never, data.id as never);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
