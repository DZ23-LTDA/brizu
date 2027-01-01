import { supabase } from "@/integrations/supabase/client";
import { filtroContemTexto, pareceTelefone, temLetraOuNumero } from "@/lib/comum/busca-segura";

/**
 * Lista de Clientes do painel (F24; 3661): a leitura de CONTATO (telefone, e-mail)
 * não sai mais pela API direta. Ela passa pela função do servidor
 * public.brizu_lista_de_clientes, com teto e registro de volume (item 1.192). A
 * função pagina (até 50), busca por nome ou telefone e devolve o contato; os
 * indicadores (segmento, LTV, visitas...) continuam na view client_intelligence,
 * que já não expõe telefone. O nome segue legível pela tabela (agenda e comanda).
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

/** Indicadores da view (sem telefone desde a 3661; o telefone vem na ficha). */
export type IndicadorDoCliente = {
  client_id: string | null;
  name: string | null;
  reliability_score: number | null;
  ltv: number | string | null;
  ticket_medio: number | string | null;
  visits: number | null;
  last_visit: string | null;
  segment: string | null;
};

/** Cursor da lista "Todos" (created_at, id) ou de um segmento (ltv, client_id). */
export type Cursor =
  | { tipo: "ficha"; created_at: string; id: string }
  | { tipo: "segmento"; ltv: string; client_id: string };

export type Pagina = {
  fichas: FichaDaLista[];
  indicadores: IndicadorDoCliente[];
  proximo: Cursor | null;
  /** As fichas vieram, mas os indicadores falharam (a tela avisa). */
  indicadoresFalharam?: boolean;
};

const COLUNAS_DO_INDICADOR =
  "client_id, name, reliability_score, ltv, ticket_medio, visits, last_visit, segment";

type Cliente = typeof supabase;
type Resposta<T> = { data: T[] | null; error: { message: string } | null };
type RespostaDeContagem = { count: number | null; error: { message: string } | null };
type RespostaDaLista = {
  data: { fichas: FichaDaLista[]; proximo: Cursor | null; total: number } | null;
  error: { message: string } | null;
};

/**
 * O filtro da busca, para a TELA decidir o que mostrar (a filtragem real é no
 * servidor). `semBusca`: menos de 2 caracteres. `nada`: só símbolos (não acha
 * nada, e não é a lista inteira). O servidor segue a mesma régua.
 */
export function filtroDaBusca(
  busca: string,
): { tipo: "semBusca" } | { tipo: "nada" } | { tipo: "filtro"; filtro: string } {
  const texto = busca.trim();
  if (!texto) return { tipo: "semBusca" };
  if (!temLetraOuNumero(texto)) return { tipo: "nada" };
  if (texto.length < MINIMO_DA_BUSCA) return { tipo: "semBusca" };
  const filtro = filtroContemTexto(
    busca,
    ["name", "phone"],
    pareceTelefone(busca) ? { colunaTelefone: "phone" } : {},
  );
  return filtro ? { tipo: "filtro", filtro } : { tipo: "nada" };
}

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
 * Uma página da lista, pela função do servidor (contato com teto e registro). As
 * fichas já vêm na ordem certa ("Todos": mais novas primeiro; num segmento: maior
 * gasto). Os indicadores vêm da view para as fichas desta página.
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
  const r = (await cliente.rpc("brizu_lista_de_clientes", {
    _shop_id: args.shopId,
    _segmento: args.segmento,
    _busca: args.busca,
    _cursor: args.cursor,
    _tamanho: tamanho,
  })) as unknown as RespostaDaLista;
  if (r.error || !r.data) throw new Error("Não foi possível carregar os clientes.");
  const fichas = r.data.fichas ?? [];
  const proximo = r.data.proximo ?? null;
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

/** Total exato da lista (com a busca), sem trazer contato (tamanho 0 na função). */
export async function contarClientes(
  args: { shopId: string; segmento: Segmento | null; busca: string },
  cliente: Cliente = supabase,
): Promise<number> {
  const r = (await cliente.rpc("brizu_lista_de_clientes", {
    _shop_id: args.shopId,
    _segmento: args.segmento,
    _busca: args.busca,
    _cursor: null,
    _tamanho: 0,
  })) as unknown as RespostaDaLista;
  if (r.error || !r.data || typeof r.data.total !== "number") {
    throw new Error("Não foi possível contar os clientes.");
  }
  return r.data.total;
}

/**
 * Contagem de cada segmento, para os chips. Uma contagem por segmento no
 * servidor (a view não tem contato: segue direto).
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
 * O programa de pontos e cashback está em uso na loja (PH-09)? Conta recompensa
 * ativa e saldos acima de zero (colunas sem contato: seguem diretas).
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
