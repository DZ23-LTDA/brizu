/**
 * Assinaturas e segredos compartilhados: a única implementação do app.
 *
 * - Toda comparação de segredo, token ou assinatura passa por
 *   `iguaisEmTempoConstante` (crypto.timingSafeEqual). Comparar com `===`
 *   para no primeiro byte diferente e vaza o valor esperado pelo tempo da
 *   resposta.
 * - Tamanhos diferentes devolvem false sem lançar (o timingSafeEqual lança
 *   nesse caso). O tamanho de um HMAC é público; o de um segredo compartilhado
 *   não é o que protege o segredo.
 * - Valor vazio nunca confere: um segredo ausente na configuração não pode
 *   virar "qualquer pedido sem cabeçalho passa".
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

type Valor = string | Uint8Array;

function bytes(v: Valor): Buffer {
  return typeof v === "string" ? Buffer.from(v, "utf8") : Buffer.from(v);
}

/** Compara dois valores em tempo constante. Vazio ou tamanhos diferentes: false. */
export function iguaisEmTempoConstante(a: Valor, b: Valor): boolean {
  const ba = bytes(a);
  const bb = bytes(b);
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** HMAC-SHA256 de `dados` com `segredo`, em bytes (chaves derivadas, outros formatos). */
export function hmacSha256Bytes(segredo: Valor, dados: Valor): Buffer {
  return createHmac("sha256", bytes(segredo)).update(bytes(dados)).digest();
}

/** HMAC-SHA256 em hexadecimal (formato da Meta e da Stripe). */
export function hmacSha256Hex(segredo: Valor, dados: Valor): string {
  return hmacSha256Bytes(segredo, dados).toString("hex");
}

/** HMAC-SHA256 em base64url (tokens assinados do app). */
export function hmacSha256Base64Url(segredo: Valor, dados: Valor): string {
  return hmacSha256Bytes(segredo, dados).toString("base64url");
}

/**
 * Pseudônimo curto (32 caracteres hexadecimais) de um dado com um segredo do servidor: serve para
 * chaves de limite que não guardam o dado cru (o IP). Sem o segredo não há como voltar ao dado.
 */
export function pseudonimo(segredo: Valor, dados: Valor): string {
  return hmacSha256Hex(segredo, dados).slice(0, 32);
}

/** O mesmo, com o dia (UTC) junto: a chave do IP muda todo dia (`AAAA-MM-DD|ip`). */
export function pseudonimoDoIpPorDia(ip: string, agora: Date, segredo: Valor): string {
  return pseudonimo(segredo, `${agora.toISOString().slice(0, 10)}|${ip}`);
}

export type ResultadoSegredoDoPedido = "ok" | "sem_segredo" | "recusado";

export type OpcoesSegredoDoPedido = {
  /** Authorization sem o prefixo `Bearer ` também vale (o cabeçalho inteiro é o segredo). */
  aceitaSemBearer?: boolean;
  /** Espaços nas pontas do segredo configurado e do recebido não contam. */
  aparar?: boolean;
  /** Compara os resumos SHA-256 (tamanho fixo): o tempo não revela o tamanho do segredo. */
  ocultarTamanho?: boolean;
  /** Só com "x-api-key": sem ele, vale o `Authorization`, com ou sem "Bearer" (qualquer caixa). */
  senaoAuthorization?: boolean;
};

/**
 * Confere o segredo compartilhado de uma rotina ou gancho (cron, pg_net,
 * integrações internas). `cabecalho` é o nome do cabeçalho que carrega o
 * segredo. Em "authorization" o segredo vem depois do prefixo literal
 * `Bearer ` (um espaço). Por padrão a comparação é byte a byte, sem aparar
 * nada; as opções reproduzem o que cada rota já aceitava. Segredo configurado
 * vazio ou ausente devolve "sem_segredo" (a rota decide 401 ou 503, como já
 * fazia); qualquer outra divergência, "recusado".
 */
export function conferirSegredoDoPedido(
  request: Request,
  cabecalho: "authorization" | "x-cron-secret" | "x-diag-key" | "x-api-key" | "x-whatsapp-secret",
  segredo: string | undefined,
  opcoes: OpcoesSegredoDoPedido = {},
): ResultadoSegredoDoPedido {
  const apara = (v: string) => (opcoes.aparar ? v.trim() : v);
  const esperado = apara(segredo ?? "");
  if (!esperado) return "sem_segredo";
  const bruto = request.headers.get(cabecalho) ?? "";
  let recebido = bruto;
  if (cabecalho === "authorization") {
    if (bruto.startsWith("Bearer ")) recebido = bruto.slice("Bearer ".length);
    else recebido = opcoes.aceitaSemBearer ? bruto : "";
  }
  if (!recebido && opcoes.senaoAuthorization) {
    recebido = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  }
  recebido = apara(recebido);
  if (!recebido) return "recusado";
  if (opcoes.ocultarTamanho) {
    const resumo = (v: string) => createHash("sha256").update(v, "utf8").digest();
    return iguaisEmTempoConstante(resumo(recebido), resumo(esperado)) ? "ok" : "recusado";
  }
  return iguaisEmTempoConstante(recebido, esperado) ? "ok" : "recusado";
}

/** Janela da Stripe para o carimbo `t` do cabeçalho (5 minutos). */
const JANELA_ASSINATURA_STRIPE_S = 300;

export type ResultadoAssinaturaStripe = "ok" | "formato" | "expirada" | "invalida";

/**
 * Confere o cabeçalho `stripe-signature` (`t=<unix>,v1=<hex>[,v1=<hex>...]`):
 * HMAC-SHA256 de `${t}.${corpo}` com o segredo do webhook, `t` numérico e
 * dentro da janela, e qualquer uma das `v1` (a Stripe manda mais de uma
 * durante a troca do segredo), cada uma comparada em tempo constante.
 */
export function conferirAssinaturaStripe(
  corpo: string,
  cabecalho: string | null,
  segredo: string,
  agoraMs: number = Date.now(),
): ResultadoAssinaturaStripe {
  if (!cabecalho || !segredo) return "formato";
  let t: string | undefined;
  const assinaturas: string[] = [];
  for (const parte of cabecalho.split(",")) {
    const [chave, valor] = parte.split("=", 2);
    if (chave === "t") t = valor;
    if (chave === "v1" && valor) assinaturas.push(valor);
  }
  if (!t || assinaturas.length === 0) return "formato";
  const carimbo = Number(t);
  if (!Number.isFinite(carimbo)) return "formato";
  if (Math.abs(agoraMs / 1000 - carimbo) > JANELA_ASSINATURA_STRIPE_S) return "expirada";
  const esperada = hmacSha256Bytes(segredo, `${t}.${corpo}`);
  const confere = assinaturas.some((v1) =>
    iguaisEmTempoConstante(Buffer.from(v1, "hex"), esperada),
  );
  return confere ? "ok" : "invalida";
}

/** Tolerância do carimbo `webhook-timestamp` do Standard Webhooks (5 minutos, a da especificação). */
export const JANELA_STANDARD_WEBHOOKS_S = 300;

export type ResultadoStandardWebhooks = "ok" | "sem_segredo" | "formato" | "expirada" | "invalida";

export type CabecalhosStandardWebhooks = {
  id: string | null;
  timestamp: string | null;
  assinatura: string | null;
};

/**
 * Chaves de um segredo do Standard Webhooks. O Supabase escreve
 * `v1,whsec_<base64>`; mais de um segredo (troca de segredo) vem separado por
 * `|`. Só vale `whsec_` + base64 que decodifica para pelo menos 16 bytes: um
 * segredo malformado não vira "qualquer chave confere".
 */
function chavesStandardWebhooks(segredos: string): Buffer[] {
  const chaves: Buffer[] = [];
  for (const bruto of segredos.split("|")) {
    const s = bruto.trim().replace(/^v1,/, "");
    if (!s.startsWith("whsec_")) continue;
    const b64 = s.slice("whsec_".length);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) continue;
    const chave = Buffer.from(b64, "base64");
    if (chave.length >= 16) chaves.push(chave);
  }
  return chaves;
}

/**
 * Confere uma entrega no padrão Standard Webhooks (Send SMS Hook do Supabase
 * Auth): HMAC-SHA256 de `${id}.${timestamp}.${corpo cru}` com a chave do
 * segredo, em base64, comparada em tempo constante com cada `v1,<base64>` do
 * cabeçalho `webhook-signature` (separadas por espaço ou por ", "). O carimbo é numérico e
 * fica dentro da tolerância, para os dois lados (relógio adiantado também).
 * Segredo ausente ou sem nenhuma chave válida devolve "sem_segredo" (a rota
 * fecha, nunca deixa passar).
 */
export function conferirAssinaturaStandardWebhooks(
  corpo: string,
  cabecalhos: CabecalhosStandardWebhooks,
  segredos: string | undefined,
  agoraMs: number = Date.now(),
): ResultadoStandardWebhooks {
  const chaves = chavesStandardWebhooks(segredos ?? "");
  if (chaves.length === 0) return "sem_segredo";
  const { id, timestamp, assinatura } = cabecalhos;
  if (!id || !timestamp || !assinatura || !/^\d{1,12}$/.test(timestamp)) return "formato";
  // separadas por espaço (especificação) ou por ", " (como o Auth junta)
  const recebidas = assinatura
    .split(/,?\s+/)
    .filter((p) => p.startsWith("v1,"))
    .map((p) => Buffer.from(p.slice(3), "base64"))
    // HMAC-SHA256 tem 32 bytes: outro tamanho nem entra na comparação
    .filter((b) => b.length === 32);
  if (recebidas.length === 0) return "formato";
  if (Math.abs(agoraMs / 1000 - Number(timestamp)) > JANELA_STANDARD_WEBHOOKS_S) {
    return "expirada";
  }
  const conteudo = `${id}.${timestamp}.${corpo}`;
  const confere = chaves.some((chave) => {
    const esperada = hmacSha256Bytes(chave, conteudo);
    return recebidas.some((r) => iguaisEmTempoConstante(r, esperada));
  });
  return confere ? "ok" : "invalida";
}
