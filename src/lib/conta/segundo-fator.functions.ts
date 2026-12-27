/**
 * Segundo fator: conferir na entrada, ligar e desligar o código por e-mail, e os códigos de recuperação.
 *
 * Quem decide é o banco (20261124003414 e 20261124003415). O aplicativo autenticador é do Auth: a tela o confere direto com ele.
 * As três funções da ENTRADA aceitam a sessão que ainda não passou pelo segundo fator (requireSessaoNaEntrada), e não devolvem
 * nada da conta além do que a tela precisa para pedir o código.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireSessaoNaEntrada,
  requireSupabaseAuth,
} from "@/integrations/supabase/auth-middleware";
import { loginRecente } from "@/lib/conta/login-recente";
import { mascararEmail } from "@/lib/conta/passkeys-tela";
import { logger } from "@/lib/infra/logger";

export type SegundoFator = "nenhum" | "aplicativo" | "email";
export type RespostaDoFator = { ok: true } | { ok: false; entrarDeNovo?: true; mensagem: string };

const FALHA = { ok: false, mensagem: "Não foi possível agora. Tente de novo." } as const;
const MUITAS = { ok: false, mensagem: "Muitas tentativas. Aguarde um pouco." } as const;
const ENTRE_DE_NOVO = {
  ok: false,
  entrarDeNovo: true,
  mensagem: "Por segurança, entre de novo para continuar.",
} as const;

const CODIGO_DO_EMAIL = z.object({ codigo: z.string().regex(/^\d{6}$/) });

/** Sem o contador, não segue: são códigos curtos. */
async function dentroDoLimite(chave: string, limite: number, segundos: number): Promise<boolean> {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return (await checkRateLimit(chave, limite, segundos)).allowed;
  } catch {
    return false;
  }
}

type Contexto = { userId: string; claims: Record<string, unknown> };
const sessaoDe = (c: Contexto) => String(c.claims.session_id ?? "");

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin;
}

async function fatorDaConta(userId: string): Promise<SegundoFator> {
  const { data, error } = await (
    await admin()
  ).rpc("brizu_segundo_fator_da_conta", {
    _user_id: userId,
  });
  if (error || !data) throw new Error("Não foi possível conferir o segundo fator. Tente de novo.");
  return data as SegundoFator;
}

/** O que a tela da entrada pede, ou "falta: false" quando esta sessão já pode seguir. */
export const situacaoDaEntrada = createServerFn({ method: "GET" })
  .middleware([requireSessaoNaEntrada])
  .handler(
    async ({
      context,
    }): Promise<{ falta: false } | { falta: true; fator: SegundoFator; email: string }> => {
      if (!context.faltaFator) return { falta: false };
      const email = typeof context.claims.email === "string" ? context.claims.email : "";
      return {
        falta: true,
        fator: await fatorDaConta(context.userId),
        email: mascararEmail(email),
      };
    },
  );

/** Manda o código ao e-mail da conta. Serve para entrar e para ligar o código por e-mail. */
export const pedirCodigoDoSegundoFator = createServerFn({ method: "POST" })
  .middleware([requireSessaoNaEntrada])
  .handler(async ({ context }): Promise<RespostaDoFator> => {
    if (!(await dentroDoLimite(`segundo-fator:pedir:${context.userId}`, 10, 3600))) return MUITAS;
    const { novoCodigo, resumoDoSegundoFator, enviarCodigoDoSegundoFator } =
      await import("@/lib/conta/segundo-fator.server");
    const banco = await admin();
    const sessao = sessaoDe(context);
    const codigo = novoCodigo();
    const { data: situacao, error } = await banco.rpc("brizu_pedir_codigo_do_segundo_fator", {
      _user_id: context.userId,
      _sessao: sessao,
      _codigo_hash: await resumoDoSegundoFator(codigo, sessao),
    });
    if (error) {
      logger.error("[segundo-fator] pedido do código falhou", { codigo: error.code });
      return FALHA;
    }
    if (situacao === "aguarde") {
      return { ok: false, mensagem: "Já mandamos um código. Espere um minuto para pedir outro." };
    }
    if (situacao !== "enviar") {
      return { ok: false, mensagem: "Esta conta não usa o código por e-mail." };
    }
    // o endereço vem do Auth, não do token: a pessoa pode ter trocado de e-mail depois de entrar
    const { data } = await banco.auth.admin.getUserById(context.userId);
    const para = data?.user?.email;
    if (!para || !(await enviarCodigoDoSegundoFator(para, codigo))) {
      return { ok: false, mensagem: "Não conseguimos enviar o e-mail agora. Tente mais tarde." };
    }
    return { ok: true };
  });

async function conferirCodigo(context: Contexto, codigo: string, ligar: boolean) {
  if (!(await dentroDoLimite(`segundo-fator:conferir:${context.userId}`, 20, 900))) return MUITAS;
  const { resumoDoSegundoFator } = await import("@/lib/conta/segundo-fator.server");
  const sessao = sessaoDe(context);
  const { data, error } = await (
    await admin()
  ).rpc("brizu_conferir_codigo_do_segundo_fator", {
    _user_id: context.userId,
    _sessao: sessao,
    _codigo_hash: await resumoDoSegundoFator(codigo, sessao),
    _ligar: ligar,
  });
  if (error) {
    logger.error("[segundo-fator] conferência do código falhou", { codigo: error.code });
    return FALHA;
  }
  return data
    ? ({ ok: true } as const)
    : ({
        ok: false,
        mensagem: "Código errado ou vencido. Confira o e-mail ou peça outro.",
      } as const);
}

export const entrarComCodigoDoEmail = createServerFn({ method: "POST" })
  .middleware([requireSessaoNaEntrada])
  .validator((d: unknown) => CODIGO_DO_EMAIL.parse(d))
  .handler(
    async ({ data, context }): Promise<RespostaDoFator> =>
      conferirCodigo(context, data.codigo, false),
  );

/** Um código de recuperação no lugar do segundo fator. Não desliga nada. */
export const entrarComCodigoDeRecuperacao = createServerFn({ method: "POST" })
  .middleware([requireSessaoNaEntrada])
  .validator((d: unknown) => z.object({ codigo: z.string().max(40) }).parse(d))
  .handler(
    async ({
      data,
      context,
    }): Promise<{ ok: true; restantes: number } | Exclude<RespostaDoFator, { ok: true }>> => {
      if (!(await dentroDoLimite(`segundo-fator:recuperar:${context.userId}`, 10, 900)))
        return MUITAS;
      const { limparCodigoDeRecuperacao, resumoDeRecuperacao, avisarSegundoFator } =
        await import("@/lib/conta/segundo-fator.server");
      const recusado = {
        ok: false,
        mensagem: "Este código não vale. Confira ou use outro.",
      } as const;
      if (!limparCodigoDeRecuperacao(data.codigo)) return recusado;
      const { data: restantes, error } = await (
        await admin()
      ).rpc("brizu_usar_codigo_de_recuperacao", {
        _user_id: context.userId,
        _sessao: sessaoDe(context),
        _codigo_hash: await resumoDeRecuperacao(data.codigo, context.userId),
      });
      if (error) {
        logger.error("[segundo-fator] uso do código de recuperação falhou", { codigo: error.code });
        return FALHA;
      }
      if (restantes === null) return recusado;
      await avisarSegundoFator(context.userId, "codigo_usado");
      return { ok: true, restantes };
    },
  );

/** "Perdi o aparelho": o banco só aceita logo depois de um código de recuperação usado nesta sessão. */
export const desligarFatorPerdido = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<RespostaDoFator> => {
    const { data, error } = await (
      await admin()
    ).rpc("brizu_desligar_segundo_fator_perdido", {
      _user_id: context.userId,
      _sessao: sessaoDe(context),
    });
    if (error) {
      logger.error("[segundo-fator] desligar o fator perdido falhou", { codigo: error.code });
      return FALHA;
    }
    if (!data) {
      return {
        ok: false,
        mensagem: "Passou do prazo. Entre de novo com outro código de recuperação.",
      };
    }
    const { avisarSegundoFator } = await import("@/lib/conta/segundo-fator.server");
    await avisarSegundoFator(context.userId, "fator_desligado");
    return { ok: true };
  });

export const meuSegundoFator = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ fator: SegundoFator; codigosRestantes: number }> => {
    const banco = await admin();
    const fator = await fatorDaConta(context.userId);
    const { data, error } = await banco.rpc("brizu_codigos_de_recuperacao_restantes", {
      _user_id: context.userId,
    });
    if (error) throw new Error("Não foi possível carregar o segundo fator. Tente de novo.");
    return { fator, codigosRestantes: data ?? 0 };
  });

export const ligarCodigoPorEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => CODIGO_DO_EMAIL.parse(d))
  .handler(async ({ data, context }): Promise<RespostaDoFator> => {
    if (!loginRecente(context.claims as Record<string, unknown>)) return ENTRE_DE_NOVO;
    const r = await conferirCodigo(context, data.codigo, true);
    if (r.ok) {
      const { avisarSegundoFator } = await import("@/lib/conta/segundo-fator.server");
      await avisarSegundoFator(context.userId, "fator_ligado");
    }
    return r;
  });

/** Desliga o código por e-mail: a pessoa não quer mais, ou acabou de ativar o aplicativo no lugar dele. */
export const desligarCodigoPorEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<RespostaDoFator> => {
    if (!loginRecente(context.claims as Record<string, unknown>)) return ENTRE_DE_NOVO;
    const { data, error } = await (
      await admin()
    ).rpc("brizu_desligar_codigo_por_email", {
      _user_id: context.userId,
      _sessao: sessaoDe(context),
    });
    if (error || !data) {
      if (error) logger.error("[segundo-fator] desligar o e-mail falhou", { codigo: error.code });
      return FALHA;
    }
    // trocou pelo aplicativo: o segundo fator continua ligado, e não há o que avisar como desligado
    if ((await fatorDaConta(context.userId)) === "nenhum") {
      const { avisarSegundoFator } = await import("@/lib/conta/segundo-fator.server");
      await avisarSegundoFator(context.userId, "fator_desligado");
    }
    return { ok: true };
  });

/** Dez códigos novos, que aparecem só nesta resposta. Os anteriores param de valer. */
export const gerarMeusCodigosDeRecuperacao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(
    async ({
      context,
    }): Promise<{ ok: true; codigos: string[] } | Exclude<RespostaDoFator, { ok: true }>> => {
      if (!loginRecente(context.claims as Record<string, unknown>)) return ENTRE_DE_NOVO;
      if (!(await dentroDoLimite(`segundo-fator:gerar:${context.userId}`, 5, 3600))) return MUITAS;
      const { gerarCodigosDeRecuperacao, avisarSegundoFator } =
        await import("@/lib/conta/segundo-fator.server");
      const { codigos, resumos } = await gerarCodigosDeRecuperacao(context.userId);
      const { data, error } = await (
        await admin()
      ).rpc("brizu_gravar_codigos_de_recuperacao", {
        _user_id: context.userId,
        _hashes: resumos,
      });
      if (error) {
        logger.error("[segundo-fator] gravação dos códigos falhou", { codigo: error.code });
        return FALHA;
      }
      if (!data) return { ok: false, mensagem: "Ligue o segundo fator antes de gerar os códigos." };
      await avisarSegundoFator(context.userId, "codigos_gerados");
      return { ok: true, codigos };
    },
  );
