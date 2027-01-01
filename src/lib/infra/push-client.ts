import { logger } from "@/lib/infra/logger";
/**
 * Web Push client helper — gerencia subscription do navegador + sincronização com backend.
 *
 * A chave pública VAPID vem do SERVIDOR (pushConfigFn), a mesma que ele usa
 * para assinar: nada de chave fixa no código que pode divergir da do servidor.
 * A chave privada vive só nas env vars do servidor.
 */
import { pushConfigFn, subscribePushFn, unsubscribePushFn } from "./push.functions";

type ConfigPush = {
  ativo: boolean;
  chavePublica: string | null;
  /** O servidor grava tokens nativos e envia por FCM/APNs? */
  nativo?: boolean;
  semResposta?: true;
};

/**
 * Prazo de rede de cada chamada ao servidor. As chamadas rodam DENTRO da fila
 * (Web Lock): sem prazo, uma resposta que nunca chega seguraria a trava para
 * sempre. Cancelada, a chamada rejeita e cai no tratamento de erro de sempre.
 */
const PRAZO_DE_REDE_MS = 10_000;

function prazoDeRede(): AbortSignal {
  const controle = new AbortController();
  setTimeout(() => controle.abort(), PRAZO_DE_REDE_MS);
  return controle.signal;
}

let configEmCache: Promise<ConfigPush> | null = null;

/** Configuração do push neste servidor (pedida uma vez por página). */
function obterConfigPush(): Promise<ConfigPush> {
  configEmCache ??= pushConfigFn({ signal: prazoDeRede() }).catch((err) => {
    configEmCache = null; // falha de rede: tenta de novo na próxima vez
    logger.warn("[push] não foi possível consultar a configuração do push", err);
    return { ativo: false, chavePublica: null, semResposta: true as const };
  });
  return configEmCache;
}

/** O servidor envia push (tem VAPID configurado)? `null`: sem resposta (rede). Não olha o navegador. */
export async function pushNoServidor(): Promise<boolean | null> {
  const config = await obterConfigPush();
  return config.semResposta ? null : config.ativo;
}

/** O servidor aceita o push NATIVO (gravação do token e envio)? Sem resposta: não. */
export async function pushNativoDisponivel(): Promise<boolean> {
  return (await obterConfigPush()).nativo === true;
}

/**
 * Dá para oferecer o push AGORA? Navegador com Push API, service worker
 * registrado (o handler de push vem dele) e servidor com VAPID configurado.
 * `null`: o servidor não respondeu (rede); quem chama mantém o que já mostrava.
 */
export async function pushDisponivel(): Promise<boolean | null> {
  if (!isPushSupported()) return false;
  if (!(await getReg())) return false;
  const config = await obterConfigPush();
  if (config.semResposta) return null;
  return config.ativo;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Chave usada na última inscrição feita NESTE aparelho. Serve para o navegador
 * que não informa a chave da inscrição (alguns iOS): sem ela não há prova de
 * que a inscrição é da chave atual, e a inscrição conta como antiga.
 */
const CHAVE_DA_INSCRICAO = "brizu:push-chave-da-inscricao";

function chaveGuardada(): string | null {
  try {
    return localStorage.getItem(CHAVE_DA_INSCRICAO);
  } catch {
    return null;
  }
}

function guardarChave(chavePublica: string | null): void {
  try {
    if (chavePublica) localStorage.setItem(CHAVE_DA_INSCRICAO, chavePublica);
    else localStorage.removeItem(CHAVE_DA_INSCRICAO);
  } catch {
    /* armazenamento bloqueado: a inscrição só conta como atual se o navegador informar a chave */
  }
}

function mesmaChave(atual: BufferSource | null | undefined, chavePublica: string): boolean {
  // navegador que não informa a chave: vale a chave guardada na ativação
  // (sem ela, ou com outra, a inscrição conta como antiga e é refeita)
  if (!atual) return chaveGuardada() === chavePublica;
  const esperada = urlBase64ToUint8Array(chavePublica);
  const bytes = ArrayBuffer.isView(atual)
    ? new Uint8Array(atual.buffer, atual.byteOffset, atual.byteLength)
    : new Uint8Array(atual);
  return bytes.length === esperada.length && bytes.every((b, i) => b === esperada[i]);
}

function bufferToBase64(buf: ArrayBuffer | null): string {
  if (!buf) return "";
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function getPermission(): NotificationPermission {
  if (typeof Notification === "undefined") return "default";
  return Notification.permission;
}

async function getReg(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = (await navigator.serviceWorker.getRegistration("/")) ?? null;
  // só um service worker ATIVO recebe push (instalando ainda não serve)
  return reg?.active ? reg : null;
}

/**
 * Ativa as notificações neste aparelho em nome de quem clicou. A inscrição é
 * PESSOAL (sem loja): quem trabalha em várias lojas recebe os avisos de todas.
 */
type ResultadoAtivar =
  | { ok: true; endpoint: string }
  | {
      ok: false;
      error:
        | "unsupported"
        | "denied"
        | "no_sw"
        | "not_configured"
        | "subscribe_failed"
        | "aparelho_a_confirmar"
        | "server_error";
    };

export async function enablePush(): Promise<ResultadoAtivar> {
  if (!isPushSupported()) return { ok: false, error: "unsupported" };
  // o pedido de permissão vem PRIMEIRO, ainda no clique e FORA da fila:
  // Safari e Firefox recusam o pedido feito depois de qualquer espera
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, error: "denied" };
  try {
    return await emFila(ativar);
  } catch (err) {
    logger.error("[push] a ativação não conseguiu a vez na fila", err);
    return { ok: false, error: "server_error" };
  }
}

async function ativar(): Promise<ResultadoAtivar> {
  // remoção que ficou pendente numa desativação anterior: conclui antes de criar
  // a inscrição nova (já dentro da fila; confere se o aparelho voltou ao mesmo
  // endereço). Vale também sem Web Locks: é a ação da própria pessoa nesta aba
  await concluirRemocaoPendente();
  const config = await obterConfigPush();
  if (config.semResposta) return { ok: false, error: "server_error" };
  if (!config.ativo || !config.chavePublica) return { ok: false, error: "not_configured" };

  const reg = await getReg();
  if (!reg) return { ok: false, error: "no_sw" };

  let sub: PushSubscription | null = null;
  let criadaAgora = false;
  try {
    sub = await reg.pushManager.getSubscription();
    // inscrição feita com OUTRA chave (a antiga, fixa no código) não recebe nada:
    // desfaz e refaz com a chave do servidor
    if (sub && !mesmaChave(sub.options?.applicationServerKey ?? null, config.chavePublica)) {
      // primeiro tira a linha antiga do servidor; se isso falhar, não mexe
      // em nada aqui (a inscrição local continua igual e dá para tentar de novo)
      try {
        const r = await unsubscribePushFn({ data: segredoDa(sub), signal: prazoDeRede() });
        if (!r.ok) throw new Error("push_unsubscribe_server_failed");
      } catch (err) {
        logger.error("[push] falha ao remover a inscrição antiga no servidor", err);
        return { ok: false, error: "server_error" };
      }
      // o navegador não desfez a inscrição antiga: não dá para refazer agora
      if (!(await sub.unsubscribe())) return { ok: false, error: "subscribe_failed" };
      sub = null;
    }
    if (!sub) {
      criadaAgora = true;
      const key = urlBase64ToUint8Array(config.chavePublica);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key.buffer.slice(
          key.byteOffset,
          key.byteOffset + key.byteLength,
        ) as ArrayBuffer,
      });
    }
  } catch (err) {
    logger.error("[push] subscribe falhou", err);
    return { ok: false, error: "subscribe_failed" };
  }

  const p256dh = bufferToBase64(sub.getKey("p256dh"));
  const authKey = bufferToBase64(sub.getKey("auth"));

  try {
    const res = await subscribePushFn({
      signal: prazoDeRede(),
      data: {
        endpoint: sub.endpoint,
        p256dh,
        auth: authKey,
        userAgent: navigator.userAgent.slice(0, 512),
        // clique em "Ativar": este aparelho passa a avisar quem clicou
        assumir: true,
      },
    });
    if (!res.ok && res.error === "aparelho_a_confirmar") {
      if (criadaAgora) await sub.unsubscribe().catch(() => false);
      return { ok: false, error: res.error };
    }
    if (!res.ok) throw new Error(`push_subscribe_${res.error}`);
    sincronizado = null; // a próxima conferência regrava em nome de quem está logado
    guardarChave(config.chavePublica);
    esquecerRemocaoPendente(sub.endpoint);
  } catch (err) {
    logger.error("[push] registro no backend falhou", err);
    // a inscrição criada agora sem linha no servidor não receberia nada:
    // desfaz, para o aparelho não ficar "ativo" só de um lado
    if (criadaAgora && sub) await sub.unsubscribe().catch(() => false);
    return { ok: false, error: "server_error" };
  }

  return { ok: true, endpoint: sub.endpoint };
}

export async function disablePush(): Promise<{ ok: boolean; pendenteNoServidor?: true }> {
  try {
    return await emFila(desativar);
  } catch (err) {
    logger.error("[push] a desativação não conseguiu a vez na fila", err);
    return { ok: false };
  }
}

/**
 * Logout que esgotou o prazo do `disablePush` (fila ocupada, rede lenta): desliga
 * a inscrição NESTE aparelho na hora, sem esperar a vez na fila. A remoção no
 * servidor fica guardada antes (é concluída na próxima conferência de qualquer
 * pessoa logada). Desinscrito, o endereço morre no serviço de push: o aparelho
 * para de receber mesmo que a linha do servidor ainda exista.
 */
export async function desligarNoAparelho(): Promise<boolean> {
  try {
    if (!isPushSupported()) return true;
    const reg = (await navigator.serviceWorker.getRegistration("/")) ?? null;
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return true;
    const dados = segredoDa(sub);
    // a pendência só vale com o aparelho já desinscrito: se a desinscrição falhar,
    // a conferência seguinte veria a MESMA inscrição e trataria como reativação
    if (!(await sub.unsubscribe())) return false;
    sincronizado = null;
    guardarChave(null);
    // sem a pendência guardada, a remoção no servidor não tem nova tentativa:
    // o logout não pode se dar por confirmado
    return guardarRemocaoPendente(dados);
  } catch (err) {
    logger.error("[push] não foi possível desligar a inscrição neste aparelho", err);
    return false;
  }
}

async function desativar(): Promise<{ ok: boolean; pendenteNoServidor?: true }> {
  if (!isPushSupported()) return { ok: false };
  // qualquer registro do service worker serve (até um ainda instalando): a
  // inscrição fica nele. Sem registro, não há inscrição nenhuma a desfazer
  const reg = (await navigator.serviceWorker.getRegistration("/")) ?? null;
  if (!reg) return { ok: true };
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { ok: true };
  const dados = segredoDa(sub);
  // primeiro desfaz no aparelho: se isso falhar, a linha do servidor fica (senão
  // a conferência seguinte a regravaria e a pessoa continuaria recebendo)
  try {
    if (!(await sub.unsubscribe())) return { ok: false };
  } catch (err) {
    logger.error("[push] não foi possível desativar neste aparelho", err);
    return { ok: false };
  }
  sincronizado = null;
  guardarChave(null);
  try {
    const r = await unsubscribePushFn({ data: dados, signal: prazoDeRede() });
    // a linha já não é deste aparelho/pessoa: não há o que remover depois
    if (!r.ok && r.error === "forbidden") return { ok: true };
    if (!r.ok) throw new Error(`push_unsubscribe_${r.error}`);
  } catch (err) {
    // o aparelho já não recebe; a remoção no servidor fica guardada aqui e é
    // tentada de novo na próxima conferência com alguém logado
    logger.warn("[push] não foi possível remover a inscrição no servidor", err);
    // o aparelho já não recebe; sem a pendência guardada não há nova tentativa
    // no servidor, então não confirma
    if (!guardarRemocaoPendente(dados)) return { ok: false };
    return { ok: true, pendenteNoServidor: true };
  }
  return { ok: true };
}

/**
 * Há inscrição neste aparelho feita com a chave ATUAL do servidor? Uma
 * inscrição com outra chave (a antiga) não recebe nada: conta como desativada,
 * e o "Ativar" refaz com a chave certa.
 */
/** `null`: o servidor não respondeu; quem chama mantém o que já mostrava. */
export async function inscricaoComChaveAtual(usuarioId?: string | null): Promise<boolean | null> {
  // a conferência inteira (remoção pendente, leitura e regravação) vai na mesma
  // fila de ativar/desativar: nada dela cruza com uma desativação
  try {
    return await emFila(async () => {
      // a remoção pendente só é concluída com a trava ENTRE abas (Web Locks):
      // sem ela, outra aba poderia reativar no meio. A linha que sobrar sai do
      // servidor no próximo envio (410)
      if (usuarioId && temTravaEntreAbas()) await concluirRemocaoPendente();
      return conferirInscricao(usuarioId);
    });
  } catch (err) {
    // outra aba segurou a fila demais: "não sei" e confere de novo depois
    logger.warn("[push] conferência adiada", err);
    return null;
  }
}

async function conferirInscricao(usuarioId?: string | null): Promise<boolean | null> {
  const reg = await getReg();
  if (!reg) return false;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return false;
  const config = await obterConfigPush();
  if (config.semResposta) return null;
  if (!config.ativo || !config.chavePublica) return false;
  if (!mesmaChave(sub.options?.applicationServerKey ?? null, config.chavePublica)) return false;
  // sem login não há em nome de quem regravar: vale o estado do aparelho
  if (!usuarioId) return true;
  // confere com o servidor se a linha deste aparelho existe e é desta pessoa
  // (atualiza o "visto por último"). Se o servidor a apagou (aparelho vencido),
  // NÃO recria: responde sem_inscricao e a tela volta a "Ativar"
  return sincronizarComServidor(sub, usuarioId);
}

const REMOCAO_PENDENTE = "brizu:push-remocao-pendente";

let filaDaAba: Promise<unknown> = Promise.resolve();
const ESPERA_MAXIMA_NA_FILA_MS = 15_000;

/**
 * Ativar, desativar e concluir uma remoção pendente nunca se cruzam, nem entre
 * abas (Web Locks): senão uma remoção antiga em voo apagaria a reativação.
 * Sem Web Locks, a fila vale dentro da aba.
 */
const DESISTIU = Symbol("desistiu");

function temTravaEntreAbas(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

async function emFila<T>(tarefa: () => Promise<T>): Promise<T> {
  // a tarefa só roda quando é a vez dela (nunca junto com outra); o prazo só
  // faz QUEM AINDA NÃO COMEÇOU desistir, e quem desistiu não roda depois.
  // Não depende de o navegador respeitar `signal` no Web Locks.
  let desistiu = false;
  let comecou = false;
  const naVez = async (): Promise<T | typeof DESISTIU> => {
    if (desistiu) return DESISTIU;
    comecou = true;
    return tarefa();
  };
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  let vez: Promise<T | typeof DESISTIU>;
  if (locks?.request) {
    vez = (async () => await locks.request("brizu-push-inscricao", naVez))();
  } else {
    vez = filaDaAba.then(naVez, naVez);
    filaDaAba = vez.catch(() => undefined);
  }
  return await new Promise<T>((resolver, recusar) => {
    const relogio = setTimeout(() => {
      if (comecou) return; // já é a vez dela: espera terminar
      desistiu = true;
      recusar(new Error("push_fila_ocupada"));
    }, ESPERA_MAXIMA_NA_FILA_MS);
    vez.then(
      (valor) => {
        clearTimeout(relogio);
        if (valor !== DESISTIU) resolver(valor);
      },
      (erro: unknown) => {
        clearTimeout(relogio);
        recusar(erro);
      },
    );
  });
}

type SegredoDaInscricao = { endpoint: string; p256dh: string; auth: string };

/** Devolve se a pendência ficou guardada (armazenamento bloqueado/cheio: não). */
function guardarRemocaoPendente(dados: SegredoDaInscricao): boolean {
  try {
    localStorage.setItem(REMOCAO_PENDENTE, JSON.stringify(dados));
    return true;
  } catch {
    return false;
  }
}

/** Reativou com o mesmo endereço: a remoção antiga não pode apagar a nova. */
function esquecerRemocaoPendente(endpoint: string): void {
  try {
    const bruto = localStorage.getItem(REMOCAO_PENDENTE);
    if (bruto && (JSON.parse(bruto) as { endpoint?: string }).endpoint === endpoint) {
      localStorage.removeItem(REMOCAO_PENDENTE);
    }
  } catch {
    /* nada a fazer */
  }
}

/** Remoção no servidor que falhou numa desativação anterior: tenta de novo. */
async function concluirRemocaoPendente(): Promise<void> {
  let dados: SegredoDaInscricao | null = null;
  try {
    const bruto = localStorage.getItem(REMOCAO_PENDENTE);
    dados = bruto ? (JSON.parse(bruto) as SegredoDaInscricao) : null;
  } catch {
    dados = null;
  }
  if (!dados?.endpoint || !dados.p256dh || !dados.auth) {
    // sem o segredo não há como provar que é este aparelho: descarta
    try {
      localStorage.removeItem(REMOCAO_PENDENTE);
    } catch {
      /* nada a fazer */
    }
    return;
  }
  // o aparelho voltou a usar este mesmo endereço (reativou): a remoção antiga
  // apagaria a inscrição nova, então é descartada
  try {
    const reg = await getReg();
    const atual = reg ? await reg.pushManager.getSubscription() : null;
    const segredoAtual = atual ? segredoDa(atual) : null;
    // a MESMA inscrição (endereço e chaves): o aparelho reativou, não apaga
    if (
      segredoAtual?.endpoint === dados.endpoint &&
      segredoAtual.p256dh === dados.p256dh &&
      segredoAtual.auth === dados.auth
    ) {
      localStorage.removeItem(REMOCAO_PENDENTE);
      return;
    }
  } catch {
    return; // sem saber o estado do aparelho, não remove nada agora
  }
  try {
    const r = await unsubscribePushFn({ data: dados, signal: prazoDeRede() });
    // removida, ou já não é deste aparelho/pessoa: nada mais a fazer
    if (r.ok || r.error === "forbidden") localStorage.removeItem(REMOCAO_PENDENTE);
  } catch (err) {
    logger.warn("[push] remoção pendente ainda não concluída", err);
  }
}

/** Endereço e segredo da inscrição: provam ao servidor que é ESTE aparelho. */
function segredoDa(sub: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  return {
    endpoint: sub.endpoint,
    p256dh: bufferToBase64(sub.getKey("p256dh")),
    auth: bufferToBase64(sub.getKey("auth")),
  };
}

/**
 * Confirmação com o servidor vale por pouco tempo: o servidor apaga a linha de
 * aparelho vencido (410) e a tela precisa saber disso sem recarregar a página.
 */
const VALIDADE_DA_CONFIRMACAO_MS = 60_000;

let sincronizado: {
  chave: string;
  resultado: Promise<boolean | null>;
  /** até quando o resultado já recebido vale (Infinity enquanto em voo) */
  validoAte: number;
} | null = null;

function sincronizarComServidor(sub: PushSubscription, usuarioId: string): Promise<boolean | null> {
  // a regravação vale para ESTA pessoa e ESTA inscrição (o navegador pode
  // trocar o endereço da inscrição no meio da página)
  const dados = segredoDa(sub);
  const chave = `${usuarioId} ${dados.endpoint} ${dados.auth}`;
  if (sincronizado?.chave === chave && Date.now() < sincronizado.validoAte) {
    return sincronizado.resultado;
  }
  const resultado = subscribePushFn({
    signal: prazoDeRede(),
    data: { ...dados, userAgent: navigator.userAgent.slice(0, 512) },
  })
    .then((r) => {
      // servidor recusou gravar: este aparelho não está ativo lá
      if (!r.ok) esquecer(chave);
      return r.ok;
    })
    .catch((err) => {
      // rede instável: sem confirmação do servidor não diz "ativas" nem
      // "desativadas" (tenta de novo na próxima conferência)
      esquecer(chave);
      logger.warn("[push] não foi possível conferir a inscrição no servidor", err);
      return null;
    });
  const entrada = { chave, resultado, validoAte: Number.POSITIVE_INFINITY };
  sincronizado = entrada;
  void resultado.then(() => {
    entrada.validoAte = Date.now() + VALIDADE_DA_CONFIRMACAO_MS;
  });
  return resultado;
}

function esquecer(chave: string): void {
  if (sincronizado?.chave === chave) sincronizado = null;
}
