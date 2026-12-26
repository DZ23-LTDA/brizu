import { logger } from "@/lib/infra/logger";
import type { FinalidadeDoEnvio, OpcoesDeEnvio } from "./finalidade-do-envio";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { origemDoSite } from "@/lib/config/publico";
import {
  applyEvolutionStatusSnapshot,
  captureEvolutionStatusSnapshot,
  type PersistedEvolutionStatus,
} from "@/lib/atendimento/evolution-status-fence.server";
// SERVER-ONLY. Evolution API client.
// Docs: https://doc.evolution-api.com/
// Load via dynamic import inside server-function handlers.

/** Mantém qualquer mutação muito abaixo do lease server-side de 120s. */
export const EVOLUTION_MUTATION_TIMEOUT_MS = 15_000;

/** Envio de texto: prazo de cada tentativa e novas tentativas padrão. */
export const ENVIO_TEXTO_TIMEOUT_MS = 20_000;
export const ENVIO_TEXTO_NOVAS_TENTATIVAS = 2;
/** Envio de áudio (voz do WhatsApp): prazo de cada tentativa e novas tentativas padrão. */
export const ENVIO_AUDIO_TIMEOUT_MS = 30_000;
export const ENVIO_AUDIO_NOVAS_TENTATIVAS = 2;

/** Folga aleatória somada a cada espera entre tentativas (0 a 199 ms). */
const FOLGA_ALEATORIA_MS = 200;
/** Espera fixa antes da nova tentativa número `tentativa` (0, 1, ...): 400, 800, 1600, 2000 ms... */
function esperaAntesDaNovaTentativaMs(tentativa: number): number {
  return Math.min(2000, 400 * Math.pow(2, tentativa));
}

/**
 * Pior caso de um pedido à Evolution (request): todas as tentativas esgotam o
 * prazo e cada espera entre elas sai com a folga máxima. A reserva do envio da
 * Sofia (JANELA_DO_ENVIO_EM_ANDAMENTO_S) precisa ser maior que isso somado.
 */
export function piorCasoDoPedidoMs(timeoutMs: number, novasTentativas: number): number {
  let total = timeoutMs * (novasTentativas + 1);
  for (let tentativa = 0; tentativa < novasTentativas; tentativa++) {
    total += esperaAntesDaNovaTentativaMs(tentativa) + FOLGA_ALEATORIA_MS - 1;
  }
  return total;
}

/** O servidor tem a Evolution configurada (URL e chave)? Sem elas, nem tenta. */
export function evolutionConfigurada(): boolean {
  return Boolean(
    lerAmbiente("EVOLUTION_API_KEY")?.trim() && lerAmbiente("EVOLUTION_API_URL")?.trim(),
  );
}

/**
 * R50 lote 4a: o POST foi feito e certamente não saiu (motivoDaRecusa).
 * "send_error" segue sendo o incerto: pode ter saído.
 */
const ENVIO_RECUSADO = "envio_recusado";

export const EVOLUTION_NAO_CONFIGURADA = "WhatsApp (Evolution) não configurado neste servidor.";

function getConfig() {
  const apiKey = lerAmbiente("EVOLUTION_API_KEY")?.trim();
  const baseUrl = lerAmbiente("EVOLUTION_API_URL");
  if (!apiKey || !baseUrl) {
    throw new Error("EVOLUTION_API_URL e EVOLUTION_API_KEY devem estar configurados nos secrets.");
  }
  return { apiKey, baseUrl: baseUrl.replace(/\/$/, "") };
}

/** Por que a Evolution não enviou, quando é certo que nada saiu. */
export type MotivoDaRecusa =
  | "numero"
  | "arquivo"
  | "formato"
  | "acesso"
  | "instancia"
  | "passageiro";

/**
 * Um 400 da Evolution (v2.3.7) nem sempre é recusa: sendMessageWithTyping envia e só depois
 * grava no banco dela, e um erro em qualquer ponto vira 400 com o texto do erro. Só dois
 * formatos provam que nada saiu, porque nascem antes do envio: o número sem WhatsApp
 * (`message: [{ exists: false }]`) e o pedido fora do esquema (`message: [[...]]`).
 */
function recusaNoCorpo(corpo: string): "numero" | "formato" | null {
  let motivo: unknown;
  try {
    const lido = JSON.parse(corpo) as { response?: { message?: unknown } } | null;
    const lista = lido?.response?.message;
    motivo = Array.isArray(lista) ? lista[0] : null;
  } catch {
    return null;
  }
  if (Array.isArray(motivo)) return "formato";
  const semWhatsApp =
    typeof motivo === "object" &&
    motivo !== null &&
    (motivo as { exists?: unknown }).exists === false;
  return semWhatsApp ? "numero" : null;
}

export class EvolutionApiError extends Error {
  readonly recusa: "numero" | "formato" | null;
  constructor(
    public readonly status: number,
    public readonly path: string,
    detail: string,
  ) {
    super(`Evolution ${path} ${status}: ${detail.slice(0, 500)}`);
    this.name = "EvolutionApiError";
    this.recusa = status === 400 ? recusaNoCorpo(detail) : null;
  }
}

/**
 * Erros de rede em que a conexão nem chegou a abrir (recusada, nome que não
 * resolve, prazo de conexão do undici): o pedido certamente não chegou à
 * Evolution. UND_ERR_SOCKET e ECONNRESET (a conexão caiu depois de aberta)
 * ficam de fora: o pedido pode ter chegado.
 */
const REDE_SEM_CONEXAO = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function codigoDeRede(error: unknown): string | undefined {
  // o fetch do Node põe o código do socket em error.cause (às vezes mais fundo)
  let atual: unknown = error;
  for (let nivel = 0; nivel < 4 && atual && typeof atual === "object"; nivel++) {
    const codigo = (atual as { code?: unknown }).code;
    if (typeof codigo === "string") return codigo;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * R50 lote 4a: o envio certamente NÃO saiu? A Evolution não tem chave de
 * idempotência no sendText (o DTO só traz number, text, delay, quoted,
 * linkPreview e mentions): repetir um POST que pode ter saído duplica a
 * mensagem ao cliente. Certamente não saiu: a Evolution recusou o pedido (400
 * com a prova no corpo, 401, 403, 404, 413, 415), pediu para esperar (429) ou a
 * conexão nem abriu (recusada, DNS). Prazo estourado, conexão caída no meio
 * (ECONNRESET), 5xx, 408, os outros 4xx e qualquer outro erro são incertos
 * (null): a mensagem pode ter saído.
 */
function motivoDaRecusa(error: unknown): MotivoDaRecusa | null {
  if (envioPodeTentarDeNovo(error)) return "passageiro";
  if (!(error instanceof EvolutionApiError)) return null;
  const { status } = error;
  if (status === 400) return error.recusa;
  if (status === 401 || status === 403) return "acesso";
  if (status === 404) return "instancia";
  return status === 413 || status === 415 ? "arquivo" : null;
}

/** Pode tentar de novo um envio (POST que não se repete com segurança)? Só o 429 e a conexão que não abriu. */
function envioPodeTentarDeNovo(error: unknown): boolean {
  if (error instanceof EvolutionApiError) return error.status === 429;
  const codigo = codigoDeRede(error);
  return codigo !== undefined && REDE_SEM_CONEXAO.has(codigo);
}

export function isEvolutionInstanceMissing(error: unknown): boolean {
  return (
    error instanceof EvolutionApiError &&
    error.status === 404 &&
    /^\/instance\/(?:connectionState|connect|delete)\//.test(error.path)
  );
}

async function request<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    timeoutMs?: number;
    retries?: number;
    /**
     * Envio ao cliente (POST /message/*): repetir pode duplicar a mensagem.
     * Só tenta de novo o que certamente não saiu (envioPodeTentarDeNovo).
     */
    envio?: boolean;
  } = {},
): Promise<T> {
  const { apiKey, baseUrl } = getConfig();
  const retries = init.retries ?? 0;
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = init.timeoutMs ? setTimeout(() => controller.abort(), init.timeoutMs) : null;
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: init.method ?? "GET",
        headers: { "Content-Type": "application/json", apikey: apiKey },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        lastErr = new EvolutionApiError(res.status, path, text);
      } else {
        try {
          return JSON.parse(text) as T;
        } catch {
          return text as unknown as T;
        }
      }
    } catch (e) {
      // prazo estourado (AbortError) e erros de rede
      lastErr = e instanceof Error ? e : new Error(String(e));
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    // Pedido comum: tenta de novo o 5xx, 408, 429 e os erros de rede; um 4xx
    // é erro do pedido. Envio: só o que certamente não saiu.
    const deNovo = init.envio
      ? envioPodeTentarDeNovo(lastErr)
      : lastErr instanceof EvolutionApiError
        ? lastErr.status >= 500 || lastErr.status === 408 || lastErr.status === 429
        : true;
    if (!deNovo || attempt === retries) throw lastErr;
    // backoff exponencial com jitter: 400, 800, 1600, 2000ms (+ até 199 ms)
    const delay =
      esperaAntesDaNovaTentativaMs(attempt) + Math.floor(Math.random() * FOLGA_ALEATORIA_MS);
    await new Promise((r) => setTimeout(r, delay));
  }
  throw lastErr ?? new Error("Evolution request falhou sem causa identificada");
}

interface ConnectionState {
  instance?: { instanceName?: string; state?: string };
  state?: string;
}

interface QRCodeResponse {
  base64?: string;
  code?: string;
  pairingCode?: string;
  count?: number;
  qrcode?: QRCodeResponse;
}

export function getConnectionState(instance: string) {
  return request<ConnectionState>(`/instance/connectionState/${encodeURIComponent(instance)}`, {
    timeoutMs: 5000,
    retries: 1,
  });
}

export function connectInstance(instance: string) {
  // Evolution returns QR (base64 + code) or already-connected status
  return request<QRCodeResponse>(`/instance/connect/${encodeURIComponent(instance)}`, {
    timeoutMs: EVOLUTION_MUTATION_TIMEOUT_MS,
  });
}

export function logoutInstance(instance: string) {
  return request(`/instance/logout/${encodeURIComponent(instance)}`, {
    method: "DELETE",
    timeoutMs: EVOLUTION_MUTATION_TIMEOUT_MS,
  });
}

export function deleteInstance(instance: string) {
  return request(`/instance/delete/${encodeURIComponent(instance)}`, {
    method: "DELETE",
    timeoutMs: EVOLUTION_MUTATION_TIMEOUT_MS,
  });
}

export function createInstance(instance: string) {
  return request<QRCodeResponse>(`/instance/create`, {
    method: "POST",
    body: {
      instanceName: instance,
      qrcode: true,
      integration: "WHATSAPP-BAILEYS",
    },
    timeoutMs: EVOLUTION_MUTATION_TIMEOUT_MS,
  });
}

export function sendText(
  instance: string,
  to: string,
  text: string,
  options: { retries?: number } = {},
) {
  return request(`/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { number: to, text },
    timeoutMs: ENVIO_TEXTO_TIMEOUT_MS,
    retries: options.retries ?? ENVIO_TEXTO_NOVAS_TENTATIVAS,
    envio: true,
  });
}

/** Registra o webhook da instância para receber mensagens/conexão em tempo real.
 * `headers` é opcional: Evolution API v2 suporta `webhook.headers` (objeto plano),
 * usado para que cada POST do webhook chegue com `Authorization: Bearer <secret>`. */
export function setWebhook(
  instance: string,
  url: string,
  headers?: Record<string, string>,
  timeoutMs = EVOLUTION_MUTATION_TIMEOUT_MS,
) {
  return request(`/webhook/set/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: {
      webhook: {
        url,
        enabled: true,
        webhookByEvents: false,
        webhookBase64: false,
        events: [
          "MESSAGES_UPSERT",
          "MESSAGES_UPDATE",
          "MESSAGES_DELETE",
          "SEND_MESSAGE",
          "CONTACTS_UPSERT",
          "CONNECTION_UPDATE",
        ],
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      },
    },
    timeoutMs,
  });
}

/** Verifica se o webhook está configurado na instância. */
export function findWebhook(instance: string, timeoutMs = 5000) {
  return request<unknown>(`/webhook/find/${encodeURIComponent(instance)}`, { timeoutMs });
}

/** Lista contatos sincronizados pela Evolution para essa instância. */
export function findContacts(instance: string, timeoutMs = 8000) {
  return request<unknown>(`/chat/findContacts/${encodeURIComponent(instance)}`, {
    timeoutMs,
    method: "POST",
    body: { where: {} },
  });
}

/** Lista mensagens sincronizadas pela Evolution. Timeout curto para evitar travar a server fn. */
/** Mensagens por página (Evolution v2: page + offset = tamanho da página). */
export const MENSAGENS_POR_PAGINA = 500;

export function findMessages(instance: string, pagina = 1, timeoutMs = 18000) {
  return request<unknown>(`/chat/findMessages/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { where: {}, page: pagina, offset: MENSAGENS_POR_PAGINA, limit: MENSAGENS_POR_PAGINA },
    timeoutMs,
  });
}

/**
 * Base (esquema + host + porta) que a EVOLUTION usa para chamar o webhook.
 *
 * Sem `EVOLUTION_WEBHOOK_BASE_URL`, vale a origem do site (a mesma do pagamento,
 * da cobrança e da avaliação). A variável existe porque quem chama o webhook é o
 * servidor da Evolution, não o navegador: com os dois em contêineres, "localhost"
 * dentro da Evolution é ela mesma (ECONNREFUSED). No PC: http://host.docker.internal:3100.
 *
 * Só aceita http/https com host, sem caminho, consulta, fragmento nem credencial.
 * Valor inválido FALHA FECHADO (lança) em vez de cair na origem do site: apontar
 * o webhook para o lugar errado em silêncio é justamente o defeito que ela corrige.
 * A mensagem de erro não repete o valor (pode conter credencial).
 */
export function baseDoWebhookEvolution(): string {
  const bruto = lerAmbiente("EVOLUTION_WEBHOOK_BASE_URL")?.trim();
  if (!bruto) return origemDoSite();
  const invalida = new Error(
    "EVOLUTION_WEBHOOK_BASE_URL inválida: use só http(s)://host[:porta], sem caminho nem credencial (http só para host local ou da rede Docker).",
  );
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw invalida;
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    // "http://host/?" e "http://host/#" passam pelo URL com search/hash vazios
    /[?#]/.test(bruto) ||
    // http em claro só dentro da máquina/rede: o segredo vai no cabeçalho
    (url.protocol === "http:" && !hostSoDaRedeLocal(url.hostname))
  ) {
    throw invalida;
  }
  return url.origin;
}

/**
 * Host que não sai para a internet: loopback, host.docker.internal, IPv4
 * privado (10/8, 172.16/12, 192.168/16), nome .local/.internal ou nome de um
 * rótulo só (serviço de uma rede Docker, como "brizu-app-dev").
 */
function hostSoDaRedeLocal(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "host.docker.internal") return true;
  if (!h.includes(".")) return !h.includes(":");
  if (/\.(local|internal|localhost)$/.test(h)) return true;
  const ip = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Monta a URL do webhook para uma instância (base de `baseDoWebhookEvolution`). */
export function buildWebhookUrl(instance: string): string {
  return `${baseDoWebhookEvolution()}/api/public/evolution-webhook/${encodeURIComponent(instance)}`;
}

/**
 * Envia mensagem via instância de uma shop específica.
 * Garante isolamento multi-tenant: busca whatsapp_instance_name pelo shop_id.
 * Consulta o provider antes de cada envio. `whatsapp_status` é apenas cache de
 * UI e nunca autoriza entrega; o resultado vivo só é publicado/aceito se o CAS
 * de generation+binding ainda vencer e não houver lease mutável ativo.
 */
export async function sendTextForShop(
  shopId: string,
  to: string,
  text: string,
  options: OpcoesDeEnvio,
): Promise<{ sent: boolean; skipped?: string; recusa?: MotivoDaRecusa; externalId?: string }> {
  // portão da finalidade (F27-10): sem aceite vigente (oferta), sem quem pediu
  // para sair (avaliação) e sem finalidade, nada sai
  const { motivoDeBloqueio } = await import("./portao-do-envio.server");
  const bloqueio = await motivoDeBloqueio(shopId, options?.finalidade, to);
  if (bloqueio) return { sent: false, skipped: bloqueio };
  try {
    getConfig();
  } catch {
    return { sent: false, skipped: "provider_not_configured" };
  }
  const resolved = await getLiveShopInstance(shopId);
  if (!resolved.instance) return { sent: false, skipped: resolved.skipped };
  const pulo = options.antesDoPost ? await options.antesDoPost() : null;
  if (pulo) return { sent: false, skipped: pulo };
  try {
    const providerResponse = await sendText(
      resolved.instance,
      to,
      text,
      options.retries === undefined ? {} : { retries: options.retries },
    );
    const response = providerResponse as RespostaDoEnvio;
    const externalId = response.key?.id ?? response.message?.key?.id ?? response.id;
    // HTTP success alone does not confirm a message receipt. Keep this outcome
    // uncertain so jobs/outbox retain their claim instead of marking or retrying.
    if (typeof externalId !== "string" || !externalId.trim()) {
      return { sent: false, skipped: "send_error" };
    }
    return { sent: true, externalId };
  } catch (e) {
    // certamente não saiu: quem chamou pode tentar de novo. Fora isso, incerto
    logger.error("[evolution.sendTextForShop] provider request failed", { shopId });
    const recusa = motivoDaRecusa(e);
    return recusa
      ? { sent: false, skipped: ENVIO_RECUSADO, recusa }
      : { sent: false, skipped: "send_error" };
  }
}

/** Envia mídia (imagem/vídeo/documento) via Evolution. URL ou base64. */
function sendMedia(
  instance: string,
  to: string,
  opts: {
    mediatype: "image" | "video" | "document";
    media: string;
    fileName?: string;
    caption?: string;
    mimetype?: string;
  },
  options: { retries?: number } = {},
) {
  return request(`/message/sendMedia/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: {
      number: to,
      mediatype: opts.mediatype,
      media: opts.media,
      fileName: opts.fileName,
      caption: opts.caption,
      mimetype: opts.mimetype,
    },
    timeoutMs: 30000,
    retries: options.retries ?? 2,
    envio: true,
  });
}

/** Onde a Evolution devolve o identificador da mensagem enviada. */
type RespostaDoEnvio = {
  key?: { id?: string };
  message?: { key?: { id?: string } };
  id?: string;
};

/** Envia áudio WhatsApp (formato ptt/voice). URL ou base64. */
function sendWhatsAppAudio(
  instance: string,
  to: string,
  audio: string,
  options: { retries?: number } = {},
) {
  return request(`/message/sendWhatsAppAudio/${encodeURIComponent(instance)}`, {
    method: "POST",
    body: { number: to, audio },
    timeoutMs: ENVIO_AUDIO_TIMEOUT_MS,
    retries: options.retries ?? ENVIO_AUDIO_NOVAS_TENTATIVAS,
    envio: true,
  });
}

/**
 * Mídia da fila de saída: UMA tentativa (repetir o POST dentro da mesma
 * chamada duplicaria a mídia se a primeira tiver saído) e o id do provedor
 * como recibo. Sem id, o desfecho é incerto ("send_error"), como no texto.
 * Os motivos de antes do POST (sem provedor, sem instância, desconectado) vêm
 * da mesma conferência viva do texto.
 */
export async function sendMediaForShopNaFila(
  shopId: string,
  to: string,
  opts: (
    | { kind: "audio"; media: string }
    | {
        kind: "image" | "video" | "document";
        media: string;
        fileName: string;
        mimetype: string;
        caption?: string;
      }
  ) & { finalidade: FinalidadeDoEnvio },
): Promise<{ sent: boolean; skipped?: string; recusa?: MotivoDaRecusa; externalId?: string }> {
  // portão da finalidade (F27-10): áudio e mídia também
  const { motivoDeBloqueio } = await import("./portao-do-envio.server");
  const bloqueio = await motivoDeBloqueio(shopId, opts?.finalidade, to);
  if (bloqueio) return { sent: false, skipped: bloqueio };
  try {
    getConfig();
  } catch {
    return { sent: false, skipped: "provider_not_configured" };
  }
  // falha ao conferir a instância acontece ANTES do POST: nada saiu, então o
  // motivo é um dos que liberam a chave (não vira "entrega incerta")
  let resolved: Awaited<ReturnType<typeof getLiveShopInstance>>;
  try {
    resolved = await getLiveShopInstance(shopId);
  } catch {
    return { sent: false, skipped: "status_check_failed" };
  }
  if (!resolved.instance) return { sent: false, skipped: resolved.skipped };
  try {
    const providerResponse =
      opts.kind === "audio"
        ? await sendWhatsAppAudio(resolved.instance, to, opts.media, { retries: 0 })
        : await sendMedia(
            resolved.instance,
            to,
            {
              mediatype: opts.kind,
              media: opts.media,
              fileName: opts.fileName,
              mimetype: opts.mimetype,
              caption: opts.caption,
            },
            { retries: 0 },
          );
    const response = providerResponse as RespostaDoEnvio;
    const externalId = response?.key?.id ?? response?.message?.key?.id ?? response?.id;
    if (typeof externalId !== "string" || !externalId.trim()) {
      return { sent: false, skipped: "send_error" };
    }
    return { sent: true, externalId };
  } catch (e) {
    logger.error("[evolution.sendMediaForShopNaFila] provider request failed", { shopId });
    const recusa = motivoDaRecusa(e);
    return recusa
      ? { sent: false, skipped: ENVIO_RECUSADO, recusa }
      : { sent: false, skipped: "send_error" };
  }
}

async function getLiveShopInstance(
  shopId: string,
): Promise<{ instance: string | null; skipped: string }> {
  let snapshot;
  try {
    snapshot = await captureEvolutionStatusSnapshot(shopId);
  } catch (error) {
    logger.error("[evolution] status fence capture failed", error, { shopId });
    return { instance: null, skipped: "status_check_failed" };
  }
  if (!snapshot) return { instance: null, skipped: "shop_not_found" };
  if (!snapshot.instanceName) return { instance: null, skipped: "no_instance" };

  let state;
  try {
    state = await getConnectionState(snapshot.instanceName);
  } catch {
    // Indisponibilidade do provider não prova desconexão e não deve rebaixar o
    // cache. O envio falha fechado sem publicar estado inventado.
    return { instance: null, skipped: "provider_unreachable" };
  }
  const liveState = state?.instance?.state ?? state?.state;
  const persisted: PersistedEvolutionStatus =
    liveState === "open" ? "connected" : liveState === "connecting" ? "connecting" : "disconnected";
  let applied;
  try {
    applied = await applyEvolutionStatusSnapshot(shopId, snapshot, persisted);
  } catch (error) {
    logger.error("[evolution] status fence apply failed", error, { shopId });
    return { instance: null, skipped: "status_check_failed" };
  }
  if (!applied.applied) {
    return { instance: null, skipped: `status_superseded:${applied.reason ?? "unknown"}` };
  }
  if (liveState !== "open") return { instance: null, skipped: "not_connected" };
  return { instance: snapshot.instanceName, skipped: "" };
}

/**
 * O número do WhatsApp conectado por QR, olhado ao vivo (3448). null = desconectado; undefined = o provedor não respondeu.
 * A ficha da instância só é lida com a conexão aberta: fechada, ela guarda o número antigo.
 */
export async function numeroConectadoDaLoja(shopId: string): Promise<string | null | undefined> {
  try {
    const instancia = (await captureEvolutionStatusSnapshot(shopId))?.instanceName;
    if (!instancia) return null;
    const estado = await getConnectionState(instancia);
    if ((estado?.instance?.state ?? estado?.state) !== "open") return null;
    // a resposta traz também o token da instância: nada dela vai para o registro
    const lista = await request<Array<{ name?: string; ownerJid?: string | null }>>(
      `/instance/fetchInstances?instanceName=${encodeURIComponent(instancia)}`,
      { timeoutMs: 5000 },
    );
    const dona = Array.isArray(lista) ? lista.find((i) => i.name === instancia) : undefined;
    return dona?.ownerJid?.match(/^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/)?.[1];
  } catch (erro) {
    if (isEvolutionInstanceMissing(erro)) return null;
    logger.warn("[evolution] número conectado não lido", { shopId });
    return undefined;
  }
}

async function getShopInstance(shopId: string) {
  return (await getLiveShopInstance(shopId)).instance;
}

export async function sendMediaForShop(
  shopId: string,
  to: string,
  opts: {
    mediatype: "image" | "video" | "document";
    media: string;
    fileName?: string;
    caption?: string;
    mimetype?: string;
    finalidade: FinalidadeDoEnvio;
  },
): Promise<{ sent: boolean; skipped?: string }> {
  const { motivoDeBloqueio } = await import("./portao-do-envio.server");
  const bloqueio = await motivoDeBloqueio(shopId, opts?.finalidade, to);
  if (bloqueio) return { sent: false, skipped: bloqueio };
  const instance = await getShopInstance(shopId);
  if (!instance) return { sent: false, skipped: "not_connected" };
  try {
    const { finalidade: _finalidade, ...midia } = opts;
    void _finalidade;
    await sendMedia(instance, to, midia);
    return { sent: true };
  } catch (e) {
    logger.error("[evolution.sendMediaForShop] failed", e, { shopId });
    const motivo = motivoDaRecusa(e) ? ENVIO_RECUSADO : "send_error";
    return { sent: false, skipped: `${motivo}:${(e as Error).message}` };
  }
}

export async function sendAudioForShop(
  shopId: string,
  to: string,
  audio: string,
  finalidade: FinalidadeDoEnvio,
  antesDoPost?: OpcoesDeEnvio["antesDoPost"],
): Promise<{ sent: boolean; skipped?: string; externalId?: string }> {
  const { motivoDeBloqueio } = await import("./portao-do-envio.server");
  const bloqueio = await motivoDeBloqueio(shopId, finalidade, to);
  if (bloqueio) return { sent: false, skipped: bloqueio };
  const instance = await getShopInstance(shopId);
  if (!instance) return { sent: false, skipped: "not_connected" };
  const pulo = antesDoPost ? await antesDoPost() : null;
  if (pulo) return { sent: false, skipped: pulo };
  try {
    const response = (await sendWhatsAppAudio(instance, to, audio)) as RespostaDoEnvio;
    const externalId = response?.key?.id ?? response?.message?.key?.id ?? response?.id;
    return typeof externalId === "string" && externalId.trim()
      ? { sent: true, externalId }
      : { sent: true };
  } catch (e) {
    logger.error("[evolution.sendAudioForShop] failed", e, { shopId });
    const motivo = motivoDaRecusa(e) ? ENVIO_RECUSADO : "send_error";
    return { sent: false, skipped: `${motivo}:${(e as Error).message}` };
  }
}
