/** "dd/mm/aaaa" de uma data (só dia ou instante); "Sem visita" quando não há ou não lê. */
export function dataCurta(iso: string | null): string {
  if (!iso) return "Sem visita";
  const soData = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (soData) return `${soData[3]}/${soData[2]}/${soData[1]}`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Sem visita" : d.toLocaleDateString("pt-BR");
}
