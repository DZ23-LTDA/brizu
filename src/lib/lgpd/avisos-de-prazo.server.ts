/**
 * Avisos de prazo dos Pedidos LGPD (migração 20261124003507): por e-mail e no aparelho, para quem pode responder.
 * O banco decide quem recebe e quando, das 9h às 21h no fuso do estabelecimento, e entrega um aviso por vez; aqui só se
 * envia. O que não sai por nenhum canal volta sozinho depois de uma espera. Nenhum texto leva dado de quem pediu.
 */
import { formatDateLocal, fusoValido } from "@/lib/comum/datetime";
import { origemDoSite } from "@/lib/config/publico";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

type Rpc = (
  fn: string,
  args?: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

type Aviso = {
  id: string;
  reserva: string;
  user_id: string;
  email: string | null;
  /** 0 chegou; 1 faltam 5 dias ou menos; 2 em diante, vencido */
  marco: number;
  prazo_em: string;
  loja: string;
  fuso: string;
  loja_id: string;
};

export type ResultadoDosAvisos = { entregues: number; sem_entrega: number; falhou: boolean };

/** Avisos por rodada: a rotina volta em 10 minutos. */
const POR_RODADA = 20;
const CHEGOU = 0;
const VENCEU = 2;
const paginaDosPedidos = (shopId: string) => linkParaATelaDaLoja(shopId, "pedidos-lgpd");
const DIA_MS = 24 * 3600 * 1000;

/** Meia-noite (UTC) do dia do calendário no fuso do estabelecimento. */
function diaCivil(instante: Date, fuso: string): number {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instante);
  const n = (tipo: string) => Number(partes.find((p) => p.type === tipo)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"));
}

/** Datas e dias que faltam contam no calendário do estabelecimento, não no de Brasília. */
export function textoDoAviso(
  aviso: Pick<Aviso, "marco" | "prazo_em" | "loja" | "fuso">,
  agora: Date,
): { titulo: string; mensagem: string } {
  const fuso = fusoValido(aviso.fuso);
  const prazo = new Date(aviso.prazo_em);
  const dia = formatDateLocal(prazo, fuso).slice(0, 5);
  // o nome pode terminar em ponto ("Salão S.A.")
  const loja = aviso.loja.replace(/\s+/g, " ").trim().replace(/\.+$/, "");
  const fim = loja ? ` Estabelecimento: ${loja}.` : "";
  if (aviso.marco === CHEGOU)
    return {
      titulo: "Um cliente fez um pedido sobre os dados dele",
      mensagem: `Responda até ${dia} em Pedidos LGPD.${fim}`,
    };
  if (aviso.marco >= VENCEU)
    return {
      titulo: "O prazo de um pedido de cliente venceu",
      mensagem: `O pedido esperava resposta até ${dia}. Responda em Pedidos LGPD.${fim}`,
    };
  const faltam = Math.round((diaCivil(prazo, fuso) - diaCivil(agora, fuso)) / DIA_MS);
  return {
    titulo:
      faltam <= 0
        ? "Vence hoje o prazo para responder a um cliente"
        : `${faltam === 1 ? "Falta 1 dia" : `Faltam ${faltam} dias`} para responder a um cliente`,
    mensagem: `O pedido sobre os dados dele vence em ${dia}. Responda em Pedidos LGPD.${fim}`,
  };
}

function lerAviso(data: unknown): Aviso | null {
  if (!Array.isArray(data)) throw new Error("aviso_fora_do_formato");
  if (data.length === 0) return null;
  const a = data[0] as Partial<Aviso> | null;
  if (
    typeof a?.id !== "string" ||
    typeof a.reserva !== "string" ||
    typeof a.user_id !== "string" ||
    typeof a.marco !== "number" ||
    typeof a.loja !== "string" ||
    typeof a.fuso !== "string" ||
    typeof a.loja_id !== "string" ||
    typeof a.prazo_em !== "string" ||
    Number.isNaN(Date.parse(a.prazo_em))
  )
    throw new Error("aviso_fora_do_formato");
  return { ...(a as Aviso), email: typeof a.email === "string" ? a.email : null };
}

async function porEmail(aviso: Aviso, email: string, agora: Date): Promise<boolean> {
  const { titulo, mensagem } = textoDoAviso(aviso, agora);
  const link = `${origemDoSite()}${paginaDosPedidos(aviso.loja_id)}`;
  const { sendEmail } = await import("@/lib/email/send.server");
  const envio = await sendEmail({
    to: email,
    subject: titulo,
    html: layoutDoEmail({
      titulo,
      corpo: `<p>${escapeHtml(mensagem)}</p>\n    ${blocoDeLink(link, "Pedidos LGPD")}`,
    }),
    text: [titulo, mensagem, linhaDeLinkEmTexto(link, "Pedidos LGPD")].join("\n\n"),
    // a mesma tentativa repetida depois de uma queda não chega duas vezes
    chaveDeIdempotencia: `lgpd-aviso/${aviso.id}`,
  });
  // esta chave já saiu, com outro número de dias no título. O outro 409 (envio em andamento) não prova nada: tenta depois
  return envio.ok || envio.codigo === "invalid_idempotent_request";
}

async function noAparelho(aviso: Aviso, agora: Date): Promise<boolean> {
  const { titulo, mensagem } = textoDoAviso(aviso, agora);
  const { sendPushToUser } = await import("@/lib/infra/push.server");
  const push = await sendPushToUser(aviso.user_id, {
    title: titulo,
    body: mensagem,
    url: paginaDosPedidos(aviso.loja_id),
    // repetido, substitui o anterior no aparelho
    tag: `lgpd-aviso-${aviso.id}`,
  });
  return push.sent > 0;
}

/** Um canal fora do ar não impede o outro. */
async function tentar(canal: "email" | "push", enviar: () => Promise<boolean>): Promise<boolean> {
  try {
    return await enviar();
  } catch {
    logger.warn("[lgpd-avisos] canal falhou", { canal });
    return false;
  }
}

export async function enviarAvisosDePrazo(
  rpc: Rpc,
  agora = new Date(),
): Promise<ResultadoDosAvisos> {
  const r: ResultadoDosAvisos = { entregues: 0, sem_entrega: 0, falhou: false };
  try {
    for (let i = 0; i < POR_RODADA; i++) {
      const { data, error } = await rpc("lgpd_reservar_aviso_de_prazo");
      if (error) throw new Error("reserva_falhou");
      const aviso = lerAviso(data);
      if (!aviso) break;

      const { email } = aviso;
      const canais: string[] = [];
      if (email && (await tentar("email", () => porEmail(aviso, email, agora))))
        canais.push("email");
      if (await tentar("push", () => noAparelho(aviso, agora))) canais.push("push");
      if (canais.length === 0) {
        r.sem_entrega++;
        continue;
      }
      const registro = await rpc("lgpd_aviso_entregue", {
        _id: aviso.id,
        _reserva: aviso.reserva,
        _canais: canais,
      });
      if (registro.error) {
        // alerta, mas não segura os avisos dos outros
        r.falhou = true;
        logger.error("[lgpd-avisos] entrega não registrada");
        continue;
      }
      // false: o pedido ou a conta saiu no meio, e o registro caiu junto
      if (registro.data === true) r.entregues++;
    }
  } catch (e) {
    r.falhou = true;
    logger.error("[lgpd-avisos] rodada interrompida", {
      erro: resumoDoErro(e),
    });
  }
  return r;
}
