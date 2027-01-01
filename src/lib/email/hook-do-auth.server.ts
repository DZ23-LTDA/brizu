/**
 * Send Email Hook do Supabase Auth (item 1.317): POST /api/public/hooks/auth-email.
 *
 * Com o gancho ligado, o Auth não manda e-mail nenhum: entrega o pedido aqui e espera no máximo 5 s. Existe por causa da troca de e-mail,
 * que nenhuma tela do Brizu pede ao Auth: quem tinha uma sessão a pedia direto, e a mensagem saía para o endereço que quisesse, até gastar o
 * limite do projeto (roteiro 1.307). Aqui ela é descartada, e o limite é contado no nosso banco, fora da transação do Auth, que desfazia a
 * contagem quando o pedido falhava depois do envio.
 *
 * O Auth repete o MESMO corpo quando a rede falha. O resumo dele é a entrega: não conta duas vezes no teto, e o Resend não a manda de novo.
 *
 * Registro: só o motivo e o tipo. Nunca o endereço, o link, o código, o IP nem o corpo. No banco, tudo entra como resumo.
 */
import { createHash } from "node:crypto";

import { lerAmbiente } from "@/lib/config/ambiente.server";
import { origemDoSite } from "@/lib/config/publico";
import { escapeHtml } from "@/lib/email/layout";
import { MODELOS_DO_AUTH, type ModeloDoAuth } from "@/lib/email/modelos-do-auth";
import { sendEmail } from "@/lib/email/send.server";
import {
  erroParaATela,
  lerPedidoDoAuth,
  ORCAMENTO_MS,
  recusa,
} from "@/lib/infra/hook-do-auth.server";
import { logger } from "@/lib/infra/logger";
import {
  checkRateLimit,
  esquecerLimite,
  type RateLimitResult,
} from "@/lib/infra/rate-limit.server";
import { avisarAPlataforma } from "@/lib/plataforma/aviso-da-plataforma.server";

/** Teto do que sai pelo gancho; 0 para tudo. Muda por EMAIL_DO_AUTH_POR_HORA e EMAIL_DO_AUTH_POR_DIA, nunca acima do plano do Resend. */
const TETO_POR_HORA = 1000;
const TETO_POR_DIA = 5000;
/** Cadastro, convite e aviso não passam daqui: sem a reserva, cadastros falsos deixariam a dona sem o e-mail da senha. */
const PARTE_COMUM = 0.7;
const AVISAR_COM = 0.8;
/**
 * Só no cadastro e na senha nova, que saem do aparelho da pessoa. O código da chave de acesso e o convite são pedidos pelo nosso servidor:
 * todos viriam do mesmo endereço, e um limite por ele pararia todo mundo.
 */
export const LIMITES_POR_IP = {
  curto: { limite: 30, janelaS: 600 },
  dia: { limite: 200, janelaS: 86_400 },
} as const;
/** Avisos do que já aconteceu na conta, por conta e por dia. */
export const AVISOS_POR_CONTA = 20;
/** A chamada ao Resend para antes disto, para a resposta chegar ao Auth a tempo. */
const RESERVA_PARA_RESPONDER_MS = 300;
const MINIMO_PARA_ENVIAR_MS = 1000;

const INDISPONIVEL = "Não conseguimos enviar o e-mail agora. Tente de novo em alguns minutos.";
const MUITOS_PEDIDOS = "Muitos pedidos de e-mail. Espere um pouco e tente de novo.";

/**
 * acesso: abre uma conta que já existe. NÃO tem limite por conta nem por endereço, de propósito: qualquer pessoa pede "esqueci a senha" com o
 * e-mail da dona, e um limite dela seria gasto por quem quisesse trancá-la. O Auth já espera 60 segundos entre dois pedidos da mesma conta.
 */
type Parte = "acesso" | "comum" | "aviso";
type Regra = { modelo: ModeloDoAuth["tipo"]; parte: Parte; porIp?: true; paraOAntigo?: true };
const REGRAS: Record<string, Regra> = {
  recovery: { modelo: "recovery", parte: "acesso", porIp: true },
  magiclink: { modelo: "magic_link", parte: "acesso" },
  signup: { modelo: "confirmation", parte: "comum", porIp: true },
  invite: { modelo: "invite", parte: "comum" },
  password_changed_notification: { modelo: "password_changed", parte: "aviso" },
  phone_changed_notification: { modelo: "phone_changed", parte: "aviso" },
  email_changed_notification: { modelo: "email_changed", parte: "aviso", paraOAntigo: true },
  identity_linked_notification: { modelo: "identity_linked", parte: "aviso" },
  mfa_factor_enrolled_notification: { modelo: "mfa_factor_enrolled", parte: "aviso" },
  mfa_factor_unenrolled_notification: { modelo: "mfa_factor_unenrolled", parte: "aviso" },
};
const TROCA_DE_EMAIL = "email_change";

type Corpo = {
  conta: string;
  email: string;
  emailAntigo: string;
  tipo: string;
  codigo: string;
  link: string;
  volta: string;
  ip: string | null;
};

type Limitar = (
  chave: string,
  limite: number,
  janelaS: number,
  sinal?: AbortSignal,
) => Promise<RateLimitResult>;

type Dependencias = {
  /** Hora usada na conferência da assinatura e nos avisos. */
  agoraMs?: number;
  /** Relógio do orçamento. */
  relogio?: () => number;
  limitar?: Limitar;
  esquecer?: typeof esquecerLimite;
  enviar?: typeof sendEmail;
  avisar?: typeof avisarAPlataforma;
};

const resumo = (valor: string) =>
  createHash("sha256").update(`brizu:auth-email:${valor}`, "utf8").digest("hex");

const texto = (v: unknown) => (typeof v === "string" ? v : "");

function lerCorpo(bruto: string): Corpo | null {
  let lido: unknown;
  try {
    lido = JSON.parse(bruto);
  } catch {
    return null;
  }
  if (typeof lido !== "object" || lido === null) return null;
  const { user, email_data, metadata } = lido as {
    user?: Record<string, unknown>;
    email_data?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  };
  const conta = texto(user?.id);
  const tipo = texto(email_data?.email_action_type);
  if (!/^[0-9a-f-]{36}$/i.test(conta) || !/^[a-z_]{1,60}$/.test(tipo)) return null;
  const codigo = texto(email_data?.token);
  const link = texto(email_data?.token_hash);
  if (!/^\d{0,10}$/.test(codigo) || !/^[\w-]{0,200}$/.test(link)) return null;
  const ip = texto(metadata?.ip_address);
  return {
    conta: conta.toLowerCase(),
    email: texto(user?.email).trim(),
    emailAntigo: texto(email_data?.old_email).trim(),
    tipo,
    codigo,
    link,
    volta: texto(email_data?.redirect_to),
    ip: /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip.toLowerCase() : null,
  };
}

/** Uma caixa de verdade. A conta do WhatsApp tem um endereço interno, que não recebe nada. */
const recebeEmail = (endereco: string) =>
  /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(endereco) && !/@dz23\.local$/i.test(endereco);

/** O modelo com os valores do pedido, ou null se faltar algum: e-mail com link vazio não sai. */
function preencher(modelo: ModeloDoAuth, corpo: Corpo): string | null {
  const noAuth = new URL("/auth/v1/verify", lerAmbiente("SUPABASE_URL"));
  noAuth.searchParams.set("token", corpo.link);
  noAuth.searchParams.set("type", corpo.tipo);
  if (corpo.volta) noAuth.searchParams.set("redirect_to", corpo.volta);
  const valores: Record<string, string> = {
    SiteURL: origemDoSite(),
    TokenHash: corpo.link,
    Token: corpo.codigo,
    ConfirmationURL: corpo.link && noAuth.toString(),
  };
  let completo = true;
  const html = modelo.html.replace(/\{\{ \.(\w+) \}\}/g, (_, nome: string) => {
    if (!valores[nome]) completo = false;
    return escapeHtml(valores[nome]);
  });
  return completo ? html : null;
}

/** Valor que não é um número inteiro de até 7 dígitos vale como ausente: um erro de digitação não para a senha nova. */
const teto = (nome: "EMAIL_DO_AUTH_POR_HORA" | "EMAIL_DO_AUTH_POR_DIA", padrao: number) =>
  Number(/^\d{1,7}$/.exec(lerAmbiente(nome)?.trim() ?? "")?.[0] ?? padrao);

export async function tratarHookDeEmail(
  request: Request,
  deps: Dependencias = {},
): Promise<Response> {
  const relogio = deps.relogio ?? Date.now;
  const fim = relogio() + ORCAMENTO_MS;
  const restante = () => fim - relogio();
  const limitar = deps.limitar ?? checkRateLimit;
  const prazo = () => AbortSignal.timeout(Math.max(1, restante()));
  const contar = (chave: string, limite: number, janelaS: number) =>
    limitar(`auth-email:${chave}`, limite, janelaS, prazo());
  const agora = new Date(deps.agoraMs ?? Date.now()).toISOString();
  // sem esperar: o aviso não gasta o tempo de quem pediu o e-mail
  const avisar = (aviso: Parameters<typeof avisarAPlataforma>[0]) =>
    void (deps.avisar ?? avisarAPlataforma)(aviso);

  const segredo = lerAmbiente("SUPABASE_SEND_EMAIL_HOOK_SECRET");
  const pedido = segredo && (await lerPedidoDoAuth(request, segredo, restante, deps.agoraMs));
  if (!pedido || pedido === "sem_segredo") {
    logger.error("[auth-email] SUPABASE_SEND_EMAIL_HOOK_SECRET ausente ou inválido");
    return erroParaATela(503, INDISPONIVEL);
  }
  if ("resposta" in pedido) return pedido.resposta;
  const corpo = lerCorpo(pedido.texto);
  if (!corpo) return recusa(400);

  const { tipo } = corpo;
  const naoSaiu = (motivo: string) =>
    logger.warn("[auth-email] e-mail não enviado", { motivo, tipo });
  const pronto = () => Response.json({}, { status: 200 });

  const regra = Object.hasOwn(REGRAS, tipo) ? REGRAS[tipo] : undefined;
  if (!regra && tipo !== TROCA_DE_EMAIL) {
    naoSaiu("tipo_desconhecido");
    avisar({
      kind: "auth_email.tipo_desconhecido",
      chave: `${tipo}:${agora.slice(0, 10)}`,
      severity: "critical",
      title: "O Auth pediu um e-mail que o Brizu não conhece",
      message: `Tipo "${tipo}". Nada foi enviado, e quem pediu viu um erro. Costuma ser uma versão nova do Auth ou um aviso ligado no painel sem modelo no Brizu.`,
    });
    return erroParaATela(503, INDISPONIVEL);
  }

  const entrega = resumo(`entrega:${pedido.texto}`);
  const conta = resumo(`conta:${corpo.conta}`);
  const primeira = await contar(`entrega:${entrega}`, 1, 86_400);
  if (!primeira.allowed && primeira.count === 0) {
    naoSaiu("banco_fora");
    return erroParaATela(503, INDISPONIVEL);
  }

  if (!regra) {
    naoSaiu("troca_de_email");
    if (primeira.allowed) {
      const { count } = await contar(`troca:${conta}`, 1_000_000, 86_400);
      if ([1, 10, 100, 1000].includes(count)) {
        avisar({
          kind: "auth_email.troca_direta",
          chave: `${corpo.conta}:${agora.slice(0, 10)}:${count}`,
          severity: count >= 10 ? "critical" : "warning",
          title: "Pedido de troca de e-mail fora do Brizu",
          message: `A conta ${corpo.conta} pediu a troca de e-mail direto ao Auth ${count} vez(es) em 24 horas. Nenhuma tela do Brizu faz esse pedido. Nada foi enviado e o e-mail da conta não mudou. Se o número crescer, bloqueie a conta em Usuários.`,
        });
      }
    }
    return pronto();
  }

  // o que o aviso conta já aconteceu: a pessoa não pode ver erro numa troca que deu certo
  const falhou = (motivo: string, codigo: number, mensagem: string) => {
    naoSaiu(motivo);
    return regra.parte === "aviso" ? pronto() : erroParaATela(codigo, mensagem);
  };

  const para = regra.paraOAntigo ? corpo.emailAntigo : corpo.email;
  if (!recebeEmail(para)) return falhou("sem_caixa_de_email", 422, INDISPONIVEL);

  // a repetição do Auth não conta de novo
  if (primeira.allowed) {
    const porHora = teto("EMAIL_DO_AUTH_POR_HORA", TETO_POR_HORA);
    const porDia = teto("EMAIL_DO_AUTH_POR_DIA", TETO_POR_DIA);
    const limites: Array<{ chave: string; limite: number; janelaS: number; geral?: true }> = [];
    if (regra.porIp && corpo.ip) {
      const ip = resumo(`ip:${corpo.ip}`);
      limites.push({ chave: `ip:${tipo}:${ip}`, ...LIMITES_POR_IP.curto });
      limites.push({ chave: `ip-dia:${tipo}:${ip}`, ...LIMITES_POR_IP.dia });
    }
    if (regra.parte === "aviso")
      limites.push({ chave: `aviso:${conta}`, limite: AVISOS_POR_CONTA, janelaS: 86_400 });
    if (regra.parte !== "acesso") {
      const comum = (n: number) => Math.floor(n * PARTE_COMUM);
      limites.push({ chave: "comum-hora", limite: comum(porHora), janelaS: 3600, geral: true });
      limites.push({ chave: "comum-dia", limite: comum(porDia), janelaS: 86_400, geral: true });
    }
    limites.push({ chave: "geral-hora", limite: porHora, janelaS: 3600, geral: true });
    limites.push({ chave: "geral-dia", limite: porDia, janelaS: 86_400, geral: true });

    for (const { chave, limite, janelaS, geral } of limites) {
      const r = await contar(chave, limite, janelaS);
      if (geral && r.count > 0 && (!r.allowed || r.count >= limite * AVISAR_COM)) {
        avisar({
          kind: "auth_email.teto",
          chave: `${chave}:${r.allowed ? "quase" : "cheio"}:${agora.slice(0, 13)}`,
          severity: r.allowed ? "warning" : "critical",
          title: r.allowed ? "E-mails de conta perto do teto" : "E-mails de conta parados no teto",
          message: `${r.count} de ${limite} e-mails ${chave.startsWith("comum") ? "de cadastro, convite e aviso" : "de conta"} ${chave.endsWith("hora") ? "na última hora" : "nas últimas 24 horas"}. ${r.allowed ? "Ainda saem." : "Os próximos não saem até a janela virar."} Se não for movimento de verdade, confira se há cadastros falsos. O teto fica em EMAIL_DO_AUTH_POR_HORA e EMAIL_DO_AUTH_POR_DIA.`,
        });
      }
      if (!r.allowed) {
        // quem parou num limite volta a ser entrega nova: a repetição passa pelos limites de novo
        await (deps.esquecer ?? esquecerLimite)(`auth-email:entrega:${entrega}`, prazo());
        return r.count === 0
          ? falhou("banco_fora", 503, INDISPONIVEL)
          : falhou(`limite_${chave.split(":")[0]}`, 429, MUITOS_PEDIDOS);
      }
    }
  }

  const modelo = MODELOS_DO_AUTH.find((m) => m.tipo === regra.modelo)!;
  const html = preencher(modelo, corpo);
  if (!html) return falhou("pedido_sem_link", 503, INDISPONIVEL);
  if (restante() < MINIMO_PARA_ENVIAR_MS) return falhou("sem_tempo", 503, INDISPONIVEL);

  const envio = await (deps.enviar ?? sendEmail)({
    to: para,
    subject: modelo.assunto,
    html,
    chaveDeIdempotencia: `auth-email:${entrega}`,
    prazoMs: restante() - RESERVA_PARA_RESPONDER_MS,
  });
  if (envio.ok) return pronto();

  // 5xx e 409 (a tentativa anterior com a mesma chave ainda corre) não dizem se o e-mail saiu
  const recusou = envio.status && envio.status < 500 && envio.status !== 409;
  if (envio.semEnvio || recusou) {
    avisar({
      kind: "auth_email.sem_envio",
      chave: agora.slice(0, 13),
      severity: "critical",
      title: "E-mails de conta não estão saindo",
      message: `O envio foi recusado (${recusou ? `código ${envio.status} do Resend` : "configuração do servidor"}). Quem pede senha nova, link de entrada ou cadastro vê um erro. Confira RESEND_API_KEY, EMAIL_FROM e a cota do plano no Resend. A volta está no roteiro de deploy, item 1.317.`,
    });
    return falhou(recusou ? `resend_${envio.status}` : "sem_configuracao", 503, INDISPONIVEL);
  }
  // Não deu para saber se saiu. Responder erro faria o Auth desfazer o pedido, e o link que chegasse estaria morto. Com sucesso, o link vale;
  // se não chegar, a pessoa pede outro depois de um minuto
  logger.error("[auth-email] o Resend não confirmou o envio", undefined, {
    tipo,
    status: envio.status,
  });
  avisar({
    kind: "auth_email.sem_resposta",
    chave: agora.slice(0, 13),
    severity: "warning",
    title: "E-mails de conta sem confirmação de envio",
    message:
      "O Resend não respondeu a tempo ou respondeu com erro, e não dá para saber se o e-mail saiu. Uma vez pode ser oscilação. Se repetir, confira a situação do Resend.",
  });
  return pronto();
}
