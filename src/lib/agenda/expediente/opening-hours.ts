const DAY_ALIASES: Record<string, { index: number; label: string }> = {
  mon: { index: 0, label: "Segunda-feira" },
  monday: { index: 0, label: "Segunda-feira" },
  seg: { index: 0, label: "Segunda-feira" },
  segunda: { index: 0, label: "Segunda-feira" },
  segunda_feira: { index: 0, label: "Segunda-feira" },
  tue: { index: 1, label: "Terça-feira" },
  tuesday: { index: 1, label: "Terça-feira" },
  ter: { index: 1, label: "Terça-feira" },
  terca: { index: 1, label: "Terça-feira" },
  terca_feira: { index: 1, label: "Terça-feira" },
  wed: { index: 2, label: "Quarta-feira" },
  wednesday: { index: 2, label: "Quarta-feira" },
  qua: { index: 2, label: "Quarta-feira" },
  quarta: { index: 2, label: "Quarta-feira" },
  quarta_feira: { index: 2, label: "Quarta-feira" },
  thu: { index: 3, label: "Quinta-feira" },
  thursday: { index: 3, label: "Quinta-feira" },
  qui: { index: 3, label: "Quinta-feira" },
  quinta: { index: 3, label: "Quinta-feira" },
  quinta_feira: { index: 3, label: "Quinta-feira" },
  fri: { index: 4, label: "Sexta-feira" },
  friday: { index: 4, label: "Sexta-feira" },
  sex: { index: 4, label: "Sexta-feira" },
  sexta: { index: 4, label: "Sexta-feira" },
  sexta_feira: { index: 4, label: "Sexta-feira" },
  sat: { index: 5, label: "Sábado" },
  saturday: { index: 5, label: "Sábado" },
  sab: { index: 5, label: "Sábado" },
  sabado: { index: 5, label: "Sábado" },
  sun: { index: 6, label: "Domingo" },
  sunday: { index: 6, label: "Domingo" },
  dom: { index: 6, label: "Domingo" },
  domingo: { index: 6, label: "Domingo" },
};

function normalizeDay(day: string): string {
  return day
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[\s-]+/g, "_");
}

export function formatOpeningDay(day: string): string {
  const normalized = normalizeDay(day);
  const known = DAY_ALIASES[normalized];
  if (known) return known.label;

  const fallback = day.trim().replace(/_/g, " ");
  return fallback ? fallback.charAt(0).toLocaleUpperCase("pt-BR") + fallback.slice(1) : "Dia";
}

export function sortOpeningHours(hours: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(hours)
    .map(([day, value], position) => ({
      day,
      value,
      position,
      index: DAY_ALIASES[normalizeDay(day)]?.index ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.index - b.index || a.position - b.position)
    .map(({ day, value }) => [day, value]);
}
