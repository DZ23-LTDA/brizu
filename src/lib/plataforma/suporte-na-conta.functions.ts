/**
 * Suporte dentro da conta de outra pessoa: quem é da plataforma entra; a pessoa, ou a dona do estabelecimento,
 * vê e encerra.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireSupabaseAuth,
  requireSupabaseAuthOuSuporte,
} from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

const NAO_LEU = "Não foi possível ver os acessos do suporte agora. Tente de novo.";
const NAO_ENCERROU =
  "Não foi possível encerrar o acesso agora. Tente de novo. Ele termina sozinho em até 30 minutos.";

const alvo = z.object({
  usuario: z.string().uuid().optional(),
  loja: z.string().uuid().optional(),
});

/** De quem é a conta, e em quais estabelecimentos dá para entrar. */
export const opcoesDoSuporte = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => alvo.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let usuario = data.usuario;
    if (!usuario && data.loja) {
      const { data: loja, error } = await supabaseAdmin
        .from("shops")
        .select("owner_id")
        .eq("id", data.loja)
        .maybeSingle();
      if (error) throw new Error("Não foi possível ler o estabelecimento. Tente de novo.");
      usuario = loja?.owner_id ?? undefined;
    }
    if (!usuario) throw new Error("Este estabelecimento ainda não tem uma conta responsável.");
    const [conta, donas, membros, profissionais] = await Promise.all([
      supabaseAdmin.auth.admin.getUserById(usuario),
      supabaseAdmin.from("shops").select("id, name").eq("owner_id", usuario),
      supabaseAdmin.from("shop_members").select("shop:shops(id, name)").eq("user_id", usuario),
      supabaseAdmin.from("professionals").select("shop:shops(id, name)").eq("user_id", usuario),
    ]);
    if (conta.error || donas.error || membros.error || profissionais.error) {
      throw new Error("Não foi possível ler a conta. Tente de novo.");
    }
    const lojas = new Map<string, string>();
    for (const l of [
      ...donas.data,
      ...membros.data.map((m) => m.shop),
      ...profissionais.data.map((p) => p.shop),
    ]) {
      if (l) lojas.set(l.id, l.name);
    }
    return {
      usuario,
      email: conta.data.user?.email ?? null,
      lojas: [...lojas].map(([id, nome]) => ({ id, nome })),
    };
  });

export const entrarNaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        usuario: z.string().uuid(),
        loja: z.string().uuid().nullable(),
        motivo: z.string().trim().min(3).max(500),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { abrirSuporte } = await import("./suporte-na-conta.server");
    return abrirSuporte(supabaseAdmin, {
      ator: context.userId,
      atorSessao: String(context.claims.session_id),
      ...data,
    });
  });

/** O que a pessoa vê: quando a equipe do Brizu entrou, por quê, e se ainda está aberto. */
export const suportesDaMinhaConta = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_suporte_da_conta", {
      _quem: context.userId,
    });
    if (error || !data) {
      logger.error("[suporte] acessos não lidos", {
        causa: error ? resumoDoErro(error) : "sem resposta",
      });
      throw new Error(NAO_LEU);
    }
    return data;
  });

export const encerrarSuporteDaMinhaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: encerrou, error } = await supabaseAdmin.rpc("brizu_suporte_encerrar", {
      _id: data.id,
      _quem: context.userId,
    });
    if (error || encerrou === null) {
      logger.error("[suporte] acesso não encerrado", {
        causa: error ? resumoDoErro(error) : "sem resposta",
      });
      throw new Error(NAO_ENCERROU);
    }
    // já tinha terminado: o que a pessoa queria está feito
    return { ok: true as const };
  });

/** O botão de sair da aba do suporte: encerra a sessão desta aba, e só ela. */
export const sairDoSuporte = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("brizu_suporte_situacao").maybeSingle();
    if (error) throw new Error(NAO_ENCERROU);
    if (!data) return { ok: true as const };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const encerrado = await supabaseAdmin.rpc("brizu_suporte_encerrar", {
      _id: data.id,
      _quem: context.userId,
      _pelo_suporte: true,
    });
    if (encerrado.error || encerrado.data === null) throw new Error(NAO_ENCERROU);
    return { ok: true as const };
  });
