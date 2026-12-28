/**
 * Ramos de atividade do Brizu (beleza, estética e bem-estar com atendimento individual
 * e hora marcada). Não há turma, vaga por aula nem matrícula: ramos desse tipo não existem.
 *
 * Fonte única no app. O banco aceita exatamente esta lista em `shops.ramos`
 * (constraint `shops_ramos_validos`: migração 20261124000400_brizu_ramos, e a
 * 20261124003095, que tirou aulas e cursos) e há teste conferindo que as duas listas
 * são iguais. Os ids são os mesmos do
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
  "holistico",
] as const;

export type RamoId = (typeof RAMO_IDS)[number];

type GrupoRamo = "beleza" | "estetica" | "corpo";

export type Ramo = {
  id: RamoId;
  /** Nome curto mostrado em filtros e etiquetas. */
  nome: string;
  /** Nome completo usado no cadastro. */
  descricao: string;
  grupo: GrupoRamo;
  /** Como a Sofia chama o lugar, com o artigo. */
  lugar: string;
  /** Como a Sofia e o painel chamam quem é atendido. Ausente = "cliente". */
  pessoa?: "paciente" | "aluno";
  /**
   * Pode aparecer como cartão ou chip da vitrine pública? Padrão: sim. `false` tira o
   * ramo só da vitrine (os chips da busca usam `segmentosNaVitrine`; os cartões da home
   * são conferidos pelo contrato em tests/unit/vitrine-individual.test.ts): ele segue
   * no cadastro, no banco e na busca por texto, porque uma loja desses ramos pode
   * vender atendimento individual com hora marcada.
   */
  naVitrine?: boolean;
};

/** Aviso do cadastro nos ramos que o Brizu não vende na vitrine (sem promessa futura). */
export const NOTA_RAMO_FORA_DA_VITRINE =
  "Funciona para atendimento individual com hora marcada, sem turmas nem matrículas. Clientes acham você pela busca e pelo seu link; os filtros por ramo do site não mostram este.";

/** Grupos de ramos que o cadastro mostra, cada um com os seus ramos. */
export function gruposParaEscolher(): { id: GrupoRamo; nome: string; ramos: Ramo[] }[] {
  return GRUPOS_RAMO.map((g) => ({ ...g, ramos: RAMOS.filter((r) => r.grupo === g.id) })).filter(
    (g) => g.ramos.length > 0,
  );
}

/** O ramo aparece na vitrine pública? (ausente = sim) */
export function ramoNaVitrine(ramo: Pick<Ramo, "naVitrine">): boolean {
  return ramo.naVitrine !== false;
}

export const GRUPOS_RAMO: readonly { id: GrupoRamo; nome: string }[] = [
  { id: "beleza", nome: "Beleza" },
  { id: "estetica", nome: "Estética e saúde" },
  { id: "corpo", nome: "Corpo, movimento e bem-estar" },
];

export const RAMOS: readonly Ramo[] = [
  {
    id: "barbearia",
    nome: "Barbearia",
    descricao: "Barbearia",
    grupo: "beleza",
    lugar: "a barbearia",
  },
  { id: "salao", nome: "Salão", descricao: "Salão (cabelo)", grupo: "beleza", lugar: "o salão" },
  {
    id: "nails",
    nome: "Unhas",
    descricao: "Unhas (manicure e pedicure)",
    grupo: "beleza",
    lugar: "o espaço",
  },
  {
    id: "cilios",
    nome: "Cílios e sobrancelha",
    descricao: "Cílios e sobrancelha",
    grupo: "beleza",
    lugar: "o estúdio",
  },
  {
    id: "maquiagem",
    nome: "Maquiagem",
    descricao: "Maquiagem",
    grupo: "beleza",
    lugar: "o estúdio",
  },
  {
    id: "depilacao",
    nome: "Depilação",
    descricao: "Depilação (cera e laser)",
    grupo: "beleza",
    lugar: "o espaço",
  },
  {
    id: "micro",
    nome: "Micropigmentação",
    descricao: "Micropigmentação",
    grupo: "beleza",
    lugar: "o estúdio",
  },
  {
    id: "bronze",
    nome: "Bronzeamento",
    descricao: "Bronzeamento",
    grupo: "beleza",
    lugar: "o espaço",
  },
  {
    id: "tattoo",
    nome: "Tattoo e piercing",
    descricao: "Tattoo e piercing",
    grupo: "beleza",
    lugar: "o estúdio",
  },
  {
    id: "estetica",
    nome: "Estética e spa",
    descricao: "Estética e spa",
    grupo: "estetica",
    lugar: "o espaço",
  },
  {
    id: "clinica",
    nome: "Clínica estética",
    descricao: "Harmonização e clínica estética",
    grupo: "estetica",
    lugar: "a clínica",
    pessoa: "paciente",
  },
  {
    id: "podologia",
    nome: "Podologia",
    descricao: "Podologia",
    grupo: "estetica",
    lugar: "o consultório",
    pessoa: "paciente",
  },
  {
    id: "massagem",
    nome: "Massagem",
    descricao: "Massagem e bem-estar",
    grupo: "corpo",
    lugar: "o espaço",
  },
  {
    id: "academia",
    nome: "Pilates e personal",
    descricao: "Pilates, personal e treino individual com hora marcada",
    grupo: "corpo",
    lugar: "a academia",
    pessoa: "aluno",
    naVitrine: false,
  },
  {
    id: "holistico",
    nome: "Terapias integrativas",
    descricao: "Terapias integrativas (reiki, acupuntura)",
    grupo: "corpo",
    lugar: "o espaço",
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

/** A palavra que vale para todos os ramos da empresa; se discordam (ou não há ramo), a neutra. */
const comum = <T extends string>(palavras: T[], neutra: T): T =>
  new Set(palavras).size === 1 ? palavras[0]! : neutra;

/** Como chamar o lugar e quem é atendido: um salão que também é barbearia vira "o estabelecimento". */
export function vocabularioDaEmpresa(valor: readonly unknown[] | null | undefined): {
  lugar: string;
  pessoa: NonNullable<Ramo["pessoa"]> | "cliente";
} {
  const ramos = ramosDaEmpresa(valor);
  return {
    lugar: comum(
      ramos.map((r) => r.lugar),
      "o estabelecimento",
    ),
    pessoa: comum(
      ramos.map((r) => r.pessoa ?? "cliente"),
      "cliente",
    ),
  };
}

/** "Salão · Unhas · Pilates e personal" — para mostrar os ramos numa linha. */
export function nomesDosRamos(valor: readonly unknown[] | null | undefined): string {
  const nomes = ramosDaEmpresa(valor).map((r) => r.nome);
  // Separador "·": nomes como "Pilates e personal" já têm "e" e ficariam ambíguos.
  return nomes.join(" · ");
}

/** Texto pronto ou template (`doRamo\`…\``). No template, só a parte escrita aqui muda; o valor encaixado, nunca. */
export type TextoDoRamo = (texto: string | TemplateStringsArray, ...valores: unknown[]) => string;

function comPalavra(palavra: string): TextoDoRamo {
  // {cliente} é a variável que a dona escreve nas mensagens: fica como está. O caractere de antes entra na busca porque
  // o Safari anterior ao 16.4 não lê (?<!…) e deixaria de carregar o arquivo inteiro
  const trocar = (texto: string) =>
    texto.replace(
      /(^|[^\p{L}\w{./_-])(c)liente(s?)(?![\p{L}\w}_-])/giu,
      (_, antes: string, c: string, s: string) =>
        antes + (c === "C" ? palavra[0]!.toUpperCase() + palavra.slice(1) : palavra) + s,
    );
  return (texto, ...valores) =>
    typeof texto === "string"
      ? trocar(texto)
      : texto
          .map((parte, i) => trocar(parte) + (i < valores.length ? String(valores[i]) : ""))
          .join("");
}

const TEXTOS = {
  cliente: comPalavra("cliente"),
  paciente: comPalavra("paciente"),
  aluno: comPalavra("aluno"),
};

/**
 * Troca "cliente" pela palavra que vale para todos os ramos marcados: paciente ou aluno; se eles discordam, ou sem ramo,
 * cliente mesmo. Mensagem de erro e de recusa não passa por aqui: continua dizendo "cliente", que vale nos 15 ramos.
 * Só esta palavra muda por ramo. "Atendimento" e "profissional" são fixos nos 15: "sessão" já é a do pacote, a do caixa e a
 * do login, e nome de ofício daria a alguém um título que a pessoa pode não ter.
 * Escreva a frase com "o cliente": as três palavras aceitam o mesmo artigo e fazem o plural com "s". A mesma palavra
 * devolve sempre a mesma função, então ela pode entrar na lista de dependências de um efeito.
 */
export function textoDoRamo(ramos: readonly unknown[] | null | undefined): TextoDoRamo {
  return TEXTOS[vocabularioDaEmpresa(ramos).pessoa];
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
  holistico: "terapias",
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
