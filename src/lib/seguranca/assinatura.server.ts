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

/** HMAC-SHA256 de `dados` com `segredo`. */
export function hmacSha256(segredo: Valor, dados: Valor): Buffer {
  return createHmac("sha256", bytes(segredo)).update(bytes(dados)).digest();
}

/** HMAC-SHA256 em hexadecimal (formato da Meta e da Stripe). */
export function hmacSha256Hex(segredo: Valor, dados: Valor): string {
  return hmacSha256(segredo, dados).toString("hex");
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
export const JANELA_ASSINATURA_STRIPE_S = 300;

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
  const esperada = hmacSha256(segredo, `${t}.${corpo}`);
  const confere = assinaturas.some((v1) =>
    iguaisEmTempoConstante(Buffer.from(v1, "hex"), esperada),
  );
  return confere ? "ok" : "invalida";
}
