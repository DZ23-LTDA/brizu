/**
 * Segundo fator: conferir na entrada, ligar e desligar o código por e-mail, e os códigos de recuperação.
 *
 * Quem decide é o banco (20261124003414 e 20261124003415). O aplicativo autenticador é do Auth: a tela o confere direto com ele.
 * As três funções da ENTRADA aceitam a sessão que ainda não passou pelo segundo fator (requireSessaoNaEntrada), e não devolvem
 * nada da conta além do que a tela precisa para pedir o código.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  requireSessaoNaEntrada,
  requireSupabaseAuth,
} from "@/integrations/supabase/auth-middleware";
import { loginRecente } from "@/lib/conta/login-recente";
import { AVISO_FATOR_SEM_EMAIL } from "@/lib/conta/email-verdadeiro";
import { mascararEmail } from "@/lib/conta/passkeys-tela";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

export type SegundoFator = "nenhum" | "aplicativo" | "email";
export type RespostaDoFator =
  | { ok: true }
  | { ok: false; entrarDeNovo?: true; confirmar?: true; mensagem: string };

const FALHA = { ok: false, mensagem: "Não foi possível agora. Tente de novo." } as const;
const MUITAS = { ok: false, mensagem: "Muitas tentativas. Aguarde um pouco." } as const;
const ENTRE_DE_NOVO = {
  ok: false,
  entrarDeNovo: true,
  mensagem: "Por segurança, entre de novo para continuar.",
} as const;

export type SaidaDoFator = {
  serve: boolean;
  pedido: { libera_em: string; pronta: boolean; fator_recente: boolean } | null;
};

/** O motivo do banco (20261124003538) na frase da tela. */
const RECUSAS: Record<string, string> = {
  email_nao_confirmado: AVISO_FATOR_SEM_EMAIL,
  aparelho_a_confirmar:
    "O e-mail desta conta entrou por um aparelho que ninguém confirmou. Para usar o segundo fator, fale com o Brizu.",
  resgate_em_andamento: "Esta conta está em recuperação. Termine a recuperação antes.",
};

const CODIGO_DO_EMAIL = z.object({ codigo: z.string().regex(/^\d{6}$/) });

/** A conta comum encheu, e quem tem a senha pode ser outra pessoa: o link do e-mail tem um limite só dele (20261124003577). */
const USE_O_EMAIL = {
  ok: false,
  mensagem:
    "Muitas tentativas nesta conta. Entre pelo link enviado ao seu e-mail: saia, toque em “Esqueci minha senha” e abra o link que chegar.",
} as const;

type Acao = "pedir" | "conferir" | "recuperar" | "saida" | "saida-conferir";

/**
 * Nulo quando pode tentar. O banco conta por sessão, IP e conta, conforme a origem da sessão, que só ele sabe.
 * Sem o contador, não segue: são códigos curtos.
 */
async function recusaPorTentativas(contexto: Contexto, acao: Acao) {
  try {
    const { getClientIp } = await import("@/lib/infra/rate-limit.server");
    const { data, error } = await (
      await admin()
    ).rpc("brizu_tentativa_do_fator", {
      _user_id: contexto.userId,
      _sessao: sessaoDe(contexto),
      _acao: acao,
      _ip: getClientIp(getRequest()),
    });
    if (error) throw new Error(error.code);
    if (data === "pode") return null;
    return data === "use_o_email" ? USE_O_EMAIL : MUITAS;
  } catch (e) {
    logger.error("[segundo-fator] o contador de tentativas falhou", {
      erro: resumoDoErro(e),
    });
    return FALHA;
  }
}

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

/** O código que o gatilho do banco levanta escolhe a frase; o texto do erro nunca vai para a tela. */
function fraseDaRecusa(erro: { code?: string; message: string }): string | undefined {
  return erro.code === "42501" ? RECUSAS[erro.message] : undefined;
}

async function recusaDaConta(userId: string): Promise<string | null> {
  const { data, error } = await (
    await admin()
  ).rpc("brizu_recusa_do_segundo_fator", { _user_id: userId });
  if (error) throw new Error("Não foi possível conferir o segundo fator. Tente de novo.");
  return data;
}

async function saidaDaConta(userId: string): Promise<SaidaDoFator> {
  const { data, error } = await (
    await admin()
  ).rpc("brizu_saida_do_segundo_fator", { _user_id: userId });
  if (error || !data) throw new Error("Não foi possível conferir o pedido. Tente de novo.");
  return data as SaidaDoFator;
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
    const recusa = await recusaPorTentativas(context, "pedir");
    if (recusa) return recusa;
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
  const demais = await recusaPorTentativas(context, "conferir");
  if (demais) return demais;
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
    const recusa = fraseDaRecusa(error);
    if (recusa) return { ok: false, mensagem: recusa } as const;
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
      const recusa = await recusaPorTentativas(context, "recuperar");
      if (recusa) return recusa;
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

export type MeuSegundoFator = {
  fator: SegundoFator;
  /** Por que a conta ainda não pode ligar (20261124003538), na frase da tela; nulo quando pode. */
  recusa: string | null;
  codigosRestantes: number;
};

export const meuSegundoFator = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MeuSegundoFator> => {
    const banco = await admin();
    const fator = await fatorDaConta(context.userId);
    const recusa = await recusaDaConta(context.userId);
    const { data, error } = await banco.rpc("brizu_codigos_de_recuperacao_restantes", {
      _user_id: context.userId,
    });
    if (error) throw new Error("Não foi possível carregar o segundo fator. Tente de novo.");
    return {
      fator,
      recusa: recusa ? (RECUSAS[recusa] ?? null) : null,
      codigosRestantes: data ?? 0,
    };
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

/**
 * Desliga o código por e-mail: a pessoa não quer mais, ou acabou de ativar o aplicativo no lugar dele. Sem o aplicativo, o banco pede
 * a conferência do código nesta sessão, feita há até 15 minutos (20261124003572).
 */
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
    if (error?.message === "falta_segundo_fator") {
      return { ok: false, confirmar: true, mensagem: "Confirme o código de novo para desligar." };
    }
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

/**
 * Entrar sem o aplicativo (20261124003538): cliente que perdeu o aplicativo e os códigos prova o e-mail, espera 7 dias e prova de novo.
 * Quem tem papel em estabelecimento volta pela recuperação de conta, com conferência.
 */
export const minhaSaidaDoFator = createServerFn({ method: "GET" })
  .middleware([requireSessaoNaEntrada])
  .handler(async ({ context }): Promise<SaidaDoFator> => saidaDaConta(context.userId));

/** A conta foi aberta pelo link do e-mail, ou pela espera de 7 dias, e ficou sem o fator: falta trocar a senha, que outra pessoa pode ter. */
export const faltaSenhaNova = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<boolean> => {
    const { data, error } = await (
      await admin()
    ).rpc("brizu_sessao_em_recuperacao", { _user_id: context.userId });
    if (error) throw new Error("Não foi possível conferir a conta. Tente de novo.");
    return data === sessaoDe(context) && (await fatorDaConta(context.userId)) === "nenhum";
  });

/** O e-mail da conta, do Auth e não do token, e só o que recebe mensagem. */
async function emailDaConta(userId: string): Promise<string | null> {
  const { temEmailVerdadeiro } = await import("@/lib/conta/email-verdadeiro");
  const { data } = await (await admin()).auth.admin.getUserById(userId);
  return data?.user && temEmailVerdadeiro(data.user) ? (data.user.email ?? null) : null;
}

/** Serve ao pedido, à conclusão e ao cancelamento. */
export const pedirCodigoDaSaida = createServerFn({ method: "POST" })
  .middleware([requireSessaoNaEntrada])
  .handler(async ({ context }): Promise<RespostaDoFator> => {
    const recusa = await recusaPorTentativas(context, "saida");
    if (recusa) return recusa;
    const saida = await saidaDaConta(context.userId);
    const para = saida.serve || saida.pedido ? await emailDaConta(context.userId) : null;
    if (!para) return { ok: false, mensagem: "Esta conta não pode usar esta saída." };
    const { enviarCodigoDaPasskey } = await import("@/lib/conta/passkeys-codigo.server");
    const envio = await enviarCodigoDaPasskey(para);
    if (envio === "enviado") return { ok: true };
    return envio === "limite"
      ? MUITAS
      : { ok: false, mensagem: "Não conseguimos enviar o e-mail agora. Tente mais tarde." };
  });

const CODIGO_DO_AUTH = z.object({ codigo: z.string().regex(/^\d{6,10}$/) });

/** Nulo quando o código do e-mail confere; senão, a frase da recusa. */
async function recusaDoCodigoDaSaida(contexto: Contexto, codigo: string) {
  const demais = await recusaPorTentativas(contexto, "saida-conferir");
  if (demais) return demais;
  const { userId } = contexto;
  const para = await emailDaConta(userId);
  if (!para) return FALHA;
  const { conferirCodigoDaPasskey } = await import("@/lib/conta/passkeys-codigo.server");
  const r = await conferirCodigoDaPasskey(para, codigo, userId);
  if (r === "valido") return null;
  if (r === "limite") return MUITAS;
  if (r === "falha") return FALHA;
  return {
    ok: false,
    mensagem: "Código errado ou vencido. Confira o e-mail ou peça outro.",
  } as const;
}

export type RespostaDaSaida =
  | { ok: true; entrou: true }
  | { ok: true; entrou: false; libera_em: string }
  | Exclude<RespostaDoFator, { ok: true }>;

/** Com o código certo: conclui, se a espera acabou; senão, faz o pedido ou diz a data do que já existe. */
export const sairSemOAplicativo = createServerFn({ method: "POST" })
  .middleware([requireSessaoNaEntrada])
  .validator((d: unknown) => CODIGO_DO_AUTH.parse(d))
  .handler(async ({ data, context }): Promise<RespostaDaSaida> => {
    const recusa = await recusaDoCodigoDaSaida(context, data.codigo);
    if (recusa) return recusa;
    const banco = await admin();
    const quem = { _user_id: context.userId, _sessao: sessaoDe(context) };
    const fim = await banco.rpc("brizu_concluir_saida_do_segundo_fator", quem);
    if (fim.error) {
      logger.error("[segundo-fator] saída sem o aplicativo falhou", { codigo: fim.error.code });
      return FALHA;
    }
    if (fim.data) {
      const { avisarSaida } = await import("@/lib/conta/saida-do-fator.server");
      await avisarSaida(context.userId, { passo: "concluida" });
      return { ok: true, entrou: true };
    }
    const pedido = await banco.rpc("brizu_pedir_saida_do_segundo_fator", quem);
    if (pedido.error) {
      logger.error("[segundo-fator] pedido de saída falhou", { codigo: pedido.error.code });
      return FALHA;
    }
    const r = pedido.data as { libera_em: string; novo: boolean } | null;
    if (!r) return { ok: false, mensagem: "Esta conta não pode usar esta saída." };
    if (r.novo) {
      const { avisarSaida } = await import("@/lib/conta/saida-do-fator.server");
      await avisarSaida(context.userId, { passo: "pedida", libera_em: r.libera_em });
    }
    return { ok: true, entrou: false, libera_em: r.libera_em };
  });

/** Quem está dentro cancela. Com aplicativo ligado há pouco, ou depois de um cancelamento sem o código, só provando o e-mail: quem invadiu não segura a porta. */
export const cancelarSaidaDoFator = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => CODIGO_DO_AUTH.partial().parse(d))
  .handler(async ({ data, context }): Promise<RespostaDoFator & { falta_codigo?: true }> => {
    if (data.codigo) {
      const recusa = await recusaDoCodigoDaSaida(context, data.codigo);
      if (recusa) return recusa;
    }
    const r = await (
      await admin()
    ).rpc("brizu_cancelar_saida_do_segundo_fator", {
      _user_id: context.userId,
      _provou_email: Boolean(data.codigo),
    });
    if (r.error) {
      logger.error("[segundo-fator] cancelar a saída falhou", { codigo: r.error.code });
      return FALHA;
    }
    if (r.data === "confirme_o_email") {
      return {
        ok: false,
        falta_codigo: true,
        mensagem: "Para cancelar, confirme com o código do e-mail da conta.",
      };
    }
    // terminou antes do toque: dizer "cancelado" esconderia que a conta já abriu sem o aplicativo
    if (r.data !== "cancelada") {
      return {
        ok: false,
        mensagem:
          "Este pedido já não estava aberto. Se o aplicativo saiu da conta e não foi você, fale com o Brizu.",
      };
    }
    const { avisarSaida } = await import("@/lib/conta/saida-do-fator.server");
    await avisarSaida(context.userId, { passo: "cancelada" });
    return { ok: true };
  });
