import { supabase } from "@/integrations/supabase/client";
import { filtroDaBusca } from "@/lib/busca-de-cliente";

/** A fila começa com este tanto e cresce de tanto em tanto. */
export const CONVERSAS_POR_PASSO = 200;
/** Quantos achados a busca mostra; com mais, pede-se para continuar digitando. */
export const ACHADOS_NA_BUSCA = 50;
/** A janela é relida por inteiro de tempos em tempos (conversa apagada, gravação demorada). */
export const RELEITURA_COMPLETA_MS = 120_000;
// quanto se volta atrás na marca: o updated_at é a hora em que a gravação COMEÇOU
const FOLGA_DA_MARCA_MS = 30_000;
// por quanto tempo, depois de a marca andar, ainda se volta atrás: passado isso, a
// gravação atrasada já teria aparecido, e reler as mesmas linhas só custa
const JANELA_DA_FOLGA_MS = 60_000;
// mais mudanças que isto de uma vez: sai mais barato reler a janela
const MUDANCAS_DEMAIS = 1000;
// o PostgREST corta cada resposta em 1000 linhas
const POR_PEDIDO = 1000;
const ABERTAS = ["open", "pending"];

export type Aba = { tipo: "todas" } | { tipo: "minhas"; pessoa: string } | { tipo: "fila" };

export type LinhaDaFila = {
  id: string;
  last_message_at: string | null;
  updated_at: string;
  status: string;
  assigned_to: string | null;
};

export type JanelaDaFila<T> = {
  conversas: T[];
  /** ficou alguma de fora */
  mais: boolean;
  /** maior updated_at já visto; dali em diante vêm as mudanças */
  marca: string | null;
  /** quando a marca andou pela última vez (relógio do aparelho) */
  marcaEm: number;
  /** quando a janela foi lida por inteiro pela última vez (relógio do aparelho) */
  completaEm: number;
};

/** A conversa continua pertencendo a esta aba. */
export function cabeNaAba(c: LinhaDaFila, aba: Aba): boolean {
  if (!ABERTAS.includes(c.status)) return false;
  if (aba.tipo === "minhas") return c.assigned_to === aba.pessoa;
  if (aba.tipo === "fila") return !c.assigned_to;
  return true;
}

/** Ordem da fila: última mensagem desc (sem data no fim), depois id desc. */
export function compararNaFila(a: LinhaDaFila, b: LinhaDaFila): number {
  const qa = a.last_message_at ? Date.parse(a.last_message_at) : -Infinity;
  const qb = b.last_message_at ? Date.parse(b.last_message_at) : -Infinity;
  if (qa !== qb) return qb - qa;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Depois de quem veio por último na ordem da fila. */
export function depoisDe(ultima: Pick<LinhaDaFila, "id" | "last_message_at">): string {
  const { id, last_message_at: quando } = ultima;
  if (!quando) return `and(last_message_at.is.null,id.lt.${id})`;
  return `last_message_at.lt."${quando}",and(last_message_at.eq."${quando}",id.lt.${id}),last_message_at.is.null`;
}

/**
 * Até `quantas` conversas abertas da aba, depois de `depois` (ou do começo), da
 * mais recente para a mais antiga. Segue por cursor até encher ou a página vir
 * vazia: o teto do servidor pode ser menor que o pedido (como em
 * src/lib/leitura-paginada.ts), então página curta não é o fim.
 */
export async function lerFilaDeConversas<T extends LinhaDaFila>(
  shopId: string,
  quantas: number,
  { termo = "", aba = { tipo: "todas" } as Aba, depois = null as T | null } = {},
): Promise<{ conversas: T[]; mais: boolean }> {
  const filtro = filtroDaBusca(termo);
  const lidas = new Map<string, T>();
  let ultima: T | null = depois;
  // uma além do que se mostra: é o que diz se há mais
  while (lidas.size <= quantas) {
    const pedido = Math.min(POR_PEDIDO, quantas + 1 - lidas.size);
    let consulta = supabase
      .from("whatsapp_conversations")
      .select("*")
      .eq("shop_id", shopId)
      .in("status", ABERTAS);
    if (aba.tipo === "minhas") consulta = consulta.eq("assigned_to", aba.pessoa);
    if (aba.tipo === "fila") consulta = consulta.is("assigned_to", null);
    if (filtro)
      consulta = consulta.filter(
        filtro.coluna === "name" ? "contact_name" : "phone",
        filtro.operador,
        filtro.valor,
      );
    if (ultima) consulta = consulta.or(depoisDe(ultima));
    const { data, error } = await consulta
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .limit(pedido);
    if (error) throw error;
    const pagina = (data ?? []) as unknown as T[];
    const antes = lidas.size;
    for (const c of pagina) lidas.set(c.id, c);
    // página vazia, ou sem ninguém novo: acabou
    if (lidas.size === antes) break;
    ultima = pagina[pagina.length - 1]!;
  }
  const conversas = [...lidas.values()];
  return { conversas: conversas.slice(0, quantas), mais: conversas.length > quantas };
}

/** Quantas conversas abertas a aba tem (contagem no banco, sem trazer linhas). */
export async function contarConversas(shopId: string, aba: Aba): Promise<number> {
  let consulta = supabase
    .from("whatsapp_conversations")
    .select("id", { count: "exact", head: true })
    .eq("shop_id", shopId)
    .in("status", ABERTAS);
  if (aba.tipo === "minhas") consulta = consulta.eq("assigned_to", aba.pessoa);
  if (aba.tipo === "fila") consulta = consulta.is("assigned_to", null);
  const { count, error } = await consulta;
  if (error) throw error;
  return count ?? 0;
}

/**
 * Tudo o que mudou na loja desde a marca (de QUALQUER status e dono: é assim que
 * se sabe quem saiu da aba). `null` quando mudou demais e é melhor reler.
 */
async function lerMudancas<T extends LinhaDaFila>(
  shopId: string,
  marca: string,
  comFolga: boolean,
): Promise<T[] | null> {
  const desde = new Date(Date.parse(marca) - (comFolga ? FOLGA_DA_MARCA_MS : 0)).toISOString();
  const { data, error } = await supabase
    .from("whatsapp_conversations")
    .select("*")
    .eq("shop_id", shopId)
    .gte("updated_at", desde)
    .order("updated_at", { ascending: true })
    .limit(MUDANCAS_DEMAIS);
  if (error) throw error;
  const linhas = (data ?? []) as unknown as T[];
  // resposta no teto: pode ter ficado mudança de fora
  return linhas.length >= MUDANCAS_DEMAIS ? null : linhas;
}

const marcaDe = (linhas: readonly LinhaDaFila[], anterior: string | null) =>
  linhas.reduce<string | null>(
    (maior, c) => (!maior || Date.parse(c.updated_at) > Date.parse(maior) ? c.updated_at : maior),
    anterior,
  );

/**
 * Junta as mudanças à janela: quem mudou é trocado, quem saiu da aba sai, quem é
 * novo entra no lugar da ordem. Com `mais`, o que cair depois da última que se
 * tinha fica para o "Carregar mais" (entre elas há conversas não lidas).
 */
export function aplicarMudancas<T extends LinhaDaFila>(
  janela: JanelaDaFila<T>,
  mudancas: readonly T[],
  aba: Aba,
): JanelaDaFila<T> {
  const limite = janela.mais ? janela.conversas[janela.conversas.length - 1] : undefined;
  const porId = new Map(janela.conversas.map((c) => [c.id, c]));
  for (const c of mudancas) {
    if (!cabeNaAba(c, aba) || (limite && compararNaFila(c, limite) > 0)) porId.delete(c.id);
    else porId.set(c.id, c);
  }
  return {
    ...janela,
    conversas: [...porId.values()].sort(compararNaFila),
    marca: marcaDe(mudancas, janela.marca),
  };
}

/**
 * A próxima versão da janela: na primeira vez e de tempos em tempos, lida por
 * inteiro; no resto, só o que mudou. "Carregar mais" (`quantas` maior) passa por
 * aqui também, para nunca haver duas escritas na mesma lista.
 */
export async function atualizarJanela<T extends LinhaDaFila>(
  anterior: JanelaDaFila<T> | undefined,
  {
    shopId,
    aba,
    quantas,
    agora = Date.now(),
  }: { shopId: string; aba: Aba; quantas: number; agora?: number },
): Promise<JanelaDaFila<T>> {
  // relógio do aparelho voltou para trás: também relê por inteiro
  const idade = anterior ? agora - anterior.completaEm : 0;
  const mudancas =
    anterior?.marca && idade >= 0 && idade < RELEITURA_COMPLETA_MS
      ? await lerMudancas<T>(shopId, anterior.marca, agora - anterior.marcaEm < JANELA_DA_FOLGA_MS)
      : null;
  if (!anterior || !mudancas) {
    const lido = await lerFilaDeConversas<T>(shopId, quantas, { aba });
    const marca = marcaDe(lido.conversas, null);
    return { ...lido, marca, marcaEm: agora, completaEm: agora };
  }
  const juntada = aplicarMudancas(anterior, mudancas, aba);
  const janela = juntada.marca === anterior.marca ? juntada : { ...juntada, marcaEm: agora };
  // falta linha (pediu mais, ou alguém saiu): busca só o que vem depois da última
  if (janela.mais && janela.conversas.length < quantas) {
    const resto = await lerFilaDeConversas<T>(shopId, quantas - janela.conversas.length, {
      aba,
      depois: janela.conversas[janela.conversas.length - 1] ?? null,
    });
    const juntas = new Map([...janela.conversas, ...resto.conversas].map((c) => [c.id, c]));
    return {
      ...janela,
      conversas: [...juntas.values()].sort(compararNaFila),
      mais: resto.mais,
      marca: marcaDe(resto.conversas, janela.marca),
    };
  }
  return janela.conversas.length > quantas
    ? { ...janela, conversas: janela.conversas.slice(0, quantas), mais: true }
    : janela;
}
