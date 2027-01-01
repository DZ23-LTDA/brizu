/**
 * Acesso de equipe (tela Acessos): convidar por e-mail, ver os convites ainda não aceitos e cancelar.
 *
 * Só a dona principal convida (is_shop_primary_owner), e o papel de owner nunca é concedido por aqui. A pessoa entra
 * na equipe quando aceita o convite, com a conta dela; até lá a dona vê só o e-mail que digitou. A resposta é a mesma
 * para e-mail com e sem conta. Convidar nunca troca o papel de quem já é da equipe.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireConfirmacao } from "@/lib/conta/confirmacao";
import { umConvitePorPessoa } from "@/lib/loja/membros-de-acesso";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

const INVITABLE_ROLES = ["admin", "manager", "reception", "professional"] as const;

async function ehDonaPrincipal(
  contexto: { supabase: TypedSupabase; userId: string },
  shopId: string,
) {
  const { data, error } = await contexto.supabase.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: contexto.userId,
  });
  if (error) throw new Error("Não foi possível conferir a permissão.");
  return data === true;
}

export const inviteShopMember = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
  .validator((d: unknown) =>
    z
      .object({
        shopId: z.string().uuid(),
        email: z.string().trim().toLowerCase().email().max(254),
        role: z.enum(INVITABLE_ROLES),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await ehDonaPrincipal(context, data.shopId))) {
      throw new Error("forbidden: apenas o dono do estabelecimento pode conceder acesso");
    }
    const { emitirConviteDeEquipe } = await import("@/lib/loja/convite-de-equipe.server");
    const r = await emitirConviteDeEquipe({
      shopId: data.shopId,
      email: data.email,
      papel: data.role,
      ator: context.userId,
    });
    if (r.situacao === "estabelecimento_suspenso") return { status: "suspended" as const };
    if (r.situacao === "email_nao_saiu") return { status: "previous_kept" as const };
    return {
      status: r.situacao === "emitido" ? ("invited" as const) : ("already_member" as const),
    };
  });

/** Os convites da tela Acessos ainda não aceitos. Quem não é a dona principal recebe a lista vazia. */
export const convitesDaEquipe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await ehDonaPrincipal(context, data.shopId))) return [];
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: convites, error } = await supabaseAdmin
      .from("convites_de_equipe")
      .select("id, email, papel, expira_em, enviado_em")
      .eq("shop_id", data.shopId)
      .is("professional_id", null)
      .order("criado_em", { ascending: true });
    if (error) throw new Error("Não foi possível ler os convites.");
    return umConvitePorPessoa(convites);
  });

export const cancelarConvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shopId: z.string().uuid(), conviteId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await ehDonaPrincipal(context, data.shopId))) {
      throw new Error("forbidden: apenas o dono do estabelecimento cancela convites");
    }
    const { cancelarConviteDeEquipe } = await import("@/lib/loja/convite-de-equipe.server");
    return {
      cancelado: await cancelarConviteDeEquipe(data.shopId, data.conviteId, context.userId),
    };
  });
