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
        // uma chave por envio do assistente (a tela gera): repetir o envio com a
        // mesma chave devolve a mesma loja (migração 20261124002070)
        idempotency_key: z.string().uuid(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { idempotency_key: chave, ...pedido } = data;

    // 1) intenção durável ANTES do convite (efeito externo); acha o dono por e-mail
    const ini = await supabaseAdmin.rpc("brizu_plataforma_iniciar_loja", {
      _chave: chave,
      _ator: context.userId,
      _dados: dadosDaCriacaoDeLoja(pedido) as never,
    });
    if (ini.error) throw new Error(mensagemDaCriacaoDeLoja(ini.error.message));
    const inicio = ini.data as {
      ok?: boolean;
      status?: string;
      error?: string;
      owner_id?: string | null;
      convite_pendente?: boolean;
      shop_id?: string | null;
      slug?: string | null;
    } | null;
    if (inicio?.ok !== true) throw new Error(mensagemDaCriacaoDeLoja(inicio?.error ?? null));
    // já concluída (envio repetido): a mesma loja
    if (inicio.status === "CONCLUIDA") {
      if (!inicio.shop_id) {
        throw new Error("Este envio já criou uma loja que depois foi removida. Envie de novo.");
      }
      return {
        ok: true,
        shop_id: inicio.shop_id,
        slug: inicio.slug ?? null,
        owner_id: inicio.owner_id ?? null,
      };
    }

    // 2) convite (efeito externo): quando o dono não tem conta, ou quando a conta
    //    é convidada e ainda não aceitou (o convite anterior pode não ter chegado).
    //    QUALQUER erro de envio para aqui, sem concluir: a loja só nasce depois
    //    que o convite saiu (auditoria 002070, rodada 2)
    let ownerId = inicio.owner_id ?? null;
    if (!ownerId || inicio.convite_pendente === true) {
      const { data: invited, error: invErr } = await supabaseAdmin.auth.admin.inviteUserByEmail(
        data.owner_email,
        { data: { full_name: data.owner_name, phone: data.owner_phone ?? null } },
      );
      if (invErr || !invited?.user?.id) {
        throw new Error("Falha ao convidar o proprietário. Tente de novo (o envio é retomado).");
      }
      // reenvio: tem de ser a MESMA conta que o banco achou
      if (ownerId && invited.user.id !== ownerId) {
        throw new Error(mensagemDaCriacaoDeLoja("dono_invalido"));
      }
      ownerId = invited.user.id;
    }

    // 3) todas as escritas no banco numa transação (perfil, papel, loja, membro,
    //    regra de falta, módulos, auditoria); falha no meio não deixa nada
    const fim = await supabaseAdmin.rpc("brizu_plataforma_concluir_loja", {
      _chave: chave,
      _ator: context.userId,
      _dono: ownerId,
    });
    if (fim.error) throw new Error(mensagemDaCriacaoDeLoja(fim.error.message));
    const criada = fim.data as {
      ok?: boolean;
      shop_id?: string;
      slug?: string;
      owner_id?: string;
    } | null;
    if (criada?.ok !== true || !criada.shop_id) throw new Error(mensagemDaCriacaoDeLoja(null));
    return {
      ok: true,
      shop_id: criada.shop_id,
      slug: criada.slug ?? null,
      owner_id: criada.owner_id ?? null,
    };
  });

/**
 * O pedido do assistente como a intenção gravada no banco: campos fixos, vazios
 * como nulo, módulos sem repetição e em ordem (o hash da intenção compara o
 * mesmo pedido), e a base do slug.
 */
export function dadosDaCriacaoDeLoja(p: {
  name: string;
  cnpj?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  address?: string | null;
  owner_name: string;
  owner_email: string;
  owner_phone?: string | null;
  plan: string;
  plan_cycle: string;
  trial_days: number;
  flags: string[];
}): Record<string, unknown> {
  const vazio = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  return {
    name: p.name.trim(),
    slug_base: slugify(p.name),
    cnpj: vazio(p.cnpj),
    city: vazio(p.city),
    state: vazio(p.state),
    zip: vazio(p.zip),
    address: vazio(p.address),
    owner_name: p.owner_name.trim(),
    owner_email: p.owner_email.trim().toLowerCase(),
    owner_phone: vazio(p.owner_phone),
    plan: p.plan,
    plan_cycle: p.plan_cycle,
    trial_days: p.trial_days,
    flags: [...new Set(p.flags)].sort(),
  };
}

/** Erro da criação de loja para a tela: códigos conhecidos viram texto; o resto, genérico. */
export function mensagemDaCriacaoDeLoja(mensagem: string | null | undefined): string {
  if (mensagem?.includes("idempotency_key_reused")) {
    return "Este envio já foi usado com outros dados. Envie de novo (o próximo envio é novo).";
  }
  if (mensagem?.includes("forbidden")) return "Forbidden: super_admin only";
  if (mensagem?.includes("slug_unavailable")) {
    return "Não foi possível gerar um endereço (slug) único para a loja.";
  }
  if (mensagem?.includes("dados_invalidos")) return "Dados da loja inválidos.";
  if (mensagem?.includes("conta_nao_verificada")) {
    return "Já existe uma conta NÃO confirmada com este e-mail. Peça ao dono para confirmar o e-mail (ou remova a conta) antes de criar a loja.";
  }
  if (mensagem?.includes("dono_invalido")) {
    return "A conta do proprietário não confere com o e-mail informado.";
  }
  return "Não foi possível criar a loja. Tente de novo (o envio é retomado sem duplicar).";
}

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
