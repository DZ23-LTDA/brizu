import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import {
  CAIXA_CHEIA,
  LINK_RECUSADO,
  linkDaCaixa,
  TETO_DA_CAIXA_POR_DIA,
} from "@/lib/conta/link-da-caixa";
import { loginRecente } from "@/lib/conta/login-recente";
import { COMO_CONFIRMAR, SEM_APARELHO } from "@/lib/conta/pedido-do-numero";
import { senhaNova } from "@/lib/conta/senha-nova";
import { MENSAGEM_SENHA_VAZADA, senhaVazada } from "@/lib/conta/senha-vazada";

/**
 * Quem entra só pelo código do WhatsApp põe e-mail e senha na MESMA conta (migração 20261124003378). O código vai para o
 * e-mail novo e é conferido aqui: a troca do próprio Auth mandaria uma confirmação ao endereço interno, que não recebe nada.
 */
type Resposta = { ok: true } | { ok: false; reautenticar?: true; mensagem: string };

const FALHA: Resposta = { ok: false, mensagem: "Não foi possível agora. Tente de novo." };
const ENTRE_DE_NOVO: Resposta = {
  ok: false,
  reautenticar: true,
  mensagem: "Por segurança, entre de novo pelo WhatsApp e volte aqui.",
};
const CODIGO_RECUSADO: Resposta = {
  ok: false,
  mensagem: "Código errado ou vencido. Confira o e-mail ou peça um código novo.",
};

/** Sem o contador de tentativas, não segue: o código tem só seis dígitos. */
async function dentroDoLimite(chave: string, limite: number, segundos: number): Promise<boolean> {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return (await checkRateLimit(chave, limite, segundos)).allowed;
  } catch {
    return false;
  }
}

const aparelho = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .optional();

/** Login recente. Quem perdeu o número por "não fui eu" não tem por onde entrar de novo: vale a sessão aberta. */
async function podeMexer(conta: string, claims: unknown): Promise<boolean> {
  if (loginRecente((claims ?? {}) as Record<string, unknown>)) return true;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.rpc("brizu_conta_ficou_sem_porta", { _user_id: conta });
  return data === true;
}

const MUITAS: Resposta = { ok: false, mensagem: "Muitas tentativas. Aguarde um pouco." };

/**
 * Quem herdou o número não põe o próprio e-mail na hora (20261124003447). null = pode seguir. Vem antes das cotas da conta: o recusado
 * só gasta a da própria sessão, e não a de quem é da conta.
 */
async function recusaDoNumero(
  conta: string,
  claims: unknown,
  segredo: string | undefined,
): Promise<Resposta | null> {
  const sessao = String((claims as { session_id?: unknown } | undefined)?.session_id ?? "");
  if (!(await dentroDoLimite(`email-da-conta:sessao:${sessao}`, 30, 3600))) return MUITAS;
  const { liberarPeloNumero } = await import("@/lib/conta/pedido-do-numero.server");
  const r = await liberarPeloNumero(conta, segredo, "email");
  if (r.situacao === "liberado") return null;
  if (r.situacao === "a_confirmar") {
    return { ok: false, mensagem: `Este aparelho ainda não foi confirmado. ${COMO_CONFIRMAR}` };
  }
  return r.situacao === "falha" ? FALHA : { ok: false, mensagem: SEM_APARELHO };
}

export const pedirEmailDaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ email: z.string().trim().toLowerCase().email().max(254), aparelho }).parse(d),
  )
  .handler(async ({ data, context }): Promise<Resposta> => {
    if (!(await podeMexer(context.userId, context.claims))) return ENTRE_DE_NOVO;
    const recusa = await recusaDoNumero(context.userId, context.claims, data.aparelho);
    if (recusa) return recusa;
    if (!(await dentroDoLimite(`email-da-conta:pedir:${context.userId}`, 5, 3600))) return MUITAS;

    const { novoCodigo, resumoDoCodigo } = await import("@/lib/conta/codigo-com-segredo.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const codigo = novoCodigo();
    const { data: situacao, error } = await supabaseAdmin.rpc("brizu_pedir_email_da_conta", {
      _user_id: context.userId,
      _email: data.email,
      _codigo_hash: await resumoDoCodigo(codigo, context.userId),
    });
    if (error) {
      logger.error("[email-da-conta] pedido falhou", { codigo: error.code });
      return FALHA;
    }
    if (situacao === "nao_se_aplica") {
      return { ok: false, mensagem: "Esta conta já tem e-mail." };
    }
    if (situacao === "aguarde") {
      return {
        ok: false,
        mensagem: "Já mandamos um código. Espere um minuto para pedir outro.",
      };
    }
    // por caixa, só quando uma mensagem vai sair: ninguém enche o e-mail de outra pessoa trocando de conta, nem gasta a cota dela à toa.
    // O caminho é o mesmo com o e-mail livre ou já usado: contar uma vez e mandar uma mensagem
    const { resumoDaCaixa } = await import("@/lib/email/caixa-do-endereco.server");
    const caixa = `email-da-conta:caixa:${resumoDaCaixa(data.email)}`;
    if (!(await dentroDoLimite(caixa, TETO_DA_CAIXA_POR_DIA, 24 * 3600))) {
      return { ok: false, mensagem: CAIXA_CHEIA };
    }
    // e-mail de outra conta: a resposta é a mesma, e quem recebe o aviso é a dona da caixa
    const { enviarEmailDaConta } = await import("@/lib/conta/email-da-conta.server");
    const enviado = await enviarEmailDaConta(
      data.email,
      situacao === "ja_existe" ? "ja_existe" : { codigo },
    );
    if (!enviado) {
      const { devolverTentativa } = await import("@/lib/conta/link-da-caixa.server");
      await devolverTentativa(caixa);
      return { ok: false, mensagem: "Não conseguimos enviar o e-mail agora. Tente mais tarde." };
    }
    return { ok: true };
  });

export const confirmarEmailDaConta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        senha: senhaNova,
        aparelho,
        prova: z.union([
          z.object({ codigo: z.string().regex(/^\d{6}$/) }),
          z.object({ link: linkDaCaixa }),
        ]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<Resposta> => {
    if (!(await podeMexer(context.userId, context.claims))) return ENTRE_DE_NOVO;
    // de novo, antes de gastar o código: a liberação da troca vale 5 minutos
    const recusa = await recusaDoNumero(context.userId, context.claims, data.aparelho);
    if (recusa) return recusa;
    if (!(await dentroDoLimite(`email-da-conta:conferir:${context.userId}`, 10, 900)))
      return MUITAS;
    // também antes: com o código inteiro, a pessoa escolhe outra senha e tenta de novo
    if (await senhaVazada(data.senha)) return { ok: false, mensagem: MENSAGEM_SENHA_VAZADA };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let email: string | null;
    let devolver = async () => {};
    if ("link" in data.prova) {
      // prova a caixa para quem abriu, na sessão dela: o pedido de quem mandou o e-mail não entra aqui
      const { devolverLinkDaCaixa, usarLinkDaCaixa } =
        await import("@/lib/conta/link-da-caixa.server");
      const { link } = data.prova;
      email = await usarLinkDaCaixa("primeiro_email", link);
      devolver = () => devolverLinkDaCaixa(link);
      if (!email) return { ok: false, mensagem: LINK_RECUSADO };
    } else {
      const { resumoDoCodigo } = await import("@/lib/conta/codigo-com-segredo.server");
      const conferido = await supabaseAdmin.rpc("brizu_conferir_email_da_conta", {
        _user_id: context.userId,
        _codigo_hash: await resumoDoCodigo(data.prova.codigo, context.userId),
      });
      if (conferido.error) {
        logger.error("[email-da-conta] conferência falhou", { codigo: conferido.error.code });
        return FALHA;
      }
      email = conferido.data;
      if (!email) return CODIGO_RECUSADO;
    }
    // o banco só grava este e-mail e esta senha com o segredo: outra sessão da conta não passa na frente (20261124003572)
    const { data: segredo, error: erroDaLiberacao } = await supabaseAdmin.rpc(
      "brizu_liberar_primeiro_email",
      { _user_id: context.userId, _email: email },
    );
    if (erroDaLiberacao || !segredo) {
      logger.error("[email-da-conta] liberação falhou", { codigo: erroDaLiberacao?.code });
      await devolver();
      return { ok: false, mensagem: "Não foi possível agora. Peça um código novo." };
    }

    const { error: erroDoAuth } = await supabaseAdmin.auth.admin.updateUserById(context.userId, {
      email,
      password: data.senha,
      email_confirm: true,
      user_metadata: { brizu_liberacao: segredo },
    });
    if (erroDoAuth) {
      logger.error("[email-da-conta] o Auth recusou", { codigo: erroDoAuth.code });
      await devolver();
      if (erroDoAuth.code === "weak_password") {
        return { ok: false, mensagem: "Senha fraca. Escolha outra e peça um código novo." };
      }
      return { ok: false, mensagem: "Não foi possível agora. Peça um código novo." };
    }
    return { ok: true };
  });
