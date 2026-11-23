/**
 * Server functions for outbound email.
 *
 * SECURITY MODEL (Broken Access Control hardening — Etapa BAC/RLS):
 * - `sendEmailFn` / `sendNotificationFn`: free-form subject/body or recipient
 *   are dangerous as an open relay. Restricted to super_admin members only.
 * - `sendTemplateFn`: limited to a hard allowlist of templates and the
 *   recipient must be EITHER the caller's own authenticated email OR a
 *   `clients.email` that belongs to a shop the caller is a member of. This
 *   prevents any authenticated user from spamming arbitrary inboxes (which
 *   also previously enabled phishing using DZ23's domain reputation).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { sendEmail } from "./send.server";
import { renderTemplate, type TemplateName, type TemplateData } from "./templates";
import { isSuperAdmin } from "@/lib/platform-auth.server";

const ALLOWED_SELF_SERVE_TEMPLATES: ReadonlyArray<TemplateName> = [
  "welcome",
  "password-reset",
  "booking-confirmation",
  "notification",
];

/*
 * P1-EMAIL-ADMIN: esta checagem consultava a tabela `platform_admins`, que NÃO
 * existe no schema. Como o parâmetro `supabase` era um `SupabaseClient` sem o
 * generic `Database`, o TypeScript aceitava o nome; em runtime o PostgREST
 * devolvia erro, o erro era descartado (`const { data }`) e a função retornava
 * `false` para todo mundo. Resultado: `sendEmailFn`, `sendNotificationFn` e os
 * templates privilegiados respondiam `forbidden` até para um super_admin
 * legítimo, sem nada indicando o motivo.
 *
 * Passa a usar o mesmo mecanismo do resto da plataforma: a RPC `has_role` sobre
 * `user_roles`, com o cliente tipado e sem engolir erro de infraestrutura.
 */

async function recipientIsAuthorized(
  supabase: import("@supabase/supabase-js").SupabaseClient,
  callerEmail: string | null,
  recipient: string,
): Promise<boolean> {
  if (callerEmail && recipient.toLowerCase() === callerEmail.toLowerCase()) return true;
  // Caller may email clients of shops they are a member of. RLS on `clients`
  // already enforces that the row is only visible to members, so a positive
  // hit here is proof of authorization.
  const { data } = await supabase
    .from("clients")
    .select("id")
    .eq("email", recipient)
    .limit(1)
    .maybeSingle();
  return Boolean(data);
}

const EmailFnSchema = z.object({
  to: z.union([z.string().email(), z.array(z.string().email()).min(1).max(50)]),
  subject: z.string().min(1).max(200),
  html: z.string().max(100_000).optional(),
  text: z.string().max(20_000).optional(),
  replyTo: z.string().email().optional(),
});

export const sendEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => EmailFnSchema.parse(d))
  .handler(async ({ data, context }) => {
    if (!(await isSuperAdmin(context.supabase, context.userId))) {
      return { error: "forbidden" } as const;
    }
    return sendEmail(data);
  });

const TemplateFnSchema = z.object({
  to: z.string().email(),
  template: z.enum([
    "welcome",
    "password-reset",
    "invite",
    "booking-confirmation",
    "billing-notice",
    "notification",
  ]),
  data: z.record(z.string(), z.string().optional()).optional(),
  replyTo: z.string().email().optional(),
});

export const sendTemplateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TemplateFnSchema.parse(d))
  .handler(async ({ data, context }) => {
    if (!ALLOWED_SELF_SERVE_TEMPLATES.includes(data.template)) {
      // Privileged templates (e.g. invite, billing-notice) require admin.
      if (!(await isSuperAdmin(context.supabase, context.userId))) {
        return { error: "forbidden_template" } as const;
      }
    } else {
      const ok = await recipientIsAuthorized(
        context.supabase,
        (context.claims.email as string | undefined) ?? null,
        data.to,
      );
      if (!ok) return { error: "forbidden_recipient" } as const;
    }
    const { subject, html } = renderTemplate(data.template, data.data as TemplateData);
    return sendEmail({ to: data.to, subject, html, replyTo: data.replyTo });
  });

const NotificationFnSchema = z.object({
  to: z.string().email(),
  message: z.string().min(1).max(2_000),
});

export const sendNotificationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => NotificationFnSchema.parse(d))
  .handler(async ({ data, context }) => {
    if (!(await isSuperAdmin(context.supabase, context.userId))) {
      return { error: "forbidden" } as const;
    }
    const { subject, html } = renderTemplate("notification", { message: data.message });
    return sendEmail({ to: data.to, subject, html });
  });
