import { supabase } from "@/integrations/supabase/client";
import { lerTodasAsPaginas, type RespostaDaPagina } from "@/lib/comum/leitura-paginada";
import { hojeNaLoja, instanteNaLoja, somarDias } from "@/lib/shop-clock";

/**
 * Janela dos últimos `dias` dias NO RELÓGIO DA LOJA, contando hoje: de 00:00
 * do primeiro dia até `agora`. É a mesma para o gráfico, a taxa de faltas e o
 * card "Sinal e faltas" (7 dias = 7 datas, nunca 8).
 */
export function janelaDoPeriodo(dias: number, agora: Date = new Date()) {
  const hoje = hojeNaLoja(agora);
  const primeiroDia = somarDias(hoje, -(dias - 1));
  return { hoje, primeiroDia, desde: instanteNaLoja(primeiroDia, "00:00"), ate: agora };
}

// price: numeric do PostgREST pode chegar como texto; quem soma usa Number()
export type AtendimentoDoPeriodo = {
  id: string;
  starts_at: string;
  price: number | string | null;
  status: string;
};

/**
 * Atendimentos da loja no período do Início (F14a/F14b), de `desde` até `ate`
 * (o "agora": o futuro não entra nas faltas nem no faturamento).
 *
 * O PostgREST corta cada resposta em 1000 linhas: 90 dias de uma loja
 * movimentada passam disso. Lê por cursor (starts_at, id), como a Agenda;
 * qualquer página que falhe vira erro, nunca uma lista cortada.
 */
export async function lerAtendimentosDoPeriodo(
  shopId: string,
  desde: Date,
  ate: Date,
  cliente: typeof supabase = supabase,
): Promise<AtendimentoDoPeriodo[]> {
  const lido = await lerTodasAsPaginas<AtendimentoDoPeriodo>((depoisDe, tamanho) => {
    let q = cliente
      .from("appointments")
      .select("id, starts_at, price, status")
      .eq("shop_id", shopId)
      .gte("starts_at", desde.toISOString())
      .lte("starts_at", ate.toISOString());
    if (depoisDe) {
      q = q
        .gte("starts_at", depoisDe.starts_at)
        .or(
          `starts_at.gt."${depoisDe.starts_at}",and(starts_at.eq."${depoisDe.starts_at}",id.gt.${depoisDe.id})`,
        );
    }
    return q
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho) as unknown as PromiseLike<RespostaDaPagina<AtendimentoDoPeriodo>>;
  });
  if (lido.tipo !== "ok") throw new Error("Erro ao carregar histórico");
  return lido.linhas;
}

/**
 * Taxa de falta (%): faltas sobre quem devia ter vindo (concluídos + faltas).
 * Cancelado e pendente não entram.
 */
export function taxaDeFaltas(linhas: readonly { status: string }[]): number {
  const faltas = linhas.filter((a) => a.status === "no_show").length;
  const total = faltas + linhas.filter((a) => a.status === "completed").length;
  return total === 0 ? 0 : (faltas / total) * 100;
}
