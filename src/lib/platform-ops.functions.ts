/**
 * Platform Operations — M17 Wizard, M18 Recovery, M19 Sofia, M20 WhatsApp,
 * M25 Analytics, M26 Security. Todas as funções exigem super_admin.
 */
import { createServerFn } from "@tanstack/react-start";
import { cnpjValido, normalizarCnpj } from "@/lib/cnpj";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logPlatformAudit } from "@/lib/platform-audit.server";

import { assertSuperAdmin } from "@/lib/platform-auth.server";

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);

const DEFAULT_FLAGS = ["marketplace", "sofia", "whatsapp", "finance", "loyalty", "campaigns"];

/* ============================================================
 * M17 — Wizard de criação manual de barbearia
 * ============================================================ */
export const platformCreateShopWizard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        name: z.string().min(2).max(120),
        // CNPJ como texto canônico (sem máscara, maiúsculo), sem perder as letras
        // do CNPJ alfanumérico (TEC-09); vazio vira nulo
        cnpj: z
          .string()
          .optional()
          .nullable()
          .refine((v) => !v?.trim() || cnpjValido(v), { message: "CNPJ inválido" })
          .transform((v) => (v ? normalizarCnpj(v) || null : null)),
        city: z.string().optional().nullable(),
        state: z.string().optional().nullable(),
        zip: z.string().optional().nullable(),
        address: z.string().optional().nullable(),
        owner_name: z.string().min(2).max(120),
        owner_email: z.string().email(),
        owner_phone: z.string().optional().nullable(),
        plan: z.enum(["starter", "growth", "business", "enterprise"]),
        plan_cycle: z.enum(["monthly", "sixMonth", "yearly"]).default("monthly"),
        trial_days: z.number().int().min(0).max(90).default(7),
        flags: z.array(z.string()).default(DEFAULT_FLAGS),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1) Obter ou convidar owner
    let ownerId: string | null = null;
    const { data: existing } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const found = existing?.users?.find(
      (u) => (u.email ?? "").toLowerCase() === data.owner_email.toLowerCase(),
    );
    if (found) {
      ownerId = found.id;
    } else {
      const { data: invited, error: invErr } = await supabaseAdmin.auth.admin.inviteUserByEmail(
        data.owner_email,
        { data: { full_name: data.owner_name, phone: data.owner_phone ?? null } },
      );
      if (invErr) throw new Error(`Falha ao convidar owner: ${invErr.message}`);
      ownerId = invited.user!.id;
    }

    // 2) Garantir profile
    await supabaseAdmin
      .from("profiles")
      .upsert(
        { id: ownerId!, full_name: data.owner_name, phone: data.owner_phone ?? null },
        { onConflict: "id" },
      );

    // 3) Garantir role 'owner'
    await supabaseAdmin.from("user_roles").insert({ user_id: ownerId!, role: "owner" }).select();

    // 4) Slug único
    let slug = slugify(data.name);
    if (!slug) slug = `loja-${Date.now()}`;
    let attempt = 0;
    while (true) {
      const candidate = attempt === 0 ? slug : `${slug}-${attempt}`;
      const { data: ex } = await supabaseAdmin
        .from("shops")
        .select("id")
        .eq("slug", candidate)
        .maybeSingle();
      if (!ex) {
        slug = candidate;
        break;
      }
      attempt += 1;
      if (attempt > 50) throw new Error("Não foi possível gerar slug único");
    }

    // 5) Criar shop
    const trialEnds = new Date(Date.now() + data.trial_days * 86_400_000).toISOString();
    const { data: shop, error: shopErr } = await supabaseAdmin
      .from("shops")
      .insert({
        owner_id: ownerId!,
        name: data.name,
        slug,
        cnpj: data.cnpj ?? null,
        city: data.city ?? null,
        state: data.state ?? null,
        zip: data.zip ?? null,
        address: data.address ?? null,
        email: data.owner_email,
        phone: data.owner_phone ?? null,
        plan: data.plan,
        plan_cycle: data.plan_cycle,
        plan_status: data.trial_days > 0 ? "trialing" : "active",
        trial_ends_at: data.trial_days > 0 ? trialEnds : null,
        marketplace_visible: true,
      })
      .select("id,slug")
      .single();
    if (shopErr) throw new Error(`Falha ao criar shop: ${shopErr.message}`);

    // 6) shop_members + no_show_rules + feature_flags
    await supabaseAdmin
      .from("shop_members")
      .insert({ shop_id: shop.id, user_id: ownerId!, role: "owner" });
    await supabaseAdmin.from("no_show_rules").insert({ shop_id: shop.id });
    if (data.flags.length) {
      await supabaseAdmin
        .from("feature_flags")
        .insert(data.flags.map((f) => ({ shop_id: shop.id, flag_key: f, enabled: true })));
    }

    await logPlatformAudit({
      action: "shop.create_wizard",
      actor_id: context.userId,
      target_user_id: ownerId,
      target_shop_id: shop.id,
      metadata: {
        plan: data.plan,
        cycle: data.plan_cycle,
        trial_days: data.trial_days,
        flags: data.flags,
      },
    });

    return { ok: true, shop_id: shop.id, slug: shop.slug, owner_id: ownerId };
  });

/* ============================================================
 * M18 — Tenant Recovery
 * ============================================================ */
export const platformRecoveryRecreateOwner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({ shop_id: z.string().uuid(), email: z.string().email(), name: z.string().min(2) })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    let owner = existing?.users?.find(
      (u) => (u.email ?? "").toLowerCase() === data.email.toLowerCase(),
    );
    if (!owner) {
      const { data: inv, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(data.email, {
        data: { full_name: data.name },
      });
      if (error) throw new Error(error.message);
      owner = inv.user!;
    }

    await supabaseAdmin
      .from("profiles")
      .upsert({ id: owner.id, full_name: data.name }, { onConflict: "id" });
    await supabaseAdmin.from("user_roles").insert({ user_id: owner.id, role: "owner" }).select();
    await supabaseAdmin.from("shops").update({ owner_id: owner.id }).eq("id", data.shop_id);
    await supabaseAdmin.from("shop_members").upsert(
      { shop_id: data.shop_id, user_id: owner.id, role: "owner" },
      {
        onConflict: "shop_id,user_id",
      },
    );

    await logPlatformAudit({
      action: "recovery.recreate_owner",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      target_user_id: owner.id,
      metadata: { email: data.email },
    });
    return { ok: true, owner_id: owner.id };
  });

export const platformRecoveryResetFlags = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shop_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("feature_flags").delete().eq("shop_id", data.shop_id);
    await supabaseAdmin
      .from("feature_flags")
      .insert(DEFAULT_FLAGS.map((f) => ({ shop_id: data.shop_id, flag_key: f, enabled: true })));
    await logPlatformAudit({
      action: "recovery.reset_flags",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
    });
    return { ok: true };
  });

export const platformRecoveryFixRoles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ user_id: z.string().uuid(), roles: z.array(z.string()) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("user_roles").delete().eq("user_id", data.user_id);
    if (data.roles.length) {
      await supabaseAdmin
        .from("user_roles")
        .insert(data.roles.map((r) => ({ user_id: data.user_id, role: r })) as never);
    }
    await logPlatformAudit({
      action: "recovery.fix_roles",
      actor_id: context.userId,
      target_user_id: data.user_id,
      metadata: { roles: data.roles },
    });
    return { ok: true };
  });

/* ============================================================
 * M19 — Sofia Operations
 * ============================================================ */
export const platformSofiaOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({ shop_id: z.string().uuid().optional() })
      .partial()
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let threadsQ = supabaseAdmin
      .from("sofia_threads")
      .select("id,shop_id,title,user_id,created_at,updated_at")
      .order("updated_at", { ascending: false })
      .limit(100);
    let actionsQ = supabaseAdmin
      .from("sofia_actions")
      .select("id,shop_id,kind,title,status,created_at,executed_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (data.shop_id) {
      threadsQ = threadsQ.eq("shop_id", data.shop_id);
      actionsQ = actionsQ.eq("shop_id", data.shop_id);
    }

    const [threads, actions, shops] = await Promise.all([
      threadsQ,
      actionsQ,
      supabaseAdmin
        .from("shops")
        .select("id,name,slug,ai_paused_until,ai_auto_reply_enabled")
        .order("name")
        .limit(500),
    ]);

    const failed = (actions.data ?? []).filter(
      (a) => a.status === "failed" || a.status === "error",
    ).length;
    return {
      shops: shops.data ?? [],
      threads: threads.data ?? [],
      actions: actions.data ?? [],
      stats: {
        threads: threads.data?.length ?? 0,
        actions: actions.data?.length ?? 0,
        failed,
      },
    };
  });

export const platformSofiaSetPause = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
        minutes: z
          .number()
          .int()
          .min(0)
          .max(60 * 24 * 7),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const until =
      data.minutes > 0 ? new Date(Date.now() + data.minutes * 60_000).toISOString() : null;
    await supabaseAdmin.from("shops").update({ ai_paused_until: until }).eq("id", data.shop_id);
    await logPlatformAudit({
      action: "sofia.pause",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      metadata: { minutes: data.minutes },
    });
    return { ok: true, until };
  });

export const platformSofiaUpdatePrompt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shop_id: z.string().uuid(), prompt: z.string().max(8000) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("shop_secrets").upsert(
      { shop_id: data.shop_id, ai_system_prompt: data.prompt },
      {
        onConflict: "shop_id",
      },
    );
    await logPlatformAudit({
      action: "sofia.prompt_update",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
    });
    return { ok: true };
  });

/* ============================================================
 * M20 — WhatsApp Operations
 * ============================================================ */
export const platformWhatsAppOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [shops, convs, logs] = await Promise.all([
      supabaseAdmin
        .from("shops")
        .select(
          "id,name,slug,whatsapp_instance,whatsapp_instance_name,whatsapp_status,ai_auto_reply_enabled",
        )
        .order("name")
        .limit(500),
      supabaseAdmin
        .from("whatsapp_conversations")
        .select("id,shop_id,status,unread_count,last_message_at")
        .order("last_message_at", { ascending: false })
        .limit(500),
      supabaseAdmin
        .from("whatsapp_message_logs")
        .select("id,shop_id,level,created_at")
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
    const failedByShop = new Map<string, number>();
    // whatsapp_message_logs nao tem coluna `status`: a severidade e `level`,
    // e o webhook grava level:"error" justamente quando o envio falha
    // (evolution-webhook/$instanceId.ts). Pedindo `status` o PostgREST devolvia
    // 400 e o painel mostrava 0 falhas para toda loja, sempre.
    type LogRow = { shop_id: string; level: string | null };
    for (const l of (logs.data ?? []) as unknown as LogRow[]) {
      if (l.level === "error") {
        failedByShop.set(l.shop_id, (failedByShop.get(l.shop_id) ?? 0) + 1);
      }
    }
    const convByShop = new Map<string, number>();
    for (const c of convs.data ?? []) {
      convByShop.set(c.shop_id, (convByShop.get(c.shop_id) ?? 0) + 1);
    }
    return {
      items: (shops.data ?? []).map((s) => ({
        ...s,
        conversations: convByShop.get(s.id) ?? 0,
        failed_messages: failedByShop.get(s.id) ?? 0,
      })),
    };
  });

export const platformWhatsAppResetStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
      })
      .strict()
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { getEvolutionStatus } = await import("@/lib/quest/whatsapp.server");
    const status = await getEvolutionStatus(data.shop_id);
    if (status.state === "ERROR") {
      throw new Error(status.errorMessage || "Evolution indisponível para reconciliação");
    }
    await logPlatformAudit({
      action: "whatsapp.reset_status",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      metadata: { derived_state: status.state, instance_name: status.instanceName },
    });
    return { ok: true, status };
  });

/* ============================================================
 * M25 — Platform Analytics
 * ============================================================ */
const PLAN_PRICES_CENTS: Record<string, number> = {
  free: 0,
  starter: 9900,
  growth: 19900,
  business: 39900,
  enterprise: 79900,
  pro: 19900,
};

export const platformAnalyticsOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const now = Date.now();
    const d30 = new Date(now - 30 * 86_400_000).toISOString();
    const d60 = new Date(now - 60 * 86_400_000).toISOString();

    const [shopsR, financeR, canceledR] = await Promise.all([
      supabaseAdmin
        .from("shops")
        .select("id,plan,plan_status,plan_cycle,created_at,trial_ends_at")
        .limit(5000),
      supabaseAdmin
        .from("finance_entries")
        .select("amount_cents,kind,entry_date")
        .gte("entry_date", d30.slice(0, 10))
        .limit(50000),
      supabaseAdmin
        .from("shops")
        .select("id,updated_at")
        .eq("plan_status", "canceled")
        .gte("updated_at", d30)
        .limit(5000),
    ]);

    const shops = shopsR.data ?? [];
    const active = shops.filter((s) => s.plan_status === "active");
    const trialing = shops.filter((s) => s.plan_status === "trialing");
    const past_due = shops.filter((s) => s.plan_status === "past_due");
    const canceled = shops.filter((s) => s.plan_status === "canceled");

    let mrrCents = 0;
    for (const s of active) {
      const price = PLAN_PRICES_CENTS[(s.plan ?? "").toLowerCase()] ?? 0;
      mrrCents += s.plan_cycle === "yearly" ? Math.round((price * 12) / 12) : price;
    }
    const arrCents = mrrCents * 12;

    const new30 = shops.filter(
      (s) => new Date(s.created_at).getTime() >= now - 30 * 86_400_000,
    ).length;
    const new60_30 = shops.filter((s) => {
      const t = new Date(s.created_at).getTime();
      return t < now - 30 * 86_400_000 && t >= now - 60 * 86_400_000;
    }).length;

    const trialConverted = shops.filter(
      (s) =>
        s.trial_ends_at && new Date(s.trial_ends_at).getTime() < now && s.plan_status === "active",
    ).length;
    const trialEnded = shops.filter(
      (s) => s.trial_ends_at && new Date(s.trial_ends_at).getTime() < now,
    ).length;
    const trialConversionRate = trialEnded > 0 ? (trialConverted / trialEnded) * 100 : 0;

    const churnRate =
      active.length + (canceledR.data?.length ?? 0) > 0
        ? ((canceledR.data?.length ?? 0) / (active.length + (canceledR.data?.length ?? 0))) * 100
        : 0;

    // GMV (volume processado pelas barbearias nos últimos 30d)
    const gmvCents = (financeR.data ?? [])
      .filter((r) => r.kind === "income")
      .reduce((s, r) => s + (r.amount_cents ?? 0), 0);

    // LTV estimado: MRR médio por cliente / churn mensal
    const arpu = active.length > 0 ? mrrCents / active.length : 0;
    const churnMonthly = churnRate / 100;
    const ltvCents = churnMonthly > 0 ? Math.round(arpu / churnMonthly) : arpu * 24;

    return {
      mrr_cents: mrrCents,
      arr_cents: arrCents,
      gmv_30d_cents: gmvCents,
      arpu_cents: Math.round(arpu),
      ltv_cents: ltvCents,
      counts: {
        total: shops.length,
        active: active.length,
        trialing: trialing.length,
        past_due: past_due.length,
        canceled: canceled.length,
      },
      growth: { new_30d: new30, new_prev_30d: new60_30 },
      trial_conversion_rate: trialConversionRate,
      churn_rate_30d: churnRate,
    };
  });

/* ============================================================
 * M26 — Security Center
 * ============================================================ */
export const platformSecurityOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const sensitive = [
      "shop.delete",
      "shop.change_owner",
      "shop.suspend",
      "recovery.recreate_owner",
      "recovery.fix_roles",
      "user.ban",
      "user.impersonate",
      "sofia.pause",
      "shop.impersonate_owner",
    ];

    const [auditR, usersR] = await Promise.all([
      supabaseAdmin
        .from("platform_audit_log")
        .select(
          "id,actor_id,actor_email,action,target_user_id,target_shop_id,ip_address,user_agent,created_at,metadata",
        )
        .order("created_at", { ascending: false })
        .limit(300),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);

    const audit = auditR.data ?? [];
    const sensitiveEvents = audit.filter((a) => sensitive.includes(a.action));

    // Agrupa IPs com muitas ações
    const ipCount = new Map<string, number>();
    for (const a of audit) {
      if (a.ip_address) ipCount.set(a.ip_address, (ipCount.get(a.ip_address) ?? 0) + 1);
    }
    const suspiciousIps = [...ipCount.entries()]
      .filter(([, n]) => n >= 10)
      .map(([ip, count]) => ({ ip, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const users = usersR.data?.users ?? [];
    const banned = users.filter(
      (u) => u.banned_until && new Date(u.banned_until).getTime() > Date.now(),
    );

    return {
      recent: audit.slice(0, 100),
      sensitive: sensitiveEvents.slice(0, 100),
      suspicious_ips: suspiciousIps,
      banned_users: banned.map((u) => ({ id: u.id, email: u.email, banned_until: u.banned_until })),
      totals: { events: audit.length, banned: banned.length, sensitive: sensitiveEvents.length },
    };
  });

export const platformSecurityBlockIp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ ip: z.string().min(3), reason: z.string().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    // Registra o bloqueio em platform_settings (sem firewall externo).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: cur } = await supabaseAdmin
      .from("platform_settings")
      .select("key,value")
      .eq("key", "blocked_ips")
      .maybeSingle();
    const curValue = (cur?.value ?? null) as { list?: unknown } | null;
    const list: string[] = Array.isArray(curValue?.list)
      ? (curValue!.list as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    if (!list.includes(data.ip)) list.push(data.ip);
    await supabaseAdmin
      .from("platform_settings")
      .upsert(
        { key: "blocked_ips", value: { list, updated_at: new Date().toISOString() } },
        { onConflict: "key" },
      );
    await logPlatformAudit({
      action: "security.block_ip",
      actor_id: context.userId,
      metadata: { ip: data.ip, reason: data.reason ?? null },
    });
    return { ok: true, blocked: list };
  });
