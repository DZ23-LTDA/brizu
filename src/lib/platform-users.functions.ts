import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/* ===================================================================
 * Platform Users — Server Functions
 * Acesso: somente super_admin (verificado dentro de cada handler).
 * ===================================================================*/

async function assertSuperAdmin(
  supabase: ReturnType<typeof Object> & {
    rpc: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>;
  },
  userId: string,
) {
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "super_admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: super_admin only");
}

export interface PlatformUserRow {
  id: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  roles: string[];
  shops: Array<{ id: string; name: string; plan: string | null; plan_status: string | null }>;
  last_sign_in_at: string | null;
  created_at: string | null;
  banned_until: string | null;
}

const listSchema = z.object({
  search: z.string().optional(),
  role: z.string().optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});

export const platformListUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => listSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertSuperAdmin(supabase as never, userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Lista todos os usuários do auth (paginado, max 1000 por página da API)
    const perPage = data.pageSize;
    const page = data.page;
    const { data: auth, error: authErr } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (authErr) throw new Error(authErr.message);

    const ids = auth.users.map((u) => u.id);
    if (ids.length === 0) {
      return { users: [] as PlatformUserRow[], total: auth.users.length };
    }

    const [profilesRes, rolesRes, shopsRes] = await Promise.all([
      supabaseAdmin.from("profiles").select("id, full_name, phone, avatar_url").in("id", ids),
      supabaseAdmin
        .from("user_roles" as never)
        .select("user_id, role")
        .in("user_id", ids),
      supabaseAdmin
        .from("shops")
        .select("id, name, plan, plan_status, owner_id")
        .in("owner_id", ids),
    ]);

    const profByid = new Map(
      (profilesRes.data ?? []).map((p) => [
        p.id,
        p as {
          id: string;
          full_name: string | null;
          phone: string | null;
          avatar_url: string | null;
        },
      ]),
    );
    const rolesByUser = new Map<string, string[]>();
    for (const r of (rolesRes.data ?? []) as Array<{ user_id: string; role: string }>) {
      const arr = rolesByUser.get(r.user_id) ?? [];
      arr.push(r.role);
      rolesByUser.set(r.user_id, arr);
    }
    const shopsByOwner = new Map<
      string,
      Array<{ id: string; name: string; plan: string | null; plan_status: string | null }>
    >();
    for (const s of (shopsRes.data ?? []) as Array<{
      id: string;
      name: string;
      plan: string | null;
      plan_status: string | null;
      owner_id: string;
    }>) {
      const arr = shopsByOwner.get(s.owner_id) ?? [];
      arr.push({ id: s.id, name: s.name, plan: s.plan, plan_status: s.plan_status });
      shopsByOwner.set(s.owner_id, arr);
    }

    let users: PlatformUserRow[] = auth.users.map((u) => {
      const prof = profByid.get(u.id);
      return {
        id: u.id,
        email: u.email ?? null,
        full_name: prof?.full_name ?? (u.user_metadata?.full_name as string | undefined) ?? null,
        phone: prof?.phone ?? null,
        avatar_url: prof?.avatar_url ?? null,
        roles: rolesByUser.get(u.id) ?? [],
        shops: shopsByOwner.get(u.id) ?? [],
        last_sign_in_at: u.last_sign_in_at ?? null,
        created_at: u.created_at ?? null,
        banned_until: (u as unknown as { banned_until?: string }).banned_until ?? null,
      };
    });

    // Filtros server-side em memória (página atual)
    if (data.search) {
      const q = data.search.toLowerCase();
      users = users.filter(
        (u) =>
          (u.email?.toLowerCase().includes(q) ?? false) ||
          (u.full_name?.toLowerCase().includes(q) ?? false) ||
          (u.phone?.toLowerCase().includes(q) ?? false),
      );
    }
    if (data.role) {
      users = users.filter((u) => u.roles.includes(data.role!));
    }

    return { users, total: users.length };
  });

/* ---------------- Reset Password ---------------- */
const resetSchema = z.object({ user_id: z.string().uuid(), reason: z.string().optional() });

export const platformResetPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => resetSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId, claims } = context;
    await assertSuperAdmin(supabase as never, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: u, error: getErr } = await supabaseAdmin.auth.admin.getUserById(data.user_id);
    if (getErr || !u.user?.email) throw new Error(getErr?.message ?? "Usuário sem email");

    const { data: link, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: u.user.email,
    });
    if (linkErr) throw new Error(linkErr.message);

    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: "user.password_reset",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
    });
    return { ok: true as const, action_link: link.properties?.action_link ?? null };
  });

/* ---------------- Ban / Unban ---------------- */
const banSchema = z.object({
  user_id: z.string().uuid(),
  duration_hours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .optional(),
  reason: z.string().optional(),
});

export const platformBanUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => banSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId, claims } = context;
    await assertSuperAdmin(supabase as never, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const duration = `${data.duration_hours ?? 24 * 365 * 10}h`;
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.user_id, {
      ban_duration: duration,
    } as never);
    if (error) throw new Error(error.message);

    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: "user.banned",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
      metadata: { duration },
    });
    return { ok: true as const };
  });

export const platformUnbanUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ user_id: z.string().uuid(), reason: z.string().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId, claims } = context;
    await assertSuperAdmin(supabase as never, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.user_id, {
      ban_duration: "none",
    } as never);
    if (error) throw new Error(error.message);

    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: "user.unbanned",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
    });
    return { ok: true as const };
  });

/* ---------------- Change Role ---------------- */
const APP_ROLES = [
  "super_admin",
  "owner",
  "admin",
  "manager",
  "reception",
  "professional",
  "customer",
  "user",
] as const;

const roleSchema = z.object({
  user_id: z.string().uuid(),
  role: z.enum(APP_ROLES),
  grant: z.boolean(),
  reason: z.string().optional(),
});

export const platformSetUserRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => roleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId, claims } = context;
    await assertSuperAdmin(supabase as never, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    if (data.grant) {
      const { error } = await supabaseAdmin
        .from("user_roles" as never)
        .upsert({ user_id: data.user_id, role: data.role } as never, {
          onConflict: "user_id,role",
        });
      if (error) throw new Error(error.message);
    } else {
      const { error } = await supabaseAdmin
        .from("user_roles" as never)
        .delete()
        .eq("user_id", data.user_id)
        .eq("role", data.role);
      if (error) throw new Error(error.message);
    }

    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: data.grant ? "user.role_granted" : "user.role_revoked",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
      metadata: { role: data.role },
    });
    return { ok: true as const };
  });

/* ---------------- Impersonation (magic link) ---------------- */
const impersonateSchema = z.object({ user_id: z.string().uuid(), reason: z.string().min(3) });

export const platformImpersonate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => impersonateSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId, claims } = context;
    await assertSuperAdmin(supabase as never, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: u, error: getErr } = await supabaseAdmin.auth.admin.getUserById(data.user_id);
    if (getErr || !u.user?.email) throw new Error(getErr?.message ?? "Usuário sem email");

    const { data: link, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: u.user.email,
    });
    if (linkErr) throw new Error(linkErr.message);

    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: "user.impersonated",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason,
      metadata: { target_email: u.user.email },
    });

    return {
      ok: true as const,
      action_link: link.properties?.action_link ?? null,
      target_email: u.user.email,
    };
  });

/* ---------------- Audit Log Query ---------------- */
const auditSchema = z.object({
  target_user_id: z.string().uuid().optional(),
  target_shop_id: z.string().uuid().optional(),
  actor_id: z.string().uuid().optional(),
  action: z.string().optional(),
  limit: z.number().int().min(1).max(500).default(100),
});

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export interface AuditLogRow {
  id: string;
  action: string;
  actor_id: string | null;
  actor_email: string | null;
  target_user_id: string | null;
  target_shop_id: string | null;
  reason: string | null;
  metadata: JsonValue;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export const platformListAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => auditSchema.parse(d ?? {}))
  .handler(async ({ data, context }): Promise<{ items: AuditLogRow[] }> => {
    const { supabase, userId } = context;
    await assertSuperAdmin(supabase as never, userId);

    let q = supabase
      .from("platform_audit_log" as never)
      .select(
        "id, action, actor_id, actor_email, target_user_id, target_shop_id, reason, metadata, ip_address, user_agent, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(data.limit);

    if (data.target_user_id) q = q.eq("target_user_id", data.target_user_id);
    if (data.target_shop_id) q = q.eq("target_shop_id", data.target_shop_id);
    if (data.actor_id) q = q.eq("actor_id", data.actor_id);
    if (data.action) q = q.eq("action", data.action);

    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return { items: (rows ?? []) as unknown as AuditLogRow[] };
  });
