/**
 * Pure parser for AppBarber CSV rows ({url, path, text}).
 * Format example:
 *   text = "5.0Barbearia ZiguiRua Vereador Vitório Cassiano , 86 - 12403600 Loteamento Residencial Carangola - Pindamonhangaba/SP"
 * No server-only deps — safe to import from anywhere.
 */

const BR_UFS = new Set([
  "AC",
  "AL",
  "AP",
  "AM",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MT",
  "MS",
  "MG",
  "PA",
  "PB",
  "PR",
  "PE",
  "PI",
  "RJ",
  "RN",
  "RS",
  "RO",
  "RR",
  "SC",
  "SP",
  "SE",
  "TO",
]);

const STREET_RE =
  /(Rua|Avenida|Av\.|Travessa|Tv\.|Alameda|Praça|Praca|Rodovia|Rod\.|Estrada|Largo|Quadra|R\. |BR-?\d+)\s/;

export type AppBarberParsed = {
  rating: number | null;
  name: string;
  address: string | null;
  neighborhood: string | null;
  zip: string | null;
  city: string | null;
  state: string | null;
  isBrazil: boolean;
};

export function parseAppBarberText(rawText: string | null | undefined): AppBarberParsed | null {
  if (!rawText) return null;
  const text = String(rawText).replace(/\s+/g, " ").trim();
  if (!text) return null;

  const ratingM = text.match(/^(\d\.\d)/);
  const rating = ratingM ? Number(ratingM[1]) : null;
  const rest = ratingM ? text.slice(ratingM[0].length) : text;

  const sm = rest.match(STREET_RE);
  if (!sm || sm.index === undefined) {
    return {
      rating,
      name: rest.trim().slice(0, 120),
      address: null,
      neighborhood: null,
      zip: null,
      city: null,
      state: null,
      isBrazil: false,
    };
  }

  const name = rest.slice(0, sm.index).trim().slice(0, 120);
  const addr = rest.slice(sm.index).trim();

  const tail = addr.match(/(\d{5}-?\d{3})\s+(.+?)\s+-\s+(.+?)\/([A-Z]{2})\s*$/);
  let zip: string | null = null;
  let neighborhood: string | null = null;
  let city: string | null = null;
  let state: string | null = null;
  let addressOnly = addr;
  if (tail) {
    zip = tail[1].replace(/\D/g, "").replace(/^(\d{5})(\d{3})$/, "$1-$2");
    neighborhood = tail[2].trim();
    city = tail[3].trim();
    state = tail[4].trim().toUpperCase();
    addressOnly = addr
      .slice(0, tail.index)
      .replace(/\s*-\s*$/, "")
      .trim();
  }

  return {
    rating,
    name,
    address: addressOnly || null,
    neighborhood,
    zip,
    city,
    state,
    isBrazil: !!(state && BR_UFS.has(state)),
  };
}
