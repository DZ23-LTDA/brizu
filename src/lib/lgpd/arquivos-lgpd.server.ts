/**
 * Arquivos de fichas anonimizadas (LGPD, migração 20261124002620): a função do
 * banco põe na fila os arquivos que a anonimização tirou do ar (fotos de antes
 * e depois e a pasta de cada conversa do WhatsApp). Aqui eles saem do Storage
 * e só então saem da fila. O que falhar fica na fila e volta na próxima vez:
 * a anonimização já foi gravada e não depende disto.
 *
 * Só caminhos que a fila aceita (bucket conhecido, sem "..", sem "/" no
 * começo: o banco tem a mesma regra). A pasta de uma conversa é esvaziada aos
 * poucos: lista uma página, apaga o que veio, desce nas subpastas, e só dá
 * baixa quando uma nova leitura da pasta volta vazia. Cada item tem um teto
 * de chamadas por rodada; o que sobrar continua na próxima.
 * Log só com o código do erro, nunca o caminho.
 */
import { logger } from "@/lib/infra/logger";

const BUCKETS = new Set(["before-after", "whatsapp-media"]);
const PAGINA = 100;
/** Chamadas ao Storage (listar ou apagar) por item numa rodada. */
const CHAMADAS_POR_ITEM = 60;

export type ItemDaFila = { id: number; bucket: string; caminho: string; prefixo: boolean };

type Objeto = { name: string; id: string | null };
type Bucket = {
  list(
    caminho: string,
    opcoes: { limit: number; offset: number },
  ): Promise<{ data: Objeto[] | null; error: { message: string } | null }>;
  remove(caminhos: string[]): Promise<{ error: { message: string } | null }>;
};
export type StorageDosArquivos = { from(bucket: string): Bucket };
type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

/** id da fila: número inteiro, ou texto só de dígitos (bigint pode vir como texto). */
function idDaFila(v: unknown): number | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v)) return Number(v);
  return null;
}

function itemValido(v: unknown): v is ItemDaFila {
  if (typeof v !== "object" || v === null) return false;
  const i = v as Record<string, unknown>;
  return (
    idDaFila(i.id) !== null &&
    typeof i.bucket === "string" &&
    BUCKETS.has(i.bucket) &&
    typeof i.caminho === "string" &&
    i.caminho !== "" &&
    !i.caminho.includes("..") &&
    !i.caminho.startsWith("/") &&
    typeof i.prefixo === "boolean"
  );
}

/**
 * Esvazia a pasta: cada leitura apaga os arquivos que vieram e empilha as
 * subpastas; termina quando a pasta e as subpastas voltam vazias. Devolve
 * true só com a pasta comprovadamente vazia; false se faltou orçamento ou se
 * o Storage falhou (o item fica na fila e continua na próxima rodada).
 */
async function esvaziarPasta(bucket: Bucket, pasta: string): Promise<boolean> {
  let chamadas = 0;
  const pilha = [pasta.replace(/\/+$/, "")];
  while (pilha.length > 0) {
    const atual = pilha[pilha.length - 1]!;
    if (++chamadas > CHAMADAS_POR_ITEM) return false;
    const { data, error } = await bucket.list(atual, { limit: PAGINA, offset: 0 });
    if (error || !data) return false;
    const arquivos = data.filter((o) => o.id).map((o) => `${atual}/${o.name}`);
    const subpastas = data.filter((o) => !o.id).map((o) => `${atual}/${o.name}`);
    if (arquivos.length > 0) {
      if (++chamadas > CHAMADAS_POR_ITEM) return false;
      const { error: errRemover } = await bucket.remove(arquivos);
      if (errRemover) return false;
      // lê a mesma pasta de novo: pode haver mais páginas ou algo novo
      continue;
    }
    if (subpastas.length > 0) {
      pilha.push(...subpastas);
      // a pasta atual volta a ser lida depois das subpastas, para confirmar que esvaziou
      continue;
    }
    pilha.pop();
  }
  return true;
}

async function apagarItem(storage: StorageDosArquivos, item: ItemDaFila): Promise<boolean> {
  const bucket = storage.from(item.bucket);
  if (item.prefixo) return esvaziarPasta(bucket, item.caminho);
  const { error } = await bucket.remove([item.caminho]);
  return !error;
}

/**
 * Esvazia um lote da fila. Devolve quantos itens saíram, quantos ficaram para
 * a próxima vez e se a fila nem pôde ser lida (falhou: não se sabe se está
 * vazia). Nunca lança: falha só fica registrada (sem o caminho).
 */
export async function apagarArquivosDaFila(
  rpc: Rpc,
  storage: StorageDosArquivos,
  limite = 20,
): Promise<{ apagados: number; pendentes: number; falhou: boolean }> {
  try {
    const { data, error } = await rpc("lgpd_arquivos_a_apagar", { _limite: limite });
    if (error || !Array.isArray(data)) {
      logger.warn("[lgpd-arquivos] fila não lida", { codigo: error?.code });
      return { apagados: 0, pendentes: 0, falhou: true };
    }
    const itens = (data as unknown[])
      .filter(itemValido)
      .map((i) => ({ ...i, id: idDaFila(i.id)! }));
    const feitos: number[] = [];
    for (const item of itens) {
      if (await apagarItem(storage, item)) feitos.push(item.id);
    }
    if (feitos.length > 0) {
      const { error: errBaixa } = await rpc("lgpd_arquivos_apagados", { _ids: feitos });
      if (errBaixa) {
        // os arquivos já saíram; a próxima vez acha os mesmos itens e não acha nada para apagar
        logger.warn("[lgpd-arquivos] baixa não registrada", { codigo: errBaixa.code });
        return { apagados: 0, pendentes: data.length, falhou: false };
      }
    }
    if (feitos.length < data.length) {
      logger.warn("[lgpd-arquivos] arquivos ficaram para a próxima vez", {
        pendentes: data.length - feitos.length,
      });
    }
    return { apagados: feitos.length, pendentes: data.length - feitos.length, falhou: false };
  } catch (e) {
    logger.warn("[lgpd-arquivos] falha ao apagar arquivos", {
      erro: e instanceof Error ? e.name : "desconhecido",
    });
    return { apagados: 0, pendentes: 0, falhou: true };
  }
}

/**
 * Várias rodadas seguidas, até a fila esvaziar ou acabar o número de rodadas
 * (uma pasta grande avança a cada rodada mesmo sem terminar). Usada logo depois da anonimização e pela rotina
 * agendada (/api/public/hooks/lgpd-arquivos). Devolve o total apagado,
 * quantos itens a última rodada deixou e se a fila deixou de ser lida (nesse
 * caso para na hora: fila que não se lê não é fila vazia).
 */
export async function drenarFila(
  rpc: Rpc,
  storage: StorageDosArquivos,
  rodadas = 3,
): Promise<{ apagados: number; ficaram: number; falhou: boolean }> {
  let apagados = 0;
  let ficaram = 0;
  for (let i = 0; i < rodadas; i++) {
    const r = await apagarArquivosDaFila(rpc, storage);
    apagados += r.apagados;
    ficaram = r.pendentes;
    if (r.falhou) return { apagados, ficaram, falhou: true };
    if (r.apagados + r.pendentes === 0) break;
  }
  return { apagados, ficaram, falhou: false };
}
