/**
 * Nome e contato de quem tem acesso à empresa (tela de Acessos).
 *
 * `profiles` só é legível pela própria pessoa (RLS "self read"), então o navegador da dona nunca via o nome
 * dos outros membros. Aqui o servidor confere que quem pede é dono ou administrador da loja e só então lê o
 * nome (perfil ou cadastro da conta) e o contato de QUEM É MEMBRO DESTA LOJA, nunca de outra pessoa.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { PessoaDoAcesso } from "@/lib/loja/membros-de-acesso";
import { limparTexto } from "@/lib/infra/limpar-dado-pessoal";

export const contatosDosMembros = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: autorizado, error } = await context.supabase.rpc("is_shop_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (error) throw new Error("Não foi possível conferir a permissão.");
    // sem permissão não é falha: a tela diz "só quem administra vê", sem tratar como erro de rede
    if (autorizado !== true)
      return { permitido: false as const, pessoas: {} as Record<string, PessoaDoAcesso> };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: membros, error: erroMembros } = await supabaseAdmin
      .from("shop_members")
      .select("user_id")
      .eq("shop_id", data.shopId);
    if (erroMembros) {
      console.error("[acessos] leitura dos membros falhou", limparTexto(erroMembros.message));
      throw new Error("Não foi possível ler a equipe.");
    }
    const ids = [...new Set((membros ?? []).map((m) => m.user_id).filter(Boolean))];
    const pessoas: Record<string, PessoaDoAcesso> = {};
    if (ids.length === 0) return { permitido: true as const, pessoas };
    const { data: perfis, error: erroPerfis } = await supabaseAdmin
      .from("profiles")
      .select("id, full_name")
      .in("id", ids);
    if (erroPerfis)
      console.error("[acessos] leitura dos perfis falhou", limparTexto(erroPerfis.message));
    const nomeDoPerfil = new Map((perfis ?? []).map((p) => [p.id, p.full_name] as const));
    await Promise.all(
      ids.map(async (id) => {
        const { data: conta, error: erroConta } = await supabaseAdmin.auth.admin.getUserById(id);
        // sem a conta não há nome nem contato: a pessoa fica de fora (a tela diz que não leu), nunca vazia
        if (erroConta || !conta?.user) return;
        const u = conta.user;
        const meta = (u?.user_metadata ?? {}) as { full_name?: unknown };
        pessoas[id] = {
          nome:
            nomeDoPerfil.get(id)?.trim() ||
            (typeof meta.full_name === "string" ? meta.full_name.trim() : "") ||
            null,
          email: u?.email ?? null,
          telefone: u?.phone || null,
        };
      }),
    );
    return { permitido: true as const, pessoas };
  });
