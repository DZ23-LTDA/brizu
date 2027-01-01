/** O lado de quem recebe o convite de equipe: abrir o link (sem sessão) e aceitar (com a própria sessão). */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { mascararEmail } from "@/lib/loja/membros-de-acesso";
import { sha256Hex } from "@/lib/seguranca/hash-de-token";

const comToken = z.object({ token: z.string().min(10).max(200) });

/** Público: quem tem o link vê a empresa, a função e o e-mail convidado, este mascarado. */
export const abrirConviteDeEquipe = createServerFn({ method: "POST" })
  .validator((d: unknown) => comToken.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: convite, error } = await supabaseAdmin
      .from("convites_de_equipe")
      .select("shop_id, papel, email, expira_em")
      .eq("token_hash", await sha256Hex(data.token))
      .maybeSingle();
    if (error) throw new Error("Não foi possível abrir o convite.");
    if (!convite) return { ok: false as const, erro: "convite_invalido" };
    if (new Date(convite.expira_em) <= new Date())
      return { ok: false as const, erro: "convite_vencido" };
    const { data: loja } = await supabaseAdmin
      .from("shops")
      .select("name")
      .eq("id", convite.shop_id)
      .maybeSingle();
    return {
      ok: true as const,
      empresa: loja?.name ?? "Empresa",
      papel: convite.papel,
      emailMascarado: mascararEmail(convite.email),
    };
  });

export const aceitarConviteDeEquipe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => comToken.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: resposta, error } = await supabaseAdmin.rpc("brizu_aceitar_convite_de_equipe", {
      _token_hash: await sha256Hex(data.token),
      _user_id: context.userId,
    });
    if (error)
      throw new Error(
        // sem código, a resposta não chegou, e a pessoa pode já ter entrado
        error.code
          ? "Não foi possível aceitar o convite. Nada mudou. Tente de novo."
          : "Não foi possível aceitar o convite.",
      );
    const r = resposta as { ok: boolean; erro?: string };
    return r.ok ? { ok: true as const } : { ok: false as const, erro: r.erro ?? "" };
  });
