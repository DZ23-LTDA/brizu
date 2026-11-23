/**
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`: um arquivo de componente que também
 * exporta função/constante derruba o Fast Refresh do módulo inteiro.
 */
export function formatBusyRange(startIso: string, endIso: string): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${fmt(startIso)}–${fmt(endIso)}`;
}
