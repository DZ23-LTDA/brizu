// Tipos compartilhados de slot. Motor oficial: computeShopAvailability.
// O cálculo paralelo (buildSlots) foi removido — não pode haver motor alternativo.

export type BusyRange = { starts_at: string; ends_at: string };

export type Slot = {
  start: Date;
  end: Date;
  iso: string; // ISO start
  label: string; // HH:mm
};

export function dayBounds(date: Date): { startISO: string; endISO: string } {
  const s = new Date(date);
  s.setHours(0, 0, 0, 0);
  const e = new Date(date);
  e.setHours(23, 59, 59, 999);
  return { startISO: s.toISOString(), endISO: e.toISOString() };
}
