// Tipos compartilhados de slot. Motor oficial: computeShopAvailability.
// O cálculo paralelo (buildSlots) foi removido — não pode haver motor alternativo.

export type BusyRange = { starts_at: string; ends_at: string };

export type Slot = {
  start: Date;
  end: Date;
  iso: string; // ISO start
  label: string; // HH:mm
};
