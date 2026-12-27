import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { lido, ultimoAcesso } from "@/lib/plataforma/leitura.server";
import { PAPEIS } from "@/lib/plataforma/papeis";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

/* ===================================================================
 * Platform Users — Server Functions
 * Acesso: somente super_admin (verificado dentro de cada handler).
 * ===================================================================*/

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
  .validator((d: unknown) => listSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);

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
      supabaseAdmin.from("user_roles").select("user_id, role").in("user_id", ids),
      supabaseAdmin
        .from("shops")
        .select("id, name, plan, plan_status, owner_id")
        .in("owner_id", ids),
    ]);

    const acessoDe = await ultimoAcesso(supabaseAdmin);

    const profByid = new Map(
      lido(profilesRes, "os perfis").map((p) => [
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
    for (const r of lido(rolesRes, "as funções") as Array<{ user_id: string; role: string }>) {
      const arr = rolesByUser.get(r.user_id) ?? [];
      arr.push(r.role);
      rolesByUser.set(r.user_id, arr);
    }
    const shopsByOwner = new Map<
      string,
      Array<{ id: string; name: string; plan: string | null; plan_status: string | null }>
    >();
    for (const s of lido(shopsRes, "os estabelecimentos") as Array<{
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
        last_sign_in_at: acessoDe(u),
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
  .validator((d: unknown) => resetSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { userId, claims } = context;
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: u, error: getErr } = await supabaseAdmin.auth.admin.getUserById(data.user_id);
    if (getErr || !u.user) {
      throw new Error(
        "Não foi possível conferir a conta. Nenhum e-mail foi enviado. Tente de novo.",
      );
    }
    const { email, email_confirmed_at: confirmado } = u.user;
    // o endereço interno é o de quem entra pelo WhatsApp: ninguém lê aquela caixa
    if (!email || email.endsWith("@dz23.local")) {
      throw new Error(
        "Esta conta não tem e-mail, então nada foi enviado. A pessoa entra com o código do WhatsApp e não precisa de senha.",
      );
    }
    if (!confirmado) {
      throw new Error(
        "O e-mail desta conta não foi confirmado, então nada foi enviado. Confira o endereço com a pessoa e peça que ela use “Esqueci minha senha” na tela de entrada. Se ela não tem mais acesso a esse e-mail, precisa do resgate de conta.",
      );
    }

    const { comAuditoriaAntes } = await import("./platform-audit.server");
    const { origemDoSite } = await import("@/lib/config/publico");
    // o link entra na conta: vai só para o e-mail da pessoa, nunca para a tela da plataforma (item 1.165)
    await comAuditoriaAntes(
      {
        action: "user.password_reset",
        actor_id: userId,
        actor_email: (claims as { email?: string } | null)?.email ?? null,
        target_user_id: data.user_id,
        reason: data.reason ?? null,
      },
      async () => {
        // o texto do erro do Auth não vai para a tela nem para o log: pode citar o endereço ou o link
        const { error } = await supabaseAdmin.auth
          .resetPasswordForEmail(email, { redirectTo: `${origemDoSite()}/reset-password` })
          .catch(() => ({ error: { code: "sem_resposta" } }));
        if (error) {
          logger.error("[plataforma] e-mail de nova senha não saiu", { causa: error.code });
          throw new Error(
            "O e-mail para trocar a senha não saiu. Tente de novo em alguns minutos.",
          );
        }
      },
      "O e-mail de nova senha NÃO foi enviado: não foi possível registrar a ação na auditoria. Tente de novo.",
    );
    const { sendEmail } = await import("@/lib/email/send.server");
    const aviso = await sendEmail({
      to: email,
      subject: "A equipe do Brizu pediu uma nova senha para você",
      text: [
        "A equipe do Brizu pediu o e-mail para você criar uma nova senha. O link chega em outra mensagem e só você o recebe.",
        "Sua senha atual continua valendo até você criar outra.",
        `Se você não falou com o suporte, não use o link e avise a gente: ${origemDoSite()}/contato`,
      ].join("\n\n"),
      semResposta: true,
    }).catch(() => ({ ok: false }));
    if (!aviso.ok) logger.error("[plataforma] aviso de nova senha não saiu");
    return { ok: true as const, avisada: aviso.ok };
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
  .validator((d: unknown) => banSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { userId, claims } = context;
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // bloquear tira o acesso por fora da trava do último super_admin: antes, a função sai (e lá o
    // banco garante que sobra alguém para administrar a plataforma)
    const administraAPlataforma = async () => {
      const { data: papel, error } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", data.user_id)
        .eq("role", "super_admin")
        .maybeSingle();
      if (error) throw new Error("Não foi possível conferir as funções da conta. Tente de novo.");
      return !!papel;
    };
    const RECUSA =
      "Esta conta administra a plataforma e NÃO foi bloqueada. Retire antes a função Super Admin dela e tente de novo.";
    if (await administraAPlataforma()) throw new Error(RECUSA);
    const antes = await supabaseAdmin.auth.admin.getUserById(data.user_id);
    if (antes.error) {
      throw new Error("Não foi possível conferir a conta. Nada mudou. Tente de novo.");
    }

    const duration = `${data.duration_hours ?? 24 * 365 * 10}h`;
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.user_id, {
      ban_duration: duration,
    });
    if (error) throw new Error(error.message);
    // a função pode ter chegado durante o bloqueio; daqui em diante a troca de funções já enxerga a
    // conta bloqueada e não conta com ela. Sem conseguir conferir, o bloqueio também volta atrás
    const recusa = await administraAPlataforma().then(
      (administra) => (administra ? RECUSA : null),
      (e: Error) => e.message,
    );
    if (recusa) {
      // volta ao que era: bloqueio que já existia continua até a data dele
      const fim = antes.data.user.banned_until;
      const resta = fim ? Math.ceil((Date.parse(fim) - Date.now()) / 1000) : 0;
      const { error: erroVolta } = await supabaseAdmin.auth.admin.updateUserById(data.user_id, {
        ban_duration: resta > 0 ? `${resta}s` : "none",
      });
      throw new Error(
        erroVolta
          ? "O bloqueio não foi confirmado e a conta pode ter ficado bloqueada. Confira em Usuários e reative se for o caso."
          : recusa,
      );
    }

    const evento = {
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
      metadata: { duration },
    };
    // sem registro a conta fica bloqueada mesmo assim (contém um dano em curso), e a tela avisa
    const { logPlatformAudit } = await import("./platform-audit.server");
    const registrado = await logPlatformAudit({ ...evento, action: "user.banned" });
    // o banimento do Auth só impede renovar: sem isto, quem já estava dentro seguia até o token vencer
    const { data: saiuTudo, error: erroSessoes } = await supabaseAdmin.rpc(
      "brizu_encerrar_sessoes",
      { _user_id: data.user_id },
    );
    if (erroSessoes || saiuTudo !== true) {
      await logPlatformAudit({ ...evento, action: "user.banned_sessions_left" });
      throw new Error(
        "A conta foi bloqueada, mas não foi possível encerrar as sessões abertas. Bloqueie de novo para tentar outra vez.",
      );
    }
    return { ok: true as const, registrado };
  });

export const platformUnbanUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ user_id: z.string().uuid(), reason: z.string().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId, claims } = context;
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.user_id, {
      ban_duration: "none",
    });
    if (error) throw new Error(error.message);

    const { logPlatformAudit } = await import("./platform-audit.server");
    const registrado = await logPlatformAudit({
      action: "user.unbanned",
      actor_id: userId,
      actor_email: (claims as { email?: string } | null)?.email ?? null,
      target_user_id: data.user_id,
      reason: data.reason ?? null,
    });
    return { ok: true as const, registrado };
  });

/* ---------------- Change Role ---------------- */
const roleSchema = z.object({
  user_id: z.string().uuid(),
  role: z.enum(PAPEIS),
  grant: z.boolean(),
  reason: z.string().optional(),
});

export const platformSetUserRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => roleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { userId, claims } = context;
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { mudarPapeis } = await import("./mudar-papeis.server");
    const { depois } = await mudarPapeis(supabaseAdmin, {
      ator: userId,
      atorEmail: (claims as { email?: string } | null)?.email ?? null,
      conta: data.user_id,
      modo: data.grant ? "conceder" : "retirar",
      papeis: [data.role],
      motivo: data.reason,
    });
    return { ok: true as const, roles: depois };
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

interface AuditLogRow {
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
  .validator((d: unknown) => auditSchema.parse(d ?? {}))
  .handler(async ({ data, context }): Promise<{ items: AuditLogRow[] }> => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let q = supabaseAdmin
      .from("platform_audit_log")
      .select(
        "id, action, actor_id, actor_email, target_user_id, target_shop_id, reason, metadata, ip_address, user_agent, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(data.limit);

    if (data.target_user_id) q = q.eq("target_user_id", data.target_user_id);
    if (data.target_shop_id) q = q.eq("target_shop_id", data.target_shop_id);
    if (data.actor_id) q = q.eq("actor_id", data.actor_id);
    if (data.action) q = q.eq("action", data.action);

    return { items: lido(await q, "a auditoria") as unknown as AuditLogRow[] };
  });
