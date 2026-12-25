/** "a 300 m", "a 2,4 km"; sem distância conhecida, null. */
export function formatarDistancia(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km)) return null;
  if (km < 1) return `a ${Math.max(100, Math.round((km * 1000) / 100) * 100)} m`;
  return `a ${km.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`;
}
