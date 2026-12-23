/**
 * Ramos de atividade do Brizu (beleza, estética e bem-estar com atendimento individual
 * e hora marcada). "Aulas" e "Cursos" estão descontinuados (`ativo: false`): continuam
 * aceitos pelo banco e legíveis em loja já gravada, mas o cadastro não os oferece.
 *
 * Fonte única no app. O banco aceita exatamente esta lista em `shops.ramos`
 * (constraint `shops_ramos_validos`, migração 20261124000400_brizu_ramos) e há
 * teste conferindo que as duas listas são iguais. Os ids são os mesmos do
 * questionário do protótipo.
 *
 * Toda empresa do Brizu roda no mesmo motor de regras (`shops.business_type =
 * 'barbearia'`, herdado do Barber). O ramo de verdade é este: muda textos,
 * sugestões de serviço e a vitrine, não as regras de agenda.
 */

export const RAMO_IDS = [
  "barbearia",
  "salao",
  "nails",
  "cilios",
  "estetica",
  "tattoo",
  "massagem",
  "maquiagem",
  "depilacao",
  "micro",
  "clinica",
  "podologia",
  "bronze",
  "academia",
  "aulas",
  "holistico",
  "cursos",
] as const;

export type RamoId = (typeof RAMO_IDS)[number];

export type GrupoRamo = "beleza" | "estetica" | "corpo" | "cursos";

export type Ramo = {
  id: RamoId;
  /** Nome curto mostrado em filtros e etiquetas. */
  nome: string;
  /** Nome completo usado no cadastro. */
  descricao: string;
  grupo: GrupoRamo;
  /** Como chamar o lugar (no singular), para textos do tipo "Esta ___ é sua?". */
  lugar: string;
  /**
   * Pode aparecer como cartão ou chip da vitrine pública? Padrão: sim. `false` tira o
   * ramo só da vitrine (os chips da busca usam `segmentosNaVitrine`; os cartões da home
   * são conferidos pelo contrato em tests/unit/vitrine-individual.test.ts): ele segue
   * no cadastro, no banco e na busca por texto, porque uma loja desses ramos pode
   * vender atendimento individual com hora marcada.
   */
  naVitrine?: boolean;
  /**
   * Ramo descontinuado quando `false`: o cadastro não oferece mais, mas o banco ainda o
   * aceita (constraint shops_ramos_validos), então a entrada fica para a loja já gravada
   * continuar com rótulo e capa. Sai daqui junto com a migração do banco.
   */
  ativo?: boolean;
};

/** Aviso do cadastro nos ramos que o Brizu não vende na vitrine (sem promessa futura). */
export const NOTA_RAMO_FORA_DA_VITRINE =
  "Funciona para atendimento individual com hora marcada. Turmas e matrículas ainda não.";

/** Aviso do cadastro numa loja que já tem um ramo descontinuado (ela pode desmarcá-lo). */
export const NOTA_RAMO_DESCONTINUADO = "Este ramo não é mais oferecido. Você pode desmarcá-lo.";

/** O cadastro ainda oferece o ramo? (ausente = sim) */
export function ramoOferecido(ramo: Pick<Ramo, "ativo">): boolean {
  return ramo.ativo !== false;
}

/**
 * Grupos e ramos que o cadastro mostra: só os oferecidos, mais os descontinuados que a
 * empresa já tem marcados (para ela poder desmarcar). Grupo sem ramo some.
 */
export function gruposParaEscolher(
  jaMarcados: readonly string[] = [],
): { id: GrupoRamo; nome: string; ramos: Ramo[] }[] {
  return GRUPOS_RAMO.map((g) => ({
    ...g,
    ramos: RAMOS.filter((r) => r.grupo === g.id && (ramoOferecido(r) || jaMarcados.includes(r.id))),
  })).filter((g) => g.ramos.length > 0);
}

/** O ramo aparece na vitrine pública? (ausente = sim) */
export function ramoNaVitrine(ramo: Pick<Ramo, "naVitrine">): boolean {
  return ramo.naVitrine !== false;
}

export const GRUPOS_RAMO: readonly { id: GrupoRamo; nome: string }[] = [
  { id: "beleza", nome: "Beleza" },
  { id: "estetica", nome: "Estética e saúde" },
  { id: "corpo", nome: "Corpo, movimento e bem-estar" },
  { id: "cursos", nome: "Cursos e escolas" },
];

export const RAMOS: readonly Ramo[] = [
  {
    id: "barbearia",
    nome: "Barbearia",
    descricao: "Barbearia",
    grupo: "beleza",
    lugar: "barbearia",
  },
  { id: "salao", nome: "Salão", descricao: "Salão (cabelo)", grupo: "beleza", lugar: "salão" },
  {
    id: "nails",
    nome: "Unhas",
    descricao: "Unhas (manicure e pedicure)",
    grupo: "beleza",
    lugar: "espaço",
  },
  {
    id: "cilios",
    nome: "Cílios e sobrancelha",
    descricao: "Cílios e sobrancelha",
    grupo: "beleza",
    lugar: "estúdio",
  },
  { id: "maquiagem", nome: "Maquiagem", descricao: "Maquiagem", grupo: "beleza", lugar: "estúdio" },
  {
    id: "depilacao",
    nome: "Depilação",
    descricao: "Depilação (cera e laser)",
    grupo: "beleza",
    lugar: "espaço",
  },
  {
    id: "micro",
    nome: "Micropigmentação",
    descricao: "Micropigmentação",
    grupo: "beleza",
    lugar: "estúdio",
  },
  {
    id: "bronze",
    nome: "Bronzeamento",
    descricao: "Bronzeamento",
    grupo: "beleza",
    lugar: "espaço",
  },
  {
    id: "tattoo",
    nome: "Tattoo e piercing",
    descricao: "Tattoo e piercing",
    grupo: "beleza",
    lugar: "estúdio",
  },
  {
    id: "estetica",
    nome: "Estética e spa",
    descricao: "Estética e spa",
    grupo: "estetica",
    lugar: "clínica",
  },
  {
    id: "clinica",
    nome: "Clínica estética",
    descricao: "Harmonização e clínica estética",
    grupo: "estetica",
    lugar: "clínica",
  },
  {
    id: "podologia",
    nome: "Podologia",
    descricao: "Podologia",
    grupo: "estetica",
    lugar: "consultório",
  },
  {
    id: "massagem",
    nome: "Massagem",
    descricao: "Massagem e bem-estar",
    grupo: "corpo",
    lugar: "espaço",
  },
  {
    id: "academia",
    nome: "Pilates e personal",
    descricao: "Pilates, personal e treino individual com hora marcada",
    grupo: "corpo",
    lugar: "academia",
    naVitrine: false,
  },
  {
    id: "aulas",
    nome: "Aulas",
    descricao: "Dança, lutas, meditação e hidro",
    grupo: "corpo",
    lugar: "estúdio",
    naVitrine: false,
    ativo: false,
  },
  {
    id: "holistico",
    nome: "Terapias integrativas",
    descricao: "Terapias integrativas (reiki, acupuntura)",
    grupo: "corpo",
    lugar: "espaço",
  },
  {
    id: "cursos",
    nome: "Cursos",
    descricao: "Cursos e escola de beleza",
    grupo: "cursos",
    lugar: "escola",
    naVitrine: false,
    ativo: false,
  },
];

const POR_ID = new Map<string, Ramo>(RAMOS.map((r) => [r.id, r]));

function ehRamo(valor: unknown): valor is RamoId {
  return typeof valor === "string" && POR_ID.has(valor);
}

/** Ramos válidos de uma empresa, sem repetidos e na ordem (o primeiro é o principal). */
export function ramosDaEmpresa(valor: readonly unknown[] | null | undefined): Ramo[] {
  const vistos = new Set<string>();
  const lista: Ramo[] = [];
  for (const item of valor ?? []) {
    if (!ehRamo(item) || vistos.has(item)) continue;
    vistos.add(item);
    lista.push(POR_ID.get(item)!);
  }
  return lista;
}

/** Ramo principal, ou `null` se a empresa ainda não tem ramo válido. */
export function ramoPrincipal(valor: readonly unknown[] | null | undefined): Ramo | null {
  return ramosDaEmpresa(valor)[0] ?? null;
}

/** "Salão · Unhas · Pilates e personal" — para mostrar os ramos numa linha. */
export function nomesDosRamos(valor: readonly unknown[] | null | undefined): string {
  const nomes = ramosDaEmpresa(valor).map((r) => r.nome);
  // Separador "·": nomes como "Pilates e personal" já têm "e" e ficariam ambíguos.
  return nomes.join(" · ");
}

/** Foto de categoria (public/marketing/brizu) para cada ramo que tem uma. */
const FOTO_DO_RAMO: Partial<Record<RamoId, string>> = {
  barbearia: "barbearia",
  salao: "salao",
  nails: "unhas",
  estetica: "estetica",
  tattoo: "tattoo",
  massagem: "massagem",
  academia: "pilates",
  aulas: "danca",
  holistico: "terapias",
  cursos: "cursos",
};

/**
 * Capa padrão de uma empresa sem foto: a foto do ramo principal; se o ramo
 * não tem foto própria, a foto geral do Brizu. Nunca arte de outra marca.
 */
export function capaPadraoDaEmpresa(valor: readonly unknown[] | null | undefined): string {
  const principal = ramosDaEmpresa(valor)[0];
  const foto = principal ? FOTO_DO_RAMO[principal.id] : undefined;
  return `/marketing/brizu/${foto ?? "hero-900"}.webp`;
}
