/**
 * Send SMS Hook do Supabase Auth (F23 passo 2, fatia 2; G0-F23-2, R105 a R108).
 *
 * O Auth chama POST /api/public/hooks/auth-sms toda vez que precisa mandar um
 * código por SMS (só a troca de telefone é atendida) e espera a
 * resposta, no máximo 5 s no total. O corpo, no padrão Standard Webhooks, traz
 * `metadata.ip_address` (o IP de quem pediu), `user.id` e
 * `sms: { otp, phone, sms_type }`; `sms.phone` é o número que deve receber o
 * código (na troca, o número NOVO), em E.164 só com dígitos.
 *
 * Como o Auth lê a resposta (supabase/auth v2.197, internal/hooks/hookshttp e
 * hookserrors):
 *   - só repassa a mensagem à tela quando a resposta é 200 com
 *     `{"error":{"http_code","message"}}`; qualquer outro status vira um erro
 *     genérico. Por isso os erros que o cliente precisa ver saem como 200 com
 *     esse corpo (`erroParaATela`);
 *   - só tenta de novo com 429/503 E `Retry-After`, gerando um `webhook-id`
 *     NOVO a cada tentativa, com o MESMO corpo. A "mesma entrega" é, então, o
 *     resumo do corpo assinado, não o `webhook-id`.
 *
 * Ordem, sempre falha fechada, num orçamento único de 4,5 s (banco e provedor;
 * o SMS não começa se o orçamento acabou):
 *   1. segredo do hook ausente ou malformado: "SMS indisponível";
 *   2. corpo lido em pedaços, parando em 64 KB: 413;
 *   3. assinatura (auxiliar único, tolerância de 5 min): fora, 401;
 *   4. corpo fora do formato: 400;
 *   5. número fora do Brasil (55 + DDD válido): mensagem, nada enviado (custo);
 *      e número que a conta já tem: login por SMS, desligado de propósito;
 *   6. chave da SMS Dev ausente: "SMS indisponível";
 *   7. reserva da entrega no banco (decisão do orquestrador): já enviada com
 *      sucesso, 200 sem reenviar; enviando agora, 503 com Retry-After (nunca
 *      dois SMS ao mesmo tempo); nova ou que falhou antes, segue; banco fora,
 *      "SMS indisponível" (nunca sucesso sem SMS);
 *      Antes de contar, o banco diz se recusaria a troca (20261124003572): o Auth
 *      só pergunta ao gatilho DEPOIS deste envio, e a recusa desfaz a espera de
 *      60 s dele. Sem isso, um pedido recusado em laço gastaria o limite da
 *      pessoa. Conta que não pede liberação segue como sempre;
 *   8. limites (R108 e teto de custo), no banco (rate_limit_check, falha
 *      fechada), antes do provedor: por conta, por número, por conta por dia,
 *      por IP de quem pediu e um teto global por hora e por dia (o cadastro
 *      cria conta e número novos a cada pedido; só o IP e o teto seguram);
 *      passou: "Muitas tentativas", com o tempo que falta (a reserva fica como
 *      falha, para não prender);
 *   9. envio: OK, 200 `{}` e a entrega fica como enviada; recusa CONFIRMADA
 *      (HTTP 4xx ou situação ERRO), "SMS indisponível" e a entrega fica como
 *      falha; resultado INCERTO (prazo, rede, 5xx, resposta ilegível: o SMS pode
 *      ter saído), "SMS indisponível" e a entrega fica "incerto", que nunca é
 *      reservada de novo (o Auth só repete o mesmo corpo em 5 s; um pedido novo
 *      tem código novo, logo é outra entrega). Uma repetição de entrega incerta
 *      recebe "SMS indisponível" sem envio.
 * Corpo lento (pedaço que não chega dentro do orçamento): 408. Gravar o
 * desfecho também cabe no orçamento (o envio deixa tempo para isso).
 *
 * Registro (R107): só o motivo, o tipo do SMS e os 4 últimos dígitos. Nunca o
 * código, o número inteiro, a chave, o corpo, o IP ou o id da conta. No banco,
 * conta, número, IP e entrega entram só como resumo SHA-256 com prefixo fixo:
 * estável na troca do segredo do hook (a troca não zera limites nem esquece
 * entregas). Quem lê o banco já lê o telefone em auth.users; o resumo só evita
 * espalhar o número por extenso em mais uma tabela.
 */
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { soDigitos, telefoneNacional } from "@/lib/comum/phone";
import { checkRateLimit, type RateLimitResult } from "@/lib/infra/rate-limit.server";
import { conferirAssinaturaStandardWebhooks } from "@/lib/seguranca/assinatura.server";
import { enviarSmsDev, PRAZO_SMSDEV_MS, type ResultadoSmsDev } from "@/lib/sms/smsdev.server";

import {
  MENSAGEM_SMS_FORA_DO_BRASIL,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_JA_PEDIDO,
  MENSAGEM_SMS_TENTE_DE_NOVO,
  mensagemDeEspera,
} from "@/lib/sms/mensagens";

/** Mensagens que o Auth repassa à tela; a tela "Trocar telefone" mostra as mesmas frases. */
export { MENSAGEM_SMS_FORA_DO_BRASIL, MENSAGEM_SMS_INDISPONIVEL };

/** Limites do R108 e o teto de custo. */
export const LIMITES_SMS = {
  porConta: { limite: 3, janelaS: 600 },
  porNumero: { limite: 3, janelaS: 600 },
  porContaDia: { limite: 10, janelaS: 86_400 },
  porIp: { limite: 5, janelaS: 600 },
  porIpDia: { limite: 20, janelaS: 86_400 },
  globalHora: { limite: 120, janelaS: 3600 },
  globalDia: { limite: 600, janelaS: 86_400 },
} as const;

/** Orçamento do hook inteiro: o Auth desiste em 5 s. */
export const ORCAMENTO_MS = 4500;
/** Abaixo disto o SMS não começa (o Auth desistiria no meio do envio). */
export const MINIMO_PARA_ENVIAR_MS = 1500;
/** Tempo guardado depois do envio para gravar o desfecho e responder ao Auth. */
export const RESERVA_PARA_CONCLUIR_MS = 800;

/** Resumo guardado no banco: SHA-256 com prefixo fixo, estável na troca do segredo. */
export function resumoEstavel(valor: string): string {
  return createHash("sha256").update(`brizu:auth-sms:${valor}`, "utf8").digest("hex");
}

const TAMANHO_MAXIMO_CORPO = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Texto do SMS: sem acento de propósito (alfabeto GSM, 1 crédito por mensagem). */
export function textoDoSms(codigo: string): string {
  return `Brizu - seu PIN: ${codigo}. Vale por poucos minutos. Nunca repasse este PIN.`;
}

type ReservaDaEntrega = "reservado" | "ja_enviado" | "em_andamento" | "incerto";
/** Desfecho gravado: enviado, falha confirmada ou incerto (o SMS pode ter saído). */
type DesfechoDaEntrega = "enviado" | "falhou" | "incerto";

const RESERVAS: readonly string[] = ["reservado", "ja_enviado", "em_andamento", "incerto"];

/** Estado das entregas (migração 20261124002640); injetável nos testes. */
type EntregasSms = {
  reservar: (entrega: string, sinal: AbortSignal) => Promise<ReservaDaEntrega>;
  concluir: (entrega: string, desfecho: DesfechoDaEntrega, sinal: AbortSignal) => Promise<void>;
};

const entregasNoBanco: EntregasSms = {
  async reservar(entrega, sinal) {
    const { data, error } = await supabaseAdmin
      .rpc("brizu_auth_sms_reservar", { _entrega: entrega })
      .abortSignal(sinal);
    if (error || typeof data !== "string" || !RESERVAS.includes(data)) {
      throw new Error("reserva da entrega falhou");
    }
    return data as ReservaDaEntrega;
  },
  async concluir(entrega, desfecho, sinal) {
    const { error } = await supabaseAdmin
      .rpc("brizu_auth_sms_concluir", { _entrega: entrega, _resultado: desfecho })
      .abortSignal(sinal);
    if (error) throw new Error("conclusão da entrega falhou");
  },
};

type VezDoSms = "livre" | "pode" | "ja_enviado" | "sem_liberacao";
const VEZES: readonly string[] = ["livre", "pode", "ja_enviado", "sem_liberacao"];

/** O banco recusaria esta troca? O número vai como o Auth o mandou: é assim que a liberação o guarda. */
async function vezNoBanco(conta: string, numero: string, sinal: AbortSignal): Promise<VezDoSms> {
  const { data, error } = await supabaseAdmin
    .rpc("brizu_sms_da_troca", { _usuario: conta, _numero: numero })
    .abortSignal(sinal);
  if (error || !VEZES.includes(data ?? "")) throw new Error("a pergunta da troca falhou");
  return data as VezDoSms;
}

type DependenciasHookSms = {
  fetch?: typeof fetch;
  /** Hora usada na conferência da assinatura. */
  agoraMs?: number;
  /** Relógio do orçamento (testes simulam banco lento). */
  relogio?: () => number;
  limitar?: (
    chave: string,
    limite: number,
    janelaS: number,
    sinal?: AbortSignal,
  ) => Promise<RateLimitResult>;
  entregas?: EntregasSms;
  vez?: typeof vezNoBanco;
};

type Corpo = {
  userId: string;
  otp: string;
  destino: string;
  /** o número que a conta JÁ tem, só dígitos; vazio na conta sem telefone */
  telefoneDaConta: string;
  tipo: string;
  ip: string | null;
};

/** Erro que o Auth repassa à tela: 200 com o corpo de erro do hook. */
function erroParaATela(httpCode: number, mensagem: string): Response {
  return Response.json({ error: { http_code: httpCode, message: mensagem } }, { status: 200 });
}

/** Recusa do próprio pedido (só um atacante ou um defeito vê). */
function recusa(status: number): Response {
  return Response.json({ error: { http_code: status, message: "pedido recusado" } }, { status });
}

/**
 * Lê o corpo em pedaços e para assim que passa do máximo (sem Content-Length,
 * como no envio em pedaços, o corpo inteiro nunca fica na memória). UTF-8
 * inválido devolve "invalido". Conta bytes, não caracteres.
 */
async function lerCorpoLimitado(
  request: Request,
  restante: () => number,
): Promise<string | "grande" | "invalido" | "lento"> {
  const declarado = Number(request.headers.get("content-length") ?? "0");
  if (declarado > TAMANHO_MAXIMO_CORPO) return "grande";
  if (!request.body) return "";
  const leitor = request.body.getReader();
  const pedacos: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    // cada pedaço dentro do orçamento: quem manda o corpo devagar não prende o servidor
    let cronometro: ReturnType<typeof setTimeout> | undefined;
    const esgotou = new Promise<"lento">((fim) => {
      cronometro = setTimeout(() => fim("lento"), Math.max(0, restante()));
    });
    let lido: ReadableStreamReadResult<Uint8Array> | "lento";
    try {
      lido = await Promise.race([leitor.read(), esgotou]).finally(() => clearTimeout(cronometro));
    } catch {
      // conexão cortada no meio do corpo: pedido inválido, não erro do servidor
      await leitor.cancel().catch(() => undefined);
      return "invalido";
    }
    if (lido === "lento") {
      await leitor.cancel().catch(() => undefined);
      return "lento";
    }
    const { done, value } = lido;
    if (done) break;
    total += value.byteLength;
    if (total > TAMANHO_MAXIMO_CORPO) {
      await leitor.cancel().catch(() => undefined);
      return "grande";
    }
    pedacos.push(value);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pedacos));
  } catch {
    return "invalido";
  }
}

function lerCorpo(texto: string): Corpo | null {
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    return null;
  }
  if (typeof bruto !== "object" || bruto === null) return null;
  const { user, sms, metadata } = bruto as {
    user?: { id?: unknown; phone?: unknown };
    sms?: Record<string, unknown>;
    metadata?: { ip_address?: unknown };
  };
  const userId = user?.id;
  // o Auth sempre manda o campo (vazio na conta sem telefone); ausente, não dá para saber se é login: recusa
  const telefoneDaConta = user?.phone === null ? "" : user?.phone;
  const otp = sms?.otp;
  const phone = sms?.phone;
  const tipo = sms?.sms_type;
  const ip = metadata?.ip_address;
  if (typeof userId !== "string" || !UUID.test(userId)) return null;
  if (typeof telefoneDaConta !== "string") return null;
  if (typeof otp !== "string" || !/^\d{4,10}$/.test(otp)) return null;
  if (typeof phone !== "string" || !/^\+?\d{8,15}$/.test(phone)) return null;
  return {
    userId: userId.toLowerCase(),
    otp,
    destino: soDigitos(phone),
    telefoneDaConta: soDigitos(telefoneDaConta),
    tipo: typeof tipo === "string" && /^[a-z_]{1,30}$/.test(tipo) ? tipo : "desconhecido",
    ip: typeof ip === "string" && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip.toLowerCase() : null,
  };
}

/** 55 + DDD + número do Brasil válido, ou null (estrangeiro nunca vira DDD). */
function destinoDoBrasil(digitos: string): string | null {
  if (!/^55\d{10,11}$/.test(digitos)) return null;
  const nacional = telefoneNacional(`+${digitos}`);
  return nacional ? `55${nacional}` : null;
}

function registrar(motivo: string, tipo: string, destino?: string) {
  logger.warn("[auth-sms] SMS não enviado", {
    motivo,
    tipo,
    final: destino ? destino.slice(-4) : undefined,
  });
}

export async function tratarHookSms(
  request: Request,
  deps: DependenciasHookSms = {},
): Promise<Response> {
  const relogio = deps.relogio ?? Date.now;
  const fim = relogio() + ORCAMENTO_MS;
  const restante = () => fim - relogio();
  const sinal = () => AbortSignal.timeout(Math.max(1, restante()));

  const segredo = lerAmbiente("SUPABASE_SEND_SMS_HOOK_SECRET");
  if (!segredo) {
    registrar("sem_segredo_do_hook", "-");
    return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
  }

  const texto = await lerCorpoLimitado(request, restante);
  if (texto === "grande") return recusa(413);
  if (texto === "lento") return recusa(408);
  if (texto === "invalido") return recusa(400);

  const assinatura = conferirAssinaturaStandardWebhooks(
    texto,
    {
      id: request.headers.get("webhook-id"),
      timestamp: request.headers.get("webhook-timestamp"),
      assinatura: request.headers.get("webhook-signature"),
    },
    segredo,
    deps.agoraMs,
  );
  if (assinatura === "sem_segredo") {
    registrar("segredo_do_hook_invalido", "-");
    return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
  }
  if (assinatura !== "ok") return recusa(401);

  const corpo = lerCorpo(texto);
  if (!corpo) return recusa(400);

  const destino = destinoDoBrasil(corpo.destino);
  if (!destino) {
    registrar("numero_fora_do_brasil", corpo.tipo, corpo.destino);
    return erroParaATela(422, MENSAGEM_SMS_FORA_DO_BRASIL);
  }

  // O app só usa SMS para trocar de telefone, e aí o número é outro. Código para o número que a conta já tem é login ou
  // cadastro por SMS, pedido direto ao Auth: quem herdou o número entraria na conta da pessoa anterior (3377). O tipo não
  // decide: o Auth não preenche `sms_type` (v2.197)
  if (corpo.telefoneDaConta === corpo.destino) {
    registrar("login_por_sms_desligado", corpo.tipo, destino);
    return erroParaATela(403, MENSAGEM_SMS_INDISPONIVEL);
  }

  const chave = lerAmbiente("SMSDEV_API_KEY");
  if (!chave) {
    registrar("sem_chave_smsdev", corpo.tipo, destino);
    return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
  }

  const resumo = resumoEstavel;

  // a mesma entrega = o mesmo corpo assinado (o Auth troca o webhook-id a cada
  // tentativa, mas manda o mesmo corpo, com metadata.uuid e o mesmo código)
  const entregas = deps.entregas ?? entregasNoBanco;
  const entrega = resumo(`entrega:${texto}`);
  let reserva: ReservaDaEntrega;
  try {
    reserva = await entregas.reservar(entrega, sinal());
  } catch {
    registrar("reserva_falhou", corpo.tipo, destino);
    return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
  }
  if (reserva === "ja_enviado") {
    registrar("entrega_ja_enviada", corpo.tipo, destino);
    return Response.json({}, { status: 200 });
  }
  if (reserva === "em_andamento") {
    registrar("entrega_em_andamento", corpo.tipo, destino);
    return Response.json(
      { error: { http_code: 503, message: MENSAGEM_SMS_INDISPONIVEL } },
      { status: 503, headers: { "Retry-After": "1" } },
    );
  }
  if (reserva === "incerto") {
    // a primeira tentativa pode ter mandado o SMS: nunca reenvia esta entrega
    registrar("entrega_incerta", corpo.tipo, destino);
    return erroParaATela(502, MENSAGEM_SMS_INDISPONIVEL);
  }

  // daqui em diante a reserva é desta chamada. Gravar o desfecho também cabe no
  // orçamento: sem tempo, a reserva fica "enviando" e vence sozinha em 15 s.
  const concluir = async (desfecho: DesfechoDaEntrega) => {
    if (restante() <= 50) {
      registrar("conclusao_sem_tempo", corpo.tipo, destino);
      return;
    }
    try {
      await entregas.concluir(entrega, desfecho, sinal());
    } catch {
      registrar(`conclusao_${desfecho}_falhou`, corpo.tipo, destino);
    }
  };
  // falha confirmada antes do envio (ou recusa do provedor): libera a repetição
  const fecharComoFalha = async (motivo: string) => {
    registrar(motivo, corpo.tipo, destino);
    await concluir("falhou");
  };

  let vez: VezDoSms;
  try {
    vez = await (deps.vez ?? vezNoBanco)(corpo.userId, corpo.destino, sinal());
  } catch {
    await fecharComoFalha("pergunta_da_troca_falhou");
    return erroParaATela(503, MENSAGEM_SMS_TENTE_DE_NOVO);
  }
  if (vez === "ja_enviado") {
    await fecharComoFalha("codigo_ja_pedido");
    return erroParaATela(409, MENSAGEM_SMS_JA_PEDIDO);
  }
  if (vez === "sem_liberacao") {
    await fecharComoFalha("troca_sem_liberacao");
    return erroParaATela(403, MENSAGEM_SMS_TENTE_DE_NOVO);
  }

  const limitar = deps.limitar ?? checkRateLimit;
  const conta = resumo(`conta:${corpo.userId}`);
  const limites: Array<[string, { limite: number; janelaS: number }]> = [
    [`auth-sms:conta:${conta}`, LIMITES_SMS.porConta],
    [`auth-sms:numero:${resumo(`numero:${destino}`)}`, LIMITES_SMS.porNumero],
    [`auth-sms:conta-dia:${conta}`, LIMITES_SMS.porContaDia],
  ];
  {
    // sem IP no pedido, todos caem num balde só (falha fechada)
    const ip = corpo.ip ? resumo(`ip:${corpo.ip}`) : "sem-ip";
    limites.push(
      [`auth-sms:ip:${ip}`, LIMITES_SMS.porIp],
      [`auth-sms:ip-dia:${ip}`, LIMITES_SMS.porIpDia],
    );
  }
  // os tetos globais por último: só contam pedidos que passaram nos outros
  limites.push(
    ["auth-sms:global-hora", LIMITES_SMS.globalHora],
    ["auth-sms:global-dia", LIMITES_SMS.globalDia],
  );
  for (const [chaveDoLimite, { limite, janelaS }] of limites) {
    if (restante() <= 0) {
      await fecharComoFalha("sem_tempo_nos_limites");
      return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
    }
    let r: RateLimitResult;
    try {
      r = await limitar(chaveDoLimite, limite, janelaS, sinal());
    } catch {
      await fecharComoFalha("limite_indisponivel");
      return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
    }
    if (!r.allowed) {
      await fecharComoFalha("limite");
      return erroParaATela(429, mensagemDeEspera(r.retryAfter));
    }
  }

  if (restante() < MINIMO_PARA_ENVIAR_MS) {
    await fecharComoFalha("sem_tempo_para_enviar");
    return erroParaATela(503, MENSAGEM_SMS_INDISPONIVEL);
  }
  const envio: ResultadoSmsDev = await enviarSmsDev({
    chave,
    numero: destino,
    mensagem: textoDoSms(corpo.otp),
    fetch: deps.fetch,
    // sobra tempo para gravar o desfecho e para a resposta chegar ao Auth
    prazoMs: Math.min(PRAZO_SMSDEV_MS, restante() - RESERVA_PARA_CONCLUIR_MS),
  });
  if (!envio.ok) {
    if (envio.incerto) {
      // pode ter saído (prazo, rede, 5xx, resposta ilegível): grava "incerto",
      // que nunca é reservado de novo (sem SMS duplicado)
      registrar(`smsdev_${envio.motivo}_incerto`, corpo.tipo, destino);
      await concluir("incerto");
    } else {
      await fecharComoFalha(`smsdev_${envio.motivo}`);
    }
    return erroParaATela(502, MENSAGEM_SMS_INDISPONIVEL);
  }
  await concluir("enviado");
  logger.info("[auth-sms] SMS enviado", { tipo: corpo.tipo, final: destino.slice(-4) });
  return Response.json({}, { status: 200 });
}
