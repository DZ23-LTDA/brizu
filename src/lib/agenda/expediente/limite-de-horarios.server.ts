/**
 * Limite de pedidos da consulta pública de horários (server-only). Ela não pede
 * login e faz várias leituras com service role por chamada, então sem limite um
 * robô gera custo à vontade.
 *
 * O limite é PROTEÇÃO, não autorização: se o contador não responder, a consulta
 * segue (falha aberta) e fica um erro no log. Fechar derrubaria o agendamento de
 * todas as lojas por um defeito do contador.
 *
 * Os tetos são folgados de propósito: cada data aberta faz uma chamada por
 * profissional, mais as adiantadas, e a rede móvel põe muitos clientes atrás do
 * mesmo IP. Não há teto global por loja: daria a um robô o poder de tirar uma
 * loja do ar.
 */
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp } from "@/lib/infra/rate-limit.server";

const JANELA_S = 300;
/** Quanto esperar pelo contador antes de seguir sem ele. */
const ESPERA_DO_CONTADOR_MS = 1500;
/** Por IP em uma loja: 2 consultas por segundo, sustentadas. */
export const TETO_POR_LOJA = 600;
/** Por IP somando todas as lojas: segura quem alterna lojas (ou inventa ids). */
export const TETO_POR_IP = 1800;
/**
 * Sem IP (proxy mal configurado) todos dividem UM balde: se ele levasse o id da
 * loja, bastaria inventar ids para abrir baldes novos sem teto.
 */
export const TETO_SEM_IP = 3000;

/**
 * Quem já passou do teto, até a janela acabar, guardado neste processo: o próximo
 * pedido é recusado sem ir ao banco (nem contador, nem leituras da loja).
 */
const barrados = new Map<string, number>();
export const MAXIMO_DE_BARRADOS = 10_000;

/**
 * Cheio, sai o mais antigo, sem varrer o mapa: a consulta é pública, e uma
 * varredura por pedido barrado viraria arma. Quem sai continua sendo recusado
 * pelo contador no banco.
 */
function lembrarBarrado(chave: string, ate: number): void {
  barrados.delete(chave);
  if (barrados.size >= MAXIMO_DE_BARRADOS) barrados.delete(barrados.keys().next().value!);
  barrados.set(chave, ate);
}

/**
 * O dono de um endereço IPv6 costuma ter um /64 inteiro e trocar de endereço de
 * graça, então o balde é do /64. IPv4 (inclusive escrito como ::ffff:a.b.c.d)
 * fica inteiro.
 */
export function redeDoIp(ip: string): string {
  const puro = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$|%.*$/g, "");
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(puro);
  if (v4) return v4[1]!;
  if (!puro.includes(":")) return puro;
  const [antes = "", depois] = puro.split("::");
  const inicio = antes ? antes.split(":") : [];
  const fim = depois ? depois.split(":") : [];
  const zeros =
    depois === undefined ? [] : Array(Math.max(0, 8 - inicio.length - fim.length)).fill("0");
  const grupos = [...inicio, ...zeros, ...fim].slice(0, 4);
  return `${grupos.map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** `false` = passou do teto. Contador fora do ar, lento ou com defeito devolve `true`. */
export async function liberadoPeloLimite(shopId: string): Promise<boolean> {
  try {
    return await contar(shopId);
  } catch {
    logger.error("[horarios] contador do limite indisponível; consulta liberada");
    return true;
  }
}

/** Já barrado nesta janela? Responde sem tocar no banco. */
export async function jaBarrado(shopId: string): Promise<boolean> {
  try {
    const { baldes } = await baldesDoPedido(shopId);
    return baldes.some((b) => (barrados.get(b.chave) ?? 0) > Date.now());
  } catch {
    return false;
  }
}

async function baldesDoPedido(shopId: string) {
  const { getRequest } = await import("@tanstack/react-start/server");
  const ip = getClientIp(getRequest());
  // o mesmo uuid escrito com maiúsculas não pode abrir outro balde
  const loja = shopId.toLowerCase();
  const rede = redeDoIp(ip);
  // cabeçalho vazio também é "sem IP": senão a loja inteira dividiria um balde
  const semIp = !rede || ip === "unknown";
  const baldes = semIp
    ? [{ chave: "horarios:ip-desconhecido", teto: TETO_SEM_IP }]
    : [
        { chave: `horarios:${loja}:${rede}`, teto: TETO_POR_LOJA },
        { chave: `horarios:${rede}`, teto: TETO_POR_IP },
      ];
  return { baldes, loja, semIp };
}

async function contar(shopId: string): Promise<boolean> {
  const { baldes, loja, semIp } = await baldesDoPedido(shopId);
  const prazo = AbortSignal.timeout(ESPERA_DO_CONTADOR_MS);
  const respostas = await Promise.all(
    baldes.map((b) => checkRateLimit(b.chave, b.teto, JANELA_S, prazo)),
  );
  // contagem zero é a marca de erro do checkRateLimit (banco fora, RPC ou prazo).
  // Mensagem fixa, para dar para contar; sem IP
  if (respostas.some((r) => r.count === 0)) {
    logger.error("[horarios] contador do limite indisponível; consulta liberada");
  }
  // um aviso por janela: sem IP o limite não separa ninguém, é o proxy a conferir
  if (semIp && respostas[0]!.count === 1) {
    logger.warn("[horarios] pedido sem IP do cliente; conferir o proxy");
  }
  let liberado = true;
  baldes.forEach((b, i) => {
    const r = respostas[i]!;
    if (r.allowed || r.count === 0) return;
    liberado = false;
    lembrarBarrado(b.chave, Date.now() + Math.min(r.retryAfter, JANELA_S) * 1000);
  });
  // só o primeiro excesso de cada janela vai para o log: um robô não o inunda
  if (respostas.some((r, i) => !r.allowed && r.count === baldes[i]!.teto + 1)) {
    logger.warn("[horarios] limite de pedidos atingido", { shopId: loja });
  }
  return liberado;
}
