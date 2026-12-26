import { diaNaLoja, somarDias } from "@/lib/shop-clock";

type LinhaDeFaturamento = {
  starts_at: string;
  price: number | string | null;
  status: string;
};
export type FaturamentoDoDia = { date: string; amount: number };

/**
 * Faturamento por dia do período (Início do painel, F14b): soma o preço dos
 * atendimentos FINALIZADOS no dia DA LOJA (`fuso`) em que começaram (não no dia UTC:
 * um atendimento às 22h de Brasília é do mesmo dia, não do seguinte) e devolve
 * todos os dias de `primeiroDia` a `ultimoDia`, inclusive os sem faturamento
 * (o gráfico não pode pular dia vazio).
 */
export function faturamentoPorDia(
  linhas: readonly LinhaDeFaturamento[],
  primeiroDia: string,
  ultimoDia: string,
  fuso: string,
): FaturamentoDoDia[] {
  const porDia = new Map<string, number>();
  for (let d = primeiroDia; d <= ultimoDia; d = somarDias(d, 1)) porDia.set(d, 0);
  for (const l of linhas) {
    if (l.status !== "completed") continue;
    const dia = diaNaLoja(l.starts_at, fuso);
    if (!porDia.has(dia)) continue;
    const valor = Number(l.price ?? 0);
    porDia.set(dia, (porDia.get(dia) ?? 0) + (Number.isFinite(valor) ? valor : 0));
  }
  return [...porDia.entries()].map(([date, amount]) => ({ date, amount }));
}
