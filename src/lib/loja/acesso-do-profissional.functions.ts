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

    // convite numa transação só no banco: membro (sem trocar o papel de quem já é) + ligação, ou nada.
    // a função recusa a conta que outra ficha da loja já tem (23505) e a transação toda volta.
    const { error: erroLigar } = await db.rpc("ligar_conta_ao_profissional", {
      _shop_id: data.shopId,
      _professional_id: prof.id,
      _user_id: conta.id,
      _ator: context.userId,
    });
    if (erroLigar) {
      // A conta nova (se esta chamada a criou) FICA: sem membro e sem ficha ela não dá acesso a nada, e apagá-la
      // poderia derrubar a conta que um convite simultâneo de outra loja acabou de usar (a conta é global).
      if (criouConta) console.error("[acesso-profissional] conta nova sem vínculo", prof.id);
      console.error(
        "[acesso-profissional] ligar falhou",
        prof.id,
        erroLigar.code,
        erroLigar.message,
      );
      if (erroLigar.code === "23505") {
        throw new Error("Esta conta já está ligada a outro profissional desta empresa.");
      }
      if (erroLigar.code === "55000") {
        throw new Error("Este profissional já tem um acesso. Revogue antes de trocar.");
      }
      throw new Error("Não foi possível ligar a conta ao profissional.");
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
    // numa transação só no banco (travas nas linhas): solta a conta e remove o membro apenas-professional
    const { data: resultado, error } = await db.rpc("revogar_acesso_do_profissional", {
      _shop_id: data.shopId,
      _professional_id: prof.id,
      _conta_esperada: prof.user_id,
      _ator: context.userId,
    });
    if (error) {
      console.error("[acesso-profissional] revogar falhou", prof.id, error.code, error.message);
      // 40001: a ficha trocou de conta depois da leitura (a função desfez tudo)
      throw new Error(
        error.code === "40001"
          ? "O acesso desta ficha mudou enquanto você revogava. Atualize e confira."
          : "Não foi possível revogar o acesso.",
      );
    }
    const removeuDaEmpresa =
      (resultado as { removeu_membro?: boolean } | null)?.removeu_membro === true;
    ultimoEnvio.delete(prof.id);
    return { ok: true as const, removeuDaEmpresa };
  });
