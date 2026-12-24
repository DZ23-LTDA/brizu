/**
 * Acesso de equipe (subcontas do dono).
 *
 * O caminho antigo (acessos.tsx) buscava a pessoa em `profiles` por
 * `ilike(full_name)` e inseria em `shop_members`. Nao funcionava: a RLS de
 * `profiles` e self-read, entao a busca sempre voltava vazia para qualquer um
 * que nao fosse o proprio dono, e nunca criava login nem enviava convite.
 *
 * Aqui o dono informa o E-MAIL. No servidor (service_role), garantimos a conta
 * (convite por e-mail se nova; reaproveita se ja existe) e criamos a membership.
 * Autorizacao: apenas o DONO da loja (is_shop_owner). O papel de `owner` nunca
 * pode ser concedido por aqui (evita escalonamento).
 *
 * Convidar NUNCA troca o papel de quem já é membro da loja: a função diz que a pessoa já tem acesso (e com que
 * papel) e não mexe em nada (antes, convidar de novo um administrador como "profissional" o rebaixava).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const INVITABLE_ROLES = ["admin", "manager", "reception", "professional"] as const;

export const inviteShopMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shopId: z.string().uuid(),
        email: z.string().email().max(254),
        role: z.enum(INVITABLE_ROLES),
        fullName: z.string().max(120).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Autorizacao: so o dono da loja concede acesso. Vem antes de qualquer
    // operacao com service_role.
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (ownerErr || isOwner !== true) {
      throw new Error("forbidden: apenas o dono da loja pode conceder acesso");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const email = data.email.trim().toLowerCase();

    // Reaproveita conta existente; senao, convida por e-mail (SMTP do GoTrue).
    let userId: string | null = null;
    let invited = false;
    const { data: list } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const found = list?.users?.find((u) => (u.email ?? "").toLowerCase() === email);
    if (found) {
      userId = found.id;
    } else {
      const { data: inv, error: invErr } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        data: data.fullName ? { full_name: data.fullName } : {},
      });
      if (invErr || !inv?.user) {
        throw new Error(`Falha ao enviar convite: ${invErr?.message ?? "desconhecido"}`);
      }
      userId = inv.user.id;
      invited = true;
    }

    if (!userId) throw new Error("Falha ao resolver a conta do convidado.");

    const { data: existente, error: erroExistente } = await supabaseAdmin
      .from("shop_members")
      .select("role")
      .eq("shop_id", data.shopId)
      .eq("user_id", userId)
      .maybeSingle();
    if (erroExistente) throw new Error("Não foi possível conferir o acesso atual.");
    if (existente) {
      return { status: "already_member" as const, role: existente.role };
    }

    if (data.fullName) {
      await supabaseAdmin
        .from("profiles")
        .upsert({ id: userId, full_name: data.fullName }, { onConflict: "id" });
    }

    // só INSERE: se alguém entrou entre a conferência e aqui, o insert falha em vez de trocar o papel dela
    const { error: memErr } = await supabaseAdmin
      .from("shop_members")
      .insert({ shop_id: data.shopId, user_id: userId, role: data.role });
    if (memErr) {
      // entrou entre a conferência e o insert (convite duplo): vale o que já estava, nada é trocado
      if ((memErr as { code?: string }).code === "23505") {
        return { status: "already_member" as const, role: null as string | null };
      }
      throw new Error("Não foi possível dar acesso à empresa.");
    }

    return { status: invited ? ("invited" as const) : ("added" as const) };
  });
