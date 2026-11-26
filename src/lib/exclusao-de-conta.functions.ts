/**
 * Exclusão da própria conta, iniciada dentro do app (Apple 5.1.1(v), Google
 * Play "Account deletion", LGPD art. 18 VI). Regras e tabela em
 * supabase/migrations/20261124001460_brizu_exclusao_de_conta.sql.
 *
 *  - Exige login recente (até 15 min): é uma ação irreversível.
 *  - Cliente sem nenhum outro vínculo: apagada na hora, numa transação que
 *    confere os vínculos e apaga (excluir_conta_de_cliente). O pedido é
 *    registrado ANTES; se a exclusão não acontecer, ele continua aberto.
 *  - Dona de loja, equipe, profissional, assinatura própria ou qualquer papel
 *    que não seja de cliente: pedido PENDENTE, concluído pela equipe em até 15
 *    dias (docs/lojas/exclusao-de-conta-runbook.md, tela /platform/exclusoes).
 *    A conta segue ativa no prazo (carência; decisão em exclusao-de-conta.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/logger";
import { pedidosDeExclusao, tabela } from "@/lib/exclusao-de-conta.server";

/** Prazo informado para pedidos que não são atendidos na hora (LGPD). */
export const PRAZO_EXCLUSAO_DIAS = 15;

/** Ação irreversível: só com login feito há no máximo este tempo (segundos). */
export const LOGIN_RECENTE_SEGUNDOS = 15 * 60;

export type ResultadoExclusao =
  | { resultado: "excluida" }
  | { resultado: "reautenticar" }
  | {
      resultado: "pendente";
      prazoDias: number;
      /** vinculo: conta ligada a loja/equipe/assinatura; falha: erro técnico */
      porque: "vinculo" | "falha";
    };

const entrada = z.object({
  // a pessoa digita a palavra: confirmação explícita, não um clique solto
  confirmacao: z.literal("EXCLUIR"),
  motivo: z.string().trim().max(500).optional(),
});

/**
 * Vínculos que tiram a conta do caminho imediato. Apagar na hora deixaria loja
 * sem dona, assinatura cobrando ou registros da equipe órfãos.
 */
export const VINCULOS_QUE_ADIAM: ReadonlyArray<readonly [tabela: string, coluna: string]> = [
  ["shops", "owner_id"],
  ["shop_members", "user_id"],
  ["professionals", "user_id"],
  ["stripe_subscriptions", "user_id"],
  // concessão de assinatura feita por admin da plataforma (coluna obrigatória)
  ["subscription_overrides", "granted_by"],
];

/**
 * Únicos papéis de cliente comum. QUALQUER outro papel (equipe, plataforma ou
 * um papel novo que ainda não esteja aqui) adia a exclusão: na dúvida, não
 * apaga na hora.
 */
export const PAPEIS_DE_CLIENTE: ReadonlyArray<string> = ["customer", "user"];

/** Momento do último login (campo amr do token, em segundos) ou null. */
export function ultimoLogin(claims: Record<string, unknown>): number | null {
  const amr = Array.isArray(claims.amr) ? (claims.amr as Array<{ timestamp?: unknown }>) : [];
  const tempos = amr
    .map((a) => a?.timestamp)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return tempos.length ? Math.max(...tempos) : null;
}

const TENTE_DE_NOVO = "Não conseguimos conferir sua conta agora. Tente de novo em instantes.";

/** Algum vínculo impede a exclusão imediata? Erro de leitura lança (nada é apagado). */
async function temVinculo(userId: string): Promise<boolean> {
  const achados = await Promise.all(
    VINCULOS_QUE_ADIAM.map(async ([nome, coluna]) => {
      const { data, error } = await tabela(nome)
        .select(coluna)
        .eq(coluna, userId)
        .limit(1)
        .maybeSingle();
      if (error) {
        logger.error("[exclusao-de-conta] não conferiu vínculo", {
          tabela: nome,
          erro: error.message,
        });
        throw new Error(TENTE_DE_NOVO);
      }
      return data !== null;
    }),
  );
  if (achados.some(Boolean)) return true;

  const { data: papeis, error: erroPapeis } = (await tabela("user_roles")
    .select("role")
    .eq("user_id", userId)) as {
    data: Array<{ role?: unknown }> | null;
    error: { message: string } | null;
  };
  if (erroPapeis) {
    logger.error("[exclusao-de-conta] não conferiu os papéis", { erro: erroPapeis.message });
    throw new Error(TENTE_DE_NOVO);
  }
  return (papeis ?? []).some((p) => !PAPEIS_DE_CLIENTE.includes(String(p.role)));
}

/** Abre (ou reaproveita) o pedido pendente da conta. Devolve o id. */
async function abrirPedido(
  userId: string,
  email: string | null,
  tipo: "imediata" | "pendente",
  motivo: string | undefined,
): Promise<string> {
  const { data: novo, error } = await pedidosDeExclusao()
    .insert({ user_id: userId, email, tipo, motivo: motivo || null })
    .select("id")
    .maybeSingle();
  if (!error && novo?.id) return String(novo.id);
  // 23505: já existe um pedido aberto desta conta — reaproveita
  if (error?.code === "23505") {
    const { data: aberto, error: erroLeitura } = await pedidosDeExclusao()
      .select("id")
      .eq("user_id", userId)
      .eq("status", "pendente")
      .limit(1)
      .maybeSingle();
    if (!erroLeitura && aberto?.id) return String(aberto.id);
  }
  throw new Error("Não conseguimos registrar o pedido agora. Tente de novo em instantes.");
}

export const excluirMinhaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => entrada.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoExclusao> => {
    const userId = context.userId;
    const claims = context.claims as Record<string, unknown>;
    const email = typeof claims.email === "string" ? claims.email : null;

    // ação irreversível: token antigo ou roubado não basta — pede login recente
    const login = ultimoLogin(claims);
    if (login === null || Date.now() / 1000 - login > LOGIN_RECENTE_SEGUNDOS) {
      return { resultado: "reautenticar" };
    }

    // vínculo (loja, equipe, profissional, assinatura, papel): pedido pendente
    if (await temVinculo(userId)) {
      await abrirPedido(userId, email, "pendente", data.motivo);
      return { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "vinculo" };
    }

    // cliente: registra o pedido e apaga NA MESMA TRANSAÇÃO em que confere os
    // vínculos (excluir_conta_de_cliente trava a linha do usuário: um vínculo
    // criado no meio ou é visto, ou falha depois). Apagar a conta leva junto as
    // sessões e os tokens de renovação; tokens de acesso já emitidos expiram
    // sozinhos (até 1 h).
    const pedidoId = await abrirPedido(userId, email, "imediata", data.motivo);
    const { data: resultado, error: erroExclusao } = await (
      supabaseAdmin.rpc as unknown as (
        nome: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>
    )("excluir_conta_de_cliente", { _user_id: userId, _pedido_id: pedidoId });
    if (erroExclusao || resultado !== "excluida") {
      // vínculo criado no meio, ou falha: o pedido segue aberto para a equipe
      logger.error("[exclusao-de-conta] exclusão imediata não concluída; pedido segue aberto", {
        pedidoId,
        resultado: typeof resultado === "string" ? resultado : null,
        erro: erroExclusao?.message ?? null,
      });
      return {
        resultado: "pendente",
        prazoDias: PRAZO_EXCLUSAO_DIAS,
        porque: resultado === "vinculo" ? "vinculo" : "falha",
      };
    }
    return { resultado: "excluida" };
  });
