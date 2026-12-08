/**
 * Recebimentos de clientes — dados REAIS (server-authoritative).
 *
 * Substitui o `mockPayments` e os KPIs hardcoded que existiam em
 * `routes/_authenticated/admin/financeiro.recebimentos.tsx` (PRODUCTION_FAKE_DATA).
 *
 * Fonte de verdade: tabela `comandas` (ticket do cliente) + `clients` (nome).
 * Isolamento de tenant: RLS via token do usuário + verificação explícita de
 * que o usuário é a dona da loja (`is_shop_primary_owner`) antes de qualquer
 * leitura.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { rotuloMetodoPagamento } from "@/lib/metodo-pagamento";
import { lerTodasAsPaginas } from "@/lib/leitura-paginada";
import { hojeNaLoja, inicioDoMes, instanteNaLoja, somarDias } from "@/lib/shop-clock";

export type ReceiptStatus = "PAID" | "PENDING" | "CANCELED";

export type CustomerReceipt = {
  id: string;
  customer: string | null;
  paymentMethod: string | null;
  amountCents: number;
  status: ReceiptStatus;
  date: string;
  itemsSummary: string | null;
};

export type CustomerReceiptsResult = {
  receipts: CustomerReceipt[];
  /**
   * Somas das comandas fechadas. null quando não puderam ser lidas por inteiro
   * (erro ou loja com comandas demais no período): a lista vem assim mesmo, e a
   * tela mostra "Indisponível", nunca um total menor que o real.
   */
  kpis: { todayCents: number; weekCents: number; monthCents: number } | null;
  /** true quando a lista foi cortada; o motivo está em `truncatedBy`. */
  truncated: boolean;
  /**
   * Por que a lista foi cortada: "limit" = sobraram resultados além do limite;
   * "scan" = a busca parou no teto de páginas antes de percorrer os 90 dias
   * (o que não apareceu pode existir). null quando não foi cortada.
   */
  truncatedBy: "limit" | "scan" | null;
};

function comandaStatusToReceipt(status: string): ReceiptStatus {
  if (status === "closed") return "PAID";
  if (status === "canceled") return "CANCELED";
  return "PENDING";
}

/** 00:00 do dia `dataISO` no relógio da loja, como instante ISO. */
const inicioDoDia = (dataISO: string) => instanteNaLoja(dataISO, "00:00").toISOString();

export const listCustomerReceipts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; search?: string; limit?: number }) =>
    z
      .object({
        shopId: z.string().uuid(),
        search: z.string().trim().max(120).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<CustomerReceiptsResult> => {
    // Autorização explícita: nunca confiar apenas no shopId vindo do cliente.
    // O financeiro é da DONA (OWNER_ONLY_PATHS em rbac-matrix.ts): o mesmo
    // predicado do Financeiro (finance.functions.ts). Antes bastava ser membro,
    // e a recepção ou um profissional chamando a função direto via valores e
    // indicadores da loja (PLANO-BRIZU 2.3j).
    const { data: ehDona, error: erroDona } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (erroDona || ehDona !== true) {
      throw new Error("forbidden: financeiro é restrito ao dono da loja");
    }

    const limit = data.limit ?? 100;
    // períodos no RELÓGIO DA LOJA (antes: o relógio do servidor, que em UTC
    // vira o dia às 21h de Brasília)
    const hoje = hojeNaLoja();
    const janela = inicioDoDia(somarDias(hoje, -90));
    const COLUNAS = "id, status, total_cents, payment_method, opened_at, closed_at, clients(name)";
    type Linha = {
      id: string;
      status: string;
      total_cents: number | null;
      payment_method: string | null;
      opened_at: string;
      closed_at: string | null;
      clients: unknown;
    };
    // comandas da janela em ordem (opened_at, id) DECRESCENTE, depois do cursor
    const lerRecentes = async (cursor: Linha | null, quantas: number) => {
      let consulta = context.supabase
        .from("comandas")
        .select(COLUNAS)
        .eq("shop_id", data.shopId)
        .gte("opened_at", janela);
      if (cursor) {
        // lte é o que o índice comandas_loja_abertura_idx usa para começar no
        // cursor; o or só tira os empates do mesmo instante já lidos
        consulta = consulta
          .lte("opened_at", cursor.opened_at)
          .or(
            `opened_at.lt."${cursor.opened_at}",and(opened_at.eq."${cursor.opened_at}",id.lt."${cursor.id}")`,
          );
      }
      const r = await consulta
        .order("opened_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(quantas);
      if (r.error) throw r.error;
      return (r.data ?? []) as Linha[];
    };

    // busca sem acento e sem caixa, pelo nome do cliente, pelo código gravado do
    // método (cash) e pelo nome que a tela mostra (Dinheiro): "dinheiro" e
    // "credito" acham (PLANO-BRIZU 2.3d)
    const normalizar = (s: string) =>
      s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
    const search = data.search ? normalizar(data.search) : undefined;
    const paraRecibo = (r: Linha): CustomerReceipt => {
      const client = r.clients as { name: string | null } | null;
      return {
        id: r.id,
        customer: client?.name ?? null,
        paymentMethod: r.payment_method ?? null,
        amountCents: Number(r.total_cents ?? 0),
        status: comandaStatusToReceipt(String(r.status)),
        date: (r.closed_at ?? r.opened_at) as string,
        itemsSummary: null,
      };
    };
    const casa = (r: CustomerReceipt) =>
      !search ||
      normalizar(r.customer ?? "").includes(search) ||
      normalizar(r.paymentMethod ?? "").includes(search) ||
      (r.paymentMethod !== null &&
        normalizar(rotuloMetodoPagamento(r.paymentMethod)).includes(search));

    let receipts: CustomerReceipt[];
    let truncatedBy: CustomerReceiptsResult["truncatedBy"] = null;
    if (!search) {
      // sem busca: as `limit` mais recentes, como antes
      const recentes = await lerRecentes(null, limit + 1);
      if (recentes.length > limit) truncatedBy = "limit";
      receipts = recentes.slice(0, limit).map(paraRecibo);
    } else {
      // Com busca: procura na janela INTEIRA de 90 dias, não só nas `limit`
      // mais recentes (antes "dinheiro" não achava o que estava depois do
      // corte — PLANO-BRIZU 2.3h). Páginas por cursor (opened_at, id)
      // decrescente, até juntar limit + 1 resultados ou a página vazia (o fim
      // da janela; não depende do tamanho de página que o servidor devolve);
      // com um teto de páginas, que marca a lista como cortada pela varredura.
      const PAGINA = 1000;
      const MAX_PAGINAS = 20;
      const achados: CustomerReceipt[] = [];
      let cursor: Linha | null = null;
      let esgotou = false;
      for (let n = 0; n < MAX_PAGINAS && achados.length <= limit; n++) {
        const pagina = await lerRecentes(cursor, PAGINA);
        if (pagina.length === 0) {
          esgotou = true;
          break;
        }
        for (const linha of pagina) {
          const recibo = paraRecibo(linha);
          if (casa(recibo)) achados.push(recibo);
        }
        cursor = pagina[pagina.length - 1]!;
      }
      // sobrou resultado: cortada pelo limite; senão, se o teto de páginas
      // parou a leitura antes do fim da janela: cortada pela varredura
      if (achados.length > limit) truncatedBy = "limit";
      else if (!esgotou) truncatedBy = "scan";
      receipts = achados.slice(0, limit);
    }

    // KPIs sobre TODAS as comandas fechadas do período (receita realizada), no
    // relógio da loja. Antes eram somados só sobre as 101 comandas mais
    // recentes da lista e a loja com mais movimento via um total menor sem
    // aviso (PLANO-BRIZU 2.3j). Lidas por cursor (closed_at, id) crescente, no
    // índice comandas_loja_fechadas_cursor_idx, só com id, total e data.
    const inicioHoje = inicioDoDia(hoje);
    const inicioSemana = inicioDoDia(somarDias(hoje, -6));
    const inicioMes = inicioDoDia(inicioDoMes(hoje));
    const desde = inicioSemana < inicioMes ? inicioSemana : inicioMes;
    // fim dos períodos: 00:00 de amanhã na loja. Uma comanda com closed_at no
    // futuro (relógio adiantado, dado errado) não entra em hoje, semana nem mês
    const ate = inicioDoDia(somarDias(hoje, 1));
    type Fechada = { id: string; total_cents: number | null; closed_at: string | null };
    // erro, excesso ou comanda fechada sem data: indicadores nulos
    // ("Indisponível" na tela), nunca um total menor que o real; a lista não
    // depende deles e vem assim mesmo
    let kpis: CustomerReceiptsResult["kpis"] = null;
    let motivo: string | null = null;
    // Comanda fechada SEM closed_at (a coluna aceita nulo) não passa pelo filtro
    // de data abaixo e ficaria de fora da soma sem aviso: se existir alguma, os
    // indicadores não podem ser somados por inteiro. Basta saber se existe uma
    // (limit 1 para no primeiro achado). Conferida ANTES e DEPOIS da soma: uma
    // que apareça durante a leitura também deixa os indicadores nulos. A
    // garantia transacional (CHECK no banco ou soma numa RPC) exige migração.
    const conferirSemData = async (): Promise<string | null> => {
      const r = await context.supabase
        .from("comandas")
        .select("id")
        .eq("shop_id", data.shopId)
        .eq("status", "closed")
        .is("closed_at", null)
        .limit(1);
      if (r.error) return r.error.message ?? String(r.error);
      // o id vai no log para a comanda poder ser corrigida
      const achada = (r.data ?? [])[0] as { id: string } | undefined;
      return achada ? `comanda fechada sem data de fechamento (id ${achada.id})` : null;
    };
    motivo = await conferirSemData();
    const fechadas = motivo
      ? null
      : await lerTodasAsPaginas<Fechada>(
          (depoisDe, tamanho) => {
            let consulta = context.supabase
              .from("comandas")
              .select("id, total_cents, closed_at")
              .eq("shop_id", data.shopId)
              .eq("status", "closed")
              .gte("closed_at", desde)
              .lt("closed_at", ate);
            if (depoisDe) {
              // o filtro gte(closed_at) já tira as sem data; sem ela não há cursor
              if (!depoisDe.closed_at) throw new Error("comanda fechada sem data de fechamento");
              consulta = consulta
                .gte("closed_at", depoisDe.closed_at)
                .or(
                  `closed_at.gt."${depoisDe.closed_at}",and(closed_at.eq."${depoisDe.closed_at}",id.gt."${depoisDe.id}")`,
                );
            }
            return consulta
              .order("closed_at", { ascending: true })
              .order("id", { ascending: true })
              .limit(tamanho);
          },
          { maxLinhas: 60_000 },
        );
    if (fechadas?.tipo === "ok") motivo = await conferirSemData();
    if (fechadas?.tipo === "ok" && !motivo) {
      const porId = new Map(fechadas.linhas.map((c) => [c.id, c]));
      const somaDesde = (inicio: string) => {
        const limite = Date.parse(inicio);
        const fim = Date.parse(ate);
        let total = 0;
        // uma comanda reaberta e fechada de novo durante a leitura reaparece
        // mais à frente no cursor: conta uma vez só (a última leitura)
        for (const c of porId.values()) {
          const t = c.closed_at ? Date.parse(c.closed_at) : NaN;
          if (t >= limite && t < fim) total += Number(c.total_cents ?? 0);
        }
        return total;
      };
      kpis = {
        todayCents: somaDesde(inicioHoje),
        weekCents: somaDesde(inicioSemana),
        monthCents: somaDesde(inicioMes),
      };
    } else {
      if (fechadas && fechadas.tipo !== "ok")
        motivo =
          fechadas.tipo === "erro"
            ? String(
                (fechadas.erro as { message?: unknown } | null)?.message ?? String(fechadas.erro),
              )
            : fechadas.tipo;
      console.error("[recebimentos] indicadores indisponíveis", { shop_id: data.shopId, motivo });
    }

    return {
      receipts,
      kpis,
      truncated: truncatedBy !== null,
      truncatedBy,
    };
  });
