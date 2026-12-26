import { supabase } from "@/integrations/supabase/client";
import {
  filtroContemTexto,
  pareceTelefone,
  temLetraOuNumero,
  valorEntreAspas,
} from "@/lib/comum/busca-segura";

/**
 * Lista de Clientes do painel (F24): uma página por vez no servidor, com a
 * busca no servidor. Antes a tela lia até 2000 fichas e filtrava no navegador
 * (a busca não achava o cliente antigo de loja grande) e os indicadores só
 * cobriam os 500 maiores gastos ("Sem dados" para o resto).
 */

const TAMANHO_DA_PAGINA = 50;
/** A busca só vai ao servidor a partir deste tamanho (menos que isso não filtra). */
export const MINIMO_DA_BUSCA = 2;

export const SEGMENTOS = ["vip", "frequente", "novo", "em_risco", "dormente", "ativo"] as const;
export type Segmento = (typeof SEGMENTOS)[number];

export type FichaDaLista = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  loyalty_points: number | null;
  cashback_balance: number | null;
  total_no_shows: number | null;
  created_at: string;
};

export type IndicadorDoCliente = {
  client_id: string | null;
  name: string | null;
  phone: string | null;
  reliability_score: number | null;
  ltv: number | string | null;
  ticket_medio: number | string | null;
  visits: number | null;
  last_visit: string | null;
  segment: string | null;
};

/**
 * Cursor da lista "Todos" (created_at, id) ou de um segmento (ltv, client_id).
 * Os dois são por chave, não por posição: a visão de indicadores é calculada
 * na hora, e uma posição pulava ou repetia cliente quando ela mudava entre
 * duas páginas (achado do Codex na F24).
 */
export type Cursor =
  | { tipo: "ficha"; created_at: string; id: string }
  | { tipo: "segmento"; ltv: string; client_id: string };

export type Pagina = {
  fichas: FichaDaLista[];
  indicadores: IndicadorDoCliente[];
  proximo: Cursor | null;
  /** Em "Todos": as fichas vieram, mas os indicadores falharam (a tela avisa). */
  indicadoresFalharam?: boolean;
};

const COLUNAS_DA_FICHA =
  "id, name, phone, email, loyalty_points, cashback_balance, total_no_shows, created_at";
const COLUNAS_DO_INDICADOR =
  "client_id, name, phone, reliability_score, ltv, ticket_medio, visits, last_visit, segment";

type Cliente = typeof supabase;
type Resposta<T> = { data: T[] | null; error: { message: string } | null };
type RespostaDeContagem = { count: number | null; error: { message: string } | null };

/**
 * O filtro da busca. `semBusca`: menos de 2 caracteres, não filtra.
 * `nada`: a pessoa buscou, mas só com símbolos (nada sobra para procurar):
 * a resposta é "nenhum cliente", nunca a lista inteira como se fosse o
 * resultado. Os dígitos só viram busca de telefone quando o texto parece
 * telefone ("Cliente 24" não traz quem tem 24 no número).
 */
export function filtroDaBusca(
  busca: string,
): { tipo: "semBusca" } | { tipo: "nada" } | { tipo: "filtro"; filtro: string } {
  const texto = busca.trim();
  if (!texto) return { tipo: "semBusca" };
  // símbolo sozinho ("%", "(") também é busca, e não encontra nada; só um
  // caractere pesquisável ainda não busca (a tela avisa)
  if (!temLetraOuNumero(texto)) return { tipo: "nada" };
  if (texto.length < MINIMO_DA_BUSCA) return { tipo: "semBusca" };
  const filtro = filtroContemTexto(
    busca,
    ["name", "phone"],
    pareceTelefone(busca) ? { colunaTelefone: "phone" } : {},
  );
  return filtro ? { tipo: "filtro", filtro } : { tipo: "nada" };
}

/**
 * Junta o filtro da busca e o do cursor num `.or()` só: dois `.or()` na mesma
 * consulta não têm combinação garantida, então vai `and(or(...),or(...))`.
 */
export function juntarFiltros(...filtros: Array<string | null>): string | null {
  const presentes = filtros.filter((f): f is string => Boolean(f));
  if (presentes.length === 0) return null;
  if (presentes.length === 1) return presentes[0]!;
  return `and(${presentes.map((f) => `or(${f})`).join(",")})`;
}

function filtroDoCursor(c: { created_at: string; id: string }): string {
  // ordem decrescente: depois de (created_at, id) vem o menor
  const quando = valorEntreAspas(c.created_at);
  const id = valorEntreAspas(c.id);
  return `created_at.lt.${quando},and(created_at.eq.${quando},id.lt.${id})`;
}

function filtroDoCursorDoSegmento(c: { ltv: string; client_id: string }): string {
  // ltv decrescente (nunca nulo: COALESCE na visão), client_id crescente
  const ltv = valorEntreAspas(c.ltv);
  const id = valorEntreAspas(c.client_id);
  return `ltv.lt.${ltv},and(ltv.eq.${ltv},client_id.gt.${id})`;
}

const PAGINA_VAZIA: Pagina = { fichas: [], indicadores: [], proximo: null };

async function indicadoresDe(
  cliente: Cliente,
  shopId: string,
  ids: string[],
): Promise<IndicadorDoCliente[]> {
  if (ids.length === 0) return [];
  const r = (await cliente
    .from("client_intelligence")
    .select(COLUNAS_DO_INDICADOR)
    .eq("shop_id", shopId)
    .in("client_id", ids)) as unknown as Resposta<IndicadorDoCliente>;
  if (r.error) throw new Error("Não foi possível carregar os indicadores dos clientes.");
  return r.data ?? [];
}

/**
 * Uma página da lista. Em "Todos", as fichas mais novas primeiro (cursor
 * created_at, id) e os indicadores só delas. Num segmento, a ordem é a do
 * maior gasto (a própria visão de indicadores) e as fichas só delas.
 * Lê uma linha a mais para saber se há próxima página.
 */
export async function lerPaginaDeClientes(
  args: {
    shopId: string;
    segmento: Segmento | null;
    busca: string;
    cursor: Cursor | null;
    tamanho?: number;
  },
  cliente: Cliente = supabase,
): Promise<Pagina> {
  const tamanho = args.tamanho ?? TAMANHO_DA_PAGINA;
  const daBusca = filtroDaBusca(args.busca);
  if (daBusca.tipo === "nada") return PAGINA_VAZIA;
  const busca = daBusca.tipo === "filtro" ? daBusca.filtro : null;

  if (!args.segmento) {
    const cursor = args.cursor?.tipo === "ficha" ? args.cursor : null;
    let q = cliente.from("clients").select(COLUNAS_DA_FICHA).eq("shop_id", args.shopId);
    if (cursor) q = q.lte("created_at", cursor.created_at);
    const filtro = juntarFiltros(busca, cursor ? filtroDoCursor(cursor) : null);
    if (filtro) q = q.or(filtro);
    const r = (await q
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(tamanho + 1)) as unknown as Resposta<FichaDaLista>;
    if (r.error) throw new Error("Não foi possível carregar os clientes.");
    const lidas = r.data ?? [];
    const fichas = lidas.slice(0, tamanho);
    const ultima = fichas.at(-1);
    const proximo: Cursor | null =
      lidas.length > tamanho && ultima
        ? { tipo: "ficha", created_at: ultima.created_at, id: ultima.id }
        : null;
    // os indicadores são complemento: se falharem, a lista de fichas fica
    // (a tela avisa e oferece tentar de novo), como era antes da F24
    try {
      const indicadores = await indicadoresDe(
        cliente,
        args.shopId,
        fichas.map((f) => f.id),
      );
      return { fichas, indicadores, proximo };
    } catch {
      return { fichas, indicadores: [], proximo, indicadoresFalharam: true };
    }
  }

  // segmento: a visão de indicadores dita a ordem (maior gasto, depois o id)
  const cursor = args.cursor?.tipo === "segmento" ? args.cursor : null;
  let q = cliente
    .from("client_intelligence")
    .select(COLUNAS_DO_INDICADOR)
    .eq("shop_id", args.shopId)
    .eq("segment", args.segmento);
  const filtro = juntarFiltros(busca, cursor ? filtroDoCursorDoSegmento(cursor) : null);
  if (filtro) q = q.or(filtro);
  const r = (await q
    .order("ltv", { ascending: false })
    .order("client_id", { ascending: true })
    .limit(tamanho + 1)) as unknown as Resposta<IndicadorDoCliente>;
  if (r.error) throw new Error("Não foi possível carregar os clientes deste segmento.");
  const lidos = r.data ?? [];
  const indicadores = lidos.slice(0, tamanho);
  const ids = indicadores.map((i) => i.client_id).filter((id): id is string => Boolean(id));
  let fichas: FichaDaLista[] = [];
  if (ids.length) {
    const f = (await cliente
      .from("clients")
      .select(COLUNAS_DA_FICHA)
      .eq("shop_id", args.shopId)
      .in("id", ids)) as unknown as Resposta<FichaDaLista>;
    if (f.error) throw new Error("Não foi possível carregar os clientes deste segmento.");
    fichas = f.data ?? [];
  }
  const ultimo = indicadores.at(-1);
  const proximo: Cursor | null =
    lidos.length > tamanho && ultimo?.client_id
      ? { tipo: "segmento", ltv: String(ultimo.ltv ?? 0), client_id: ultimo.client_id }
      : null;
  return { fichas, indicadores, proximo };
}

/** Total exato da lista (com a busca), sem trazer as linhas. */
export async function contarClientes(
  args: { shopId: string; segmento: Segmento | null; busca: string },
  cliente: Cliente = supabase,
): Promise<number> {
  const daBusca = filtroDaBusca(args.busca);
  if (daBusca.tipo === "nada") return 0;
  const busca = daBusca.tipo === "filtro" ? daBusca.filtro : null;
  let q = args.segmento
    ? cliente
        .from("client_intelligence")
        .select("client_id", { count: "exact", head: true })
        .eq("shop_id", args.shopId)
        .eq("segment", args.segmento)
    : cliente
        .from("clients")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", args.shopId);
  if (busca) q = q.or(busca);
  const r = (await q) as unknown as RespostaDeContagem;
  if (r.error || r.count === null) throw new Error("Não foi possível contar os clientes.");
  return r.count;
}

/**
 * Contagem de cada segmento, para os chips. Uma contagem por segmento no
 * servidor: ler a visão inteira e contar no navegador parava em 1000 linhas
 * (o corte do PostgREST) e errava em loja com mais de 1000 clientes.
 */
export async function contarPorSegmento(
  shopId: string,
  cliente: Cliente = supabase,
): Promise<Record<Segmento, number>> {
  const contagens = await Promise.all(
    SEGMENTOS.map(async (s) => {
      const r = (await cliente
        .from("client_intelligence")
        .select("client_id", { count: "exact", head: true })
        .eq("shop_id", shopId)
        .eq("segment", s)) as unknown as RespostaDeContagem;
      if (r.error || r.count === null) throw new Error("Não foi possível contar os segmentos.");
      return [s, r.count] as const;
    }),
  );
  return Object.fromEntries(contagens) as Record<Segmento, number>;
}

/**
 * O programa de pontos e cashback está em uso na loja (PH-09)? Sim quando há
 * recompensa ativa ou algum cliente com pontos ou cashback acima de zero. Não
 * há uma chave "programa ligado" no banco (shops.cashback_pct tem padrão 2,00),
 * então a tela só mostra a coluna quando ela tem o que dizer.
 */
export async function fidelidadeEmUso(
  shopId: string,
  cliente: Cliente = supabase,
): Promise<boolean> {
  const [recompensas, saldos] = (await Promise.all([
    cliente
      .from("loyalty_rewards")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .eq("active", true),
    cliente
      .from("clients")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .or("loyalty_points.gt.0,cashback_balance.gt.0"),
  ])) as unknown as [RespostaDeContagem, RespostaDeContagem];
  if (recompensas.error || saldos.error || recompensas.count === null || saldos.count === null) {
    throw new Error("Não foi possível saber se o programa de pontos está em uso.");
  }
  return recompensas.count > 0 || saldos.count > 0;
}
