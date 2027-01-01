/**
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`: um arquivo de componente que também
 * exporta função/constante derruba o Fast Refresh do módulo inteiro.
 */
export function moneyCents(v: unknown): string {
  const n = Number(v ?? 0) / 100;
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
