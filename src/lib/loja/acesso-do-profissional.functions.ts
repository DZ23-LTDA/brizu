/**
 * Acesso do profissional ao painel: convidar, reenviar, revogar e ler o estado, tudo pelo servidor.
 *
 * - Só dono e administrador (is_shop_owner) convidam, reenviam e revogam; o gerente só lê o estado.
 * - Convidar manda um convite (convite-de-equipe.server.ts): a conta só é ligada à ficha quando a pessoa aceita.
 * - Ninguém liga a PRÓPRIA conta a um profissional por aqui, e uma conta já ligada a um profissional da loja
 *   não é ligada a outro. Aceitar nunca troca o papel de quem já é membro da loja.
 * - A resposta é a mesma para e-mail que já tem conta e para e-mail novo (não revela quem tem conta no Brizu).
 * Pela API, o cliente não liga nem solta `user_id`: o gatilho da migração 20261124003145 recusa (exceção: o dono
 * primário criando ficha ligada à própria conta, o "eu atendo" do onboarding). Só este servidor, pelas funções.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireConfirmacao } from "@/lib/conta/confirmacao";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";
import {
  AVISO_CONVITE_ANTERIOR_VALE,
  estadoDoAcesso,
  normalizarEmailDoConvite,
  segundosParaReenviar,
  type EstadoDoAcesso,
} from "@/lib/loja/acesso-do-profissional";
import { AVISO_ESTABELECIMENTO_SUSPENSO } from "@/lib/loja/loja-somente-leitura";
import { limparTexto } from "@/lib/infra/limpar-dado-pessoal";

const entrada = z.object({ shopId: z.string().uuid(), professionalId: z.string().uuid() });

type Contexto = { supabase: TypedSupabase; userId: string };

/** "agir": dono ou administrador. "ver": também o gerente. Quem não é nenhum recebe recusa. */
async function autorizar(contexto: Contexto, shopId: string, nivel: "agir" | "ver") {
  const { data: dono, error } = await contexto.supabase.rpc("is_shop_owner", {
    _shop_id: shopId,
    _user_id: contexto.userId,
  });
  if (error) throw new Error("Não foi possível conferir a permissão.");
  if (dono === true) return "agir" as const;
  if (nivel === "agir") throw new Error("forbidden: apenas dono ou administrador");
  const { data: gere, error: erroGere } = await contexto.supabase.rpc("can_manage_inventory", {
    _shop_id: shopId,
  });
  if (erroGere) throw new Error("Não foi possível conferir a permissão.");
  if (gere !== true) throw new Error("forbidden: sem acesso à equipe");
  return "ver" as const;
}

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function profissionalDaLoja(shopId: string, professionalId: string) {
  const db = await admin();
  const { data, error } = await db
    .from("professionals")
    .select("id, name, active, user_id")
    .eq("id", professionalId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível ler o profissional.");
  if (!data) throw new Error("Profissional não encontrado nesta empresa.");
  return data;
}

async function conviteDaFicha(shopId: string, professionalId: string) {
  const db = await admin();
  const { data, error } = await db
    .from("convites_de_equipe")
    .select("id, email, criado_em, expira_em")
    .eq("shop_id", shopId)
    .eq("professional_id", professionalId)
    // o que já foi enviado antes de um envio em curso
    .order("enviado_em", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("Não foi possível ler o acesso do profissional.");
  return data;
}

type SituacaoDoAcesso = {
  estado: EstadoDoAcesso;
  /** e-mail da conta ligada ou o digitado no convite; só quem pode agir o vê (o gerente vê o estado sem o endereço) */
  email: string | null;
  podeAgir: boolean;
};

async function situacao(
  shopId: string,
  professionalId: string,
  podeAgir: boolean,
): Promise<SituacaoDoAcesso> {
  const prof = await profissionalDaLoja(shopId, professionalId);
  const convite = prof.user_id ? null : await conviteDaFicha(shopId, professionalId);
  const estado = estadoDoAcesso(
    { userId: prof.user_id, conviteExpiraEm: convite?.expira_em ?? null },
    Date.now(),
  );
  let email = convite?.email ?? null;
  if (prof.user_id && podeAgir) {
    const db = await admin();
    const { data: conta, error } = await db.auth.admin.getUserById(prof.user_id);
    if (error) throw new Error("Não foi possível ler o acesso do profissional.");
    email = conta?.user?.email ?? null;
  }
  return { estado, email: podeAgir ? email : null, podeAgir };
}

export const situacaoDoAcessoDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    const nivel = await autorizar(context, data.shopId, "ver");
    return situacao(data.shopId, data.professionalId, nivel === "agir");
  });

async function convidar(shopId: string, professionalId: string, email: string, ator: string) {
  const { emitirConviteDeEquipe } = await import("@/lib/loja/convite-de-equipe.server");
  const r = await emitirConviteDeEquipe({
    shopId,
    email,
    papel: "professional",
    professionalId,
    ator,
  });
  if (r.situacao === "propria_conta")
    throw new Error("Não é possível ligar a sua própria conta a um profissional.");
  if (r.situacao === "conta_em_outra_ficha")
    throw new Error("Esta conta já está ligada a outro profissional desta empresa.");
  if (r.situacao === "estabelecimento_suspenso") throw new Error(AVISO_ESTABELECIMENTO_SUSPENSO);
  if (r.situacao === "email_nao_saiu") throw new Error(AVISO_CONVITE_ANTERIOR_VALE);
  // a ficha ganhou conta ou foi desativada entre a leitura e aqui
  if (r.situacao !== "emitido")
    throw new Error("Este profissional já tem um acesso. Revogue antes de trocar.");
}

const entradaConvite = entrada.extend({ email: z.string().max(254) });

export const convidarProfissional = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
  .validator((d: unknown) => entradaConvite.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const email = normalizarEmailDoConvite(data.email);
    if (!email) throw new Error("Informe um e-mail válido.");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (!prof.active) throw new Error("Reative o profissional antes de convidar.");
    if (prof.user_id)
      throw new Error("Este profissional já tem um acesso. Revogue antes de trocar.");
    await convidar(data.shopId, prof.id, email, context.userId);
    return { ok: true as const, estado: "convite-enviado" as const };
  });

/** Reenviar troca o convite por outro, com link e prazo novos: o antigo deixa de valer quando o e-mail novo sai. */
export const reenviarConviteDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (prof.user_id) throw new Error("Este convite já foi aceito.");
    if (!prof.active) throw new Error("Reative o profissional antes de convidar.");
    const convite = await conviteDaFicha(data.shopId, data.professionalId);
    if (!convite) throw new Error("Este profissional não tem convite para reenviar.");
    const espera = segundosParaReenviar(Date.parse(convite.criado_em), Date.now());
    if (espera > 0) throw new Error(`rate_limited:${espera}`);
    await convidar(data.shopId, prof.id, convite.email, context.userId);
    return { ok: true as const };
  });

export const revogarAcessoDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (!prof.user_id) {
      const convite = await conviteDaFicha(data.shopId, data.professionalId);
      if (!convite) return { ok: true as const, removeuDaEmpresa: false, eraConvite: false };
      const { cancelarConviteDeEquipe } = await import("@/lib/loja/convite-de-equipe.server");
      // a pessoa aceitou enquanto a dona cancelava: há acesso a revogar, e a tela tem de mostrar
      if (!(await cancelarConviteDeEquipe(data.shopId, convite.id, context.userId)))
        throw new Error("O acesso desta ficha mudou enquanto você revogava. Atualize e confira.");
      return { ok: true as const, removeuDaEmpresa: false, eraConvite: true };
    }
    const db = await admin();
    // numa transação só no banco (travas nas linhas): solta a conta e remove o membro apenas-professional
    const { data: resultado, error } = await db.rpc("revogar_acesso_do_profissional", {
      _shop_id: data.shopId,
      _professional_id: prof.id,
      _conta_esperada: prof.user_id,
      _ator: context.userId,
    });
    if (error) {
      console.error(
        "[acesso-profissional] revogar falhou",
        prof.id,
        error.code,
        limparTexto(error.message),
      );
      // 40001: a ficha trocou de conta depois da leitura (a função desfez tudo)
      throw new Error(
        error.code === "40001"
          ? "O acesso desta ficha mudou enquanto você revogava. Atualize e confira."
          : error.code
            ? "Não foi possível revogar o acesso. Nada mudou. Tente de novo."
            : "Não foi possível revogar o acesso.",
      );
    }
    const removeuDaEmpresa =
      (resultado as { removeu_membro?: boolean } | null)?.removeu_membro === true;
    return { ok: true as const, removeuDaEmpresa, eraConvite: false };
  });
