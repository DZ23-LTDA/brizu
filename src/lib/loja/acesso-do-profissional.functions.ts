/**
 * Acesso do profissional ao painel: convidar, reenviar, revogar e ler o estado, tudo pelo servidor.
 *
 * Sem migração: reaproveita o convite de Acessos (GoTrue + shop_members) e grava `professionals.user_id`.
 * - Só dono e administrador (is_shop_owner) convidam, reenviam e revogam; o gerente só lê o estado.
 * - Ninguém liga a PRÓPRIA conta a um profissional por aqui, e uma conta já ligada a um profissional da loja
 *   não é ligada a outro. Que a conta seja membro da loja o gatilho do banco também exige.
 * - Convidar nunca troca o papel de quem já é membro da loja.
 * - A resposta é a mesma para e-mail que já tem conta e para e-mail novo (não revela quem tem conta no Brizu).
 * Limite aceito: dono/administrador ainda gravam `user_id` direto pela API (RLS "owner write"); eles já veem
 * todas as agendas, então não ganham nada que não tenham.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";
import {
  estadoDoAcesso,
  normalizarEmailDoConvite,
  revogarRemoveMembro,
  segundosParaReenviar,
  type EstadoDoAcesso,
} from "@/lib/loja/acesso-do-profissional";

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

async function acharContaPorEmail(email: string) {
  const db = await admin();
  for (let pagina = 1; pagina <= 20; pagina++) {
    const { data, error } = await db.auth.admin.listUsers({ page: pagina, perPage: 1000 });
    if (error) throw new Error("Não foi possível conferir a conta.");
    const achou = data.users.find((u) => (u.email ?? "").toLowerCase() === email);
    if (achou) return achou;
    if (data.users.length < 1000) return null;
  }
  return null;
}

const MSG_INCONSISTENTE =
  "Não foi possível concluir com segurança. Confira o acesso deste profissional e avise o suporte.";

/**
 * Desfaz uma ligação conta↔ficha (e o membro que a chamada criou, se mais ninguém da loja usa a conta). Falha
 * fechada: se o desfazer não puder ser provado, o erro é registrado e a pessoa é mandada conferir; nunca se
 * devolve só o erro original com a ligação possivelmente ainda de pé.
 */
async function desfazerLigacao(a: {
  shopId: string;
  professionalId: string;
  userId: string;
  removerMembro: boolean;
}) {
  const db = await admin();
  const { error } = await db
    .from("professionals")
    .update({ user_id: null })
    .eq("id", a.professionalId)
    .eq("shop_id", a.shopId)
    .eq("user_id", a.userId);
  if (error) {
    console.error(
      "[acesso-profissional] desfazer a ligação falhou",
      a.professionalId,
      error.message,
    );
    throw new Error(MSG_INCONSISTENTE);
  }
  if (!a.removerMembro) return;
  const { data: restantes, error: erroRestantes } = await db
    .from("professionals")
    .select("id")
    .eq("shop_id", a.shopId)
    .eq("user_id", a.userId);
  if (erroRestantes || (restantes ?? []).length > 0) return; // outra ficha usa a conta: o membro fica
  const { error: erroMembro } = await db
    .from("shop_members")
    .delete()
    .eq("shop_id", a.shopId)
    .eq("user_id", a.userId)
    .eq("role", "professional");
  if (erroMembro) {
    console.error(
      "[acesso-profissional] remover o membro falhou",
      a.professionalId,
      erroMembro.message,
    );
    throw new Error(MSG_INCONSISTENTE);
  }
}

/** Último envio por profissional (por instância do servidor: freio contra repetição, não garantia global). */
const ultimoEnvio = new Map<string, number>();

function registrarEnvio(professionalId: string) {
  const agora = Date.now();
  // poda o que já passou do limite (o mapa não cresce sem fim)
  for (const [id, quando] of ultimoEnvio) {
    if (segundosParaReenviar(quando, agora) === 0) ultimoEnvio.delete(id);
  }
  ultimoEnvio.set(professionalId, agora);
}

export type SituacaoDoAcesso = {
  estado: EstadoDoAcesso;
  /** e-mail da conta ligada; só quem pode agir o vê (o gerente vê o estado sem o endereço) */
  email: string | null;
  podeAgir: boolean;
};

async function situacao(
  shopId: string,
  professionalId: string,
  podeAgir: boolean,
): Promise<SituacaoDoAcesso> {
  const prof = await profissionalDaLoja(shopId, professionalId);
  if (!prof.user_id) return { estado: "sem-acesso", email: null, podeAgir };
  const db = await admin();
  const [{ data: membro, error: erroMembro }, { data: conta, error: erroConta }] =
    await Promise.all([
      db
        .from("shop_members")
        .select("created_at")
        .eq("shop_id", shopId)
        .eq("user_id", prof.user_id)
        .maybeSingle(),
      db.auth.admin.getUserById(prof.user_id),
    ]);
  // leitura que falha é erro, nunca "convite enviado" por engano
  if (erroMembro || erroConta) throw new Error("Não foi possível ler o acesso do profissional.");
  const estado = estadoDoAcesso({
    userId: prof.user_id,
    membroDesde: membro?.created_at ?? null,
    ultimoLoginEm: conta?.user?.last_sign_in_at ?? null,
  });
  return { estado, email: podeAgir ? (conta?.user?.email ?? null) : null, podeAgir };
}

export const situacaoDoAcessoDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    const nivel = await autorizar(context, data.shopId, "ver");
    return situacao(data.shopId, data.professionalId, nivel === "agir");
  });

const entradaConvite = entrada.extend({ email: z.string().max(254) });

export const convidarProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entradaConvite.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const email = normalizarEmailDoConvite(data.email);
    if (!email) throw new Error("Informe um e-mail válido.");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (!prof.active) throw new Error("Reative o profissional antes de convidar.");
    if (prof.user_id)
      throw new Error("Este profissional já tem um acesso. Revogue antes de trocar.");
    const db = await admin();

    let conta = await acharContaPorEmail(email);
    if (conta && conta.id === context.userId) {
      throw new Error("Não é possível ligar a sua própria conta a um profissional.");
    }
    let criouConta = false;
    if (!conta) {
      const { data: convite, error } = await db.auth.admin.inviteUserByEmail(email, {
        data: { full_name: prof.name },
      });
      if (error || !convite?.user) throw new Error("Não foi possível enviar o convite.");
      conta = convite.user;
      criouConta = true;
    }

    const { data: jaLigada } = await db
      .from("professionals")
      .select("id")
      .eq("shop_id", data.shopId)
      .eq("user_id", conta.id)
      .limit(1);
    if ((jaLigada ?? []).length > 0) {
      throw new Error("Esta conta já está ligada a outro profissional desta empresa.");
    }

    // membro da loja: se já é, o papel que tem fica como está (convidar nunca rebaixa nem troca papel)
    const { data: membro } = await db
      .from("shop_members")
      .select("id")
      .eq("shop_id", data.shopId)
      .eq("user_id", conta.id)
      .maybeSingle();
    let membroCriado = false;
    if (!membro) {
      const { error } = await db
        .from("shop_members")
        .insert({ shop_id: data.shopId, user_id: conta.id, role: "professional" });
      if (error) throw new Error("Não foi possível dar acesso à empresa.");
      membroCriado = true;
    }

    const { data: ligado, error: erroLigar } = await db
      .from("professionals")
      .update({ user_id: conta.id })
      .eq("id", prof.id)
      .eq("shop_id", data.shopId)
      .is("user_id", null)
      .select("id");
    if (erroLigar || (ligado ?? []).length === 0) {
      // desfaz só o que ESTE convite criou
      if (membroCriado) {
        const { error: erroMembro } = await db
          .from("shop_members")
          .delete()
          .eq("shop_id", data.shopId)
          .eq("user_id", conta.id)
          .eq("role", "professional");
        if (erroMembro) throw new Error(MSG_INCONSISTENTE);
      }
      if (criouConta) console.error("[acesso-profissional] convite criado sem vínculo", prof.id);
      throw new Error("Não foi possível ligar a conta ao profissional.");
    }
    // Sem restrição única no banco, duas chamadas simultâneas poderiam ligar a MESMA conta a duas fichas: depois
    // de gravar, confere de novo e, se houver mais de uma, desfaz a própria ligação (falha fechada).
    const { data: ligadas, error: erroLigadas } = await db
      .from("professionals")
      .select("id")
      .eq("shop_id", data.shopId)
      .eq("user_id", conta.id);
    // não conseguir conferir também é falha: sem a prova de unicidade a ligação não fica
    if (erroLigadas || (ligadas ?? []).length > 1) {
      await desfazerLigacao({
        shopId: data.shopId,
        professionalId: prof.id,
        userId: conta.id,
        removerMembro: membroCriado,
      });
      throw new Error(
        erroLigadas
          ? "Não foi possível ligar a conta ao profissional."
          : "Esta conta já está ligada a outro profissional desta empresa.",
      );
    }
    registrarEnvio(prof.id);
    // mesma resposta para e-mail novo e para e-mail que já tinha conta
    return { ok: true as const, estado: "convite-enviado" as const };
  });

export const reenviarConviteDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (!prof.user_id) throw new Error("Este profissional não tem convite para reenviar.");
    const espera = segundosParaReenviar(ultimoEnvio.get(prof.id), Date.now());
    if (espera > 0) throw new Error(`rate_limited:${espera}`);
    const atual = await situacao(data.shopId, data.professionalId, true);
    if (atual.estado !== "convite-enviado" || !atual.email) {
      throw new Error("Este convite já foi aceito.");
    }
    const db = await admin();
    // conta que já existia não recebe outro e-mail do convite: o erro é ignorado de propósito e a resposta é igual
    const { error: erroEnvio } = await db.auth.admin.inviteUserByEmail(atual.email, {
      data: { full_name: prof.name },
    });
    // a resposta é a mesma; mas um envio que o provedor recusou não gasta o limite de reenvio
    if (!erroEnvio) registrarEnvio(prof.id);
    return { ok: true as const };
  });

export const revogarAcessoDoProfissional = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }) => {
    await autorizar(context, data.shopId, "agir");
    const prof = await profissionalDaLoja(data.shopId, data.professionalId);
    if (!prof.user_id) return { ok: true as const, removeuDaEmpresa: false };
    const db = await admin();
    // lê ANTES de gravar: se qualquer leitura falhar nada foi solto nem removido
    const [{ data: membro, error: erroMembroLido }, { data: outros, error: erroOutros }] =
      await Promise.all([
        db
          .from("shop_members")
          .select("id, role")
          .eq("shop_id", data.shopId)
          .eq("user_id", prof.user_id)
          .maybeSingle(),
        db
          .from("professionals")
          .select("id")
          .eq("shop_id", data.shopId)
          .eq("user_id", prof.user_id)
          .neq("id", prof.id),
      ]);
    if (erroMembroLido || erroOutros) throw new Error("Não foi possível revogar o acesso.");
    const { data: soltou, error } = await db
      .from("professionals")
      .update({ user_id: null })
      .eq("id", prof.id)
      .eq("shop_id", data.shopId)
      .eq("user_id", prof.user_id)
      .select("id");
    if (error || (soltou ?? []).length === 0) throw new Error("Não foi possível revogar o acesso.");
    let removeuDaEmpresa = false;
    if (
      membro &&
      revogarRemoveMembro({ papel: membro.role, outrosProfissionaisDaConta: (outros ?? []).length })
    ) {
      const { error: erroMembro } = await db.from("shop_members").delete().eq("id", membro.id);
      if (erroMembro) {
        // não deixa a ficha solta com o membro ainda na empresa (a repetição acharia "nada a revogar")
        const { error: erroRestaurar } = await db
          .from("professionals")
          .update({ user_id: prof.user_id })
          .eq("id", prof.id)
          .eq("shop_id", data.shopId)
          .is("user_id", null);
        if (erroRestaurar) {
          console.error("[acesso-profissional] restaurar após revogar falhou", prof.id);
          throw new Error(MSG_INCONSISTENTE);
        }
        throw new Error("Não foi possível revogar o acesso.");
      }
      removeuDaEmpresa = true;
    }
    ultimoEnvio.delete(prof.id);
    return { ok: true as const, removeuDaEmpresa };
  });
