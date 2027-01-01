/**
 * Recebimentos de clientes — dados REAIS (server-authoritative).
 *
 * Substitui o `mockPayments` e os KPIs hardcoded que existiam em
 * `routes/_authenticated/admin/financeiro.recebimentos.tsx` (PRODUCTION_FAKE_DATA).
 *
 * Fonte de verdade: tabela `comandas` (ticket do cliente) + `clients` (nome),
 * lidas por RPCs só da dona (brizu_financeiro_recebimentos_lista e
 * brizu_financeiro_recebimentos_kpis), que conferem a dona na mesma instrução
 * da leitura. A checagem explícita (`brizu_dona_da_loja`) antes de tudo
 * continua para dar a mensagem certa (sem acesso x falha técnica).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { hojeNaLoja, inicioDoMes, instanteNaLoja, somarDias } from "@/lib/shop-clock";
import { limparTexto } from "@/lib/infra/limpar-dado-pessoal";

type ReceiptStatus = "PAID" | "PENDING" | "CANCELED";

export type CustomerReceipt = {
  id: string;
  customer: string | null;
  paymentMethod: string | null;
  amountCents: number;
  status: ReceiptStatus;
  date: string;
  itemsSummary: string | null;
};

type CustomerReceiptsResult = {
  receipts: CustomerReceipt[];
  /**
   * Somas das comandas fechadas. null quando não puderam ser somadas por
   * inteiro (erro ou comanda fechada sem data): a lista vem assim mesmo, e a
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

/** 00:00 do dia `dataISO` no relógio da loja (`fuso`), como instante ISO. */
const inicioDoDia = (dataISO: string, fuso: string) =>
  instanteNaLoja(dataISO, "00:00", fuso).toISOString();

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
    // predicado das telas do Financeiro. Antes bastava ser membro,
    // e a recepção ou um profissional chamando a função direto via valores e
    // indicadores da loja (PLANO-BRIZU 2.3j).
    const { data: ehDona, error: erroDona } = await context.supabase.rpc("brizu_dona_da_loja", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    // falha técnica da checagem NÃO é "não é a dona": a dona veria "restrito"
    // por uma queda do banco (PLANO-BRIZU 2.3k)
    if (erroDona) {
      console.error("[recebimentos] checagem da dona falhou", {
        shop_id: data.shopId,
        motivo: limparTexto(erroDona.message),
      });
      throw new Error("Não foi possível conferir o acesso ao financeiro agora. Tente de novo.");
    }
    if (ehDona !== true) {
      throw new Error("forbidden: financeiro é restrito ao dono da loja");
    }

    const limit = data.limit ?? 100;
    // períodos no RELÓGIO DA LOJA (antes: o relógio do servidor, que em UTC
    // vira o dia às 21h de Brasília)
    const fuso = await lerFusoDaLoja(context.supabase, data.shopId).catch(() => {
      console.error("[recebimentos] relógio da loja não lido", { shop_id: data.shopId });
      throw new Error("Não foi possível carregar os recebimentos agora. Tente de novo.");
    });
    const hoje = hojeNaLoja(new Date(), fuso);
    const janela = inicioDoDia(somarDias(hoje, -90), fuso);
    type Linha = {
      id: string;
      status: string;
      total_cents: number | null;
      payment_method: string | null;
      opened_at: string;
      closed_at: string | null;
      cliente: string | null;
    };
    // comandas da janela em ordem (opened_at, id) DECRESCENTE, depois do cursor,
    // pela RPC brizu_financeiro_recebimentos_lista (migração 20261124002680):
    // ela reconfere a dona na MESMA instrução da leitura, a cada página (antes a
    // checagem acima e a leitura pela RLS de comandas eram chamadas separadas;
    // PLANO-BRIZU R24)
    const lerRecentes = async (cursor: Linha | null, quantas: number) => {
      const r = await context.supabase.rpc("brizu_financeiro_recebimentos_lista", {
        _shop_id: data.shopId,
        _desde: janela,
        _cursor_aberta: cursor?.opened_at ?? null,
        _cursor_id: cursor?.id ?? null,
        _limite: quantas,
      });
      // o erro do banco fica no log; para a tela vai só uma frase. 42501: a
      // pessoa deixou de ser a dona entre a checagem acima e esta página
      if (r.error) {
        if (r.error.code === "42501") {
          throw new Error("forbidden: financeiro é restrito ao dono da loja");
        }
        console.error("[recebimentos] lista falhou", {
          shop_id: data.shopId,
          codigo: r.error.code ?? null,
          motivo: limparTexto(r.error.message),
        });
        throw new Error("Não foi possível carregar os recebimentos agora. Tente de novo.");
      }
      if (!Array.isArray(r.data)) {
        console.error("[recebimentos] lista sem linhas na resposta", { shop_id: data.shopId });
        throw new Error("Não foi possível carregar os recebimentos agora. Tente de novo.");
      }
      return r.data as Linha[];
    };

    // busca sem acento e sem caixa, pelo nome do cliente, pelo código gravado do
    // método (cash) e pelo nome que a tela mostra (Dinheiro): "dinheiro" e
    // "credito" acham (PLANO-BRIZU 2.3d)
    const normalizar = (s: string) =>
      s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
    const search = data.search ? normalizar(data.search) : undefined;
    const paraRecibo = (r: Linha): CustomerReceipt => {
      return {
        id: r.id,
        customer: r.cliente ?? null,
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
    // relógio da loja, até 00:00 de amanhã (comanda com data no futuro não
    // entra). Somados NO BANCO pela RPC brizu_financeiro_recebimentos_kpis
    // (migração 20261124002160), que confere a dona e soma numa instrução só:
    // as três somas e a comanda fechada sem data vêm do MESMO snapshot
    // (PLANO-BRIZU 2.3k; antes eram até 61 páginas somadas aqui, sem snapshot).
    // Erro ou comanda fechada sem data: indicadores nulos ("Indisponível" na
    // tela), nunca um total menor que o real; a lista não depende deles.
    let kpis: CustomerReceiptsResult["kpis"] = null;
    const soma = await context.supabase.rpc("brizu_financeiro_recebimentos_kpis", {
      _shop_id: data.shopId,
      _hoje: inicioDoDia(hoje, fuso),
      _semana: inicioDoDia(somarDias(hoje, -6), fuso),
      _mes: inicioDoDia(inicioDoMes(hoje), fuso),
      _ate: inicioDoDia(somarDias(hoje, 1), fuso),
    });
    const linha = soma.data?.[0];
    let motivo: string | null = null;
    if (soma.error) motivo = limparTexto(soma.error.message);
    else if (!linha) motivo = "a soma não devolveu linha";
    // o id vai no log para a comanda poder ser corrigida
    else if (linha.fechada_sem_data)
      motivo = `comanda fechada sem data de fechamento (id ${linha.fechada_sem_data})`;
    else
      kpis = {
        todayCents: Number(linha.hoje_cents),
        weekCents: Number(linha.semana_cents),
        monthCents: Number(linha.mes_cents),
      };
    if (motivo)
      console.error("[recebimentos] indicadores indisponíveis", { shop_id: data.shopId, motivo });

    return {
      receipts,
      kpis,
      truncated: truncatedBy !== null,
      truncatedBy,
    };
  });
