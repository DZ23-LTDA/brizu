/**
 * Ficha do cliente por blocos fixos, ligados aos ramos da loja (`shops.ramos`).
 *
 * Os blocos moram no código, não no banco: cada loja não monta perguntas de saúde
 * sozinha, e o alerta de saúde do cartão da agenda só funciona com campo estruturado
 * (texto livre não dispara alerta). O que a ficha grava é um objeto em
 * `aesthetic_anamnesis.answers`:
 *   { versao_formulario: 1, blocos: { saude: {...}, pele: {...} } }
 * Cada preenchimento é uma linha nova (a ficha é imutável); a vigente é a mais nova.
 *
 * Quem lê o conteúdo é decidido no banco (RPC por papel). Este arquivo só diz quais
 * blocos o ramo tem, como validar as respostas e quais alertas elas geram.
 */
import { z } from "zod";

import { RAMO_IDS, type RamoId } from "@/lib/loja/ramos";

export const VERSAO_FORMULARIO = 1;

export const BLOCO_IDS = [
  "saude",
  "pele",
  "cabelo",
  "cilios_sobrancelha",
  "unhas",
  "pes",
  "corpo",
] as const;

export type BlocoId = (typeof BLOCO_IDS)[number];

/** Alertas que a recepção enxerga como sinal (sem ver o conteúdo). Vocabulário fechado, igual ao do banco. */
export const ALERTA_IDS = [
  "alergia",
  "gestante",
  "diabetes",
  "marca_passo",
  "cicatrizacao",
  "anticoagulante",
  "sensibilidade_ocular",
  "micose",
] as const;

export type AlertaId = (typeof ALERTA_IDS)[number];

export const NOME_DO_ALERTA: Record<AlertaId, string> = {
  alergia: "Alergia",
  gestante: "Gestante ou amamentando",
  diabetes: "Diabetes",
  marca_passo: "Marca-passo",
  cicatrizacao: "Problema de cicatrização",
  anticoagulante: "Usa anticoagulante",
  sensibilidade_ocular: "Sensibilidade ocular",
  micose: "Micose ou fungo",
};

export type CampoDaFicha =
  | { id: string; tipo: "sim_nao"; rotulo: string; alerta?: AlertaId }
  | { id: string; tipo: "texto"; rotulo: string; max: number }
  | { id: string; tipo: "lista"; rotulo: string; alerta?: AlertaId }
  | { id: string; tipo: "escolha"; rotulo: string; opcoes: readonly string[] };

export type BlocoDaFicha = {
  id: BlocoId;
  titulo: string;
  /** O cliente pode preencher este bloco pelo celular? Saúde sim; o resto é feito com o profissional. */
  clientePreenche: boolean;
  campos: readonly CampoDaFicha[];
};

const MAX_LISTA = 20;
const MAX_ITEM = 80;

export const BLOCOS: Readonly<Record<BlocoId, BlocoDaFicha>> = {
  saude: {
    id: "saude",
    titulo: "Saúde e alergias",
    clientePreenche: true,
    campos: [
      {
        id: "alergias",
        tipo: "lista",
        rotulo: "Alergias (produto, alimento, remédio)",
        alerta: "alergia",
      },
      { id: "medicamentos", tipo: "lista", rotulo: "Medicamentos em uso" },
      { id: "gestante", tipo: "sim_nao", rotulo: "Gestante ou amamentando", alerta: "gestante" },
      { id: "diabetes", tipo: "sim_nao", rotulo: "Diabetes", alerta: "diabetes" },
      {
        id: "marca_passo",
        tipo: "sim_nao",
        rotulo: "Marca-passo ou implante eletrônico",
        alerta: "marca_passo",
      },
      {
        id: "cicatrizacao",
        tipo: "sim_nao",
        rotulo: "Problema de cicatrização ou queloide",
        alerta: "cicatrizacao",
      },
      {
        id: "anticoagulante",
        tipo: "sim_nao",
        rotulo: "Usa anticoagulante",
        alerta: "anticoagulante",
      },
      {
        id: "observacao",
        tipo: "texto",
        rotulo: "Algo mais que o profissional precisa saber",
        max: 500,
      },
    ],
  },
  pele: {
    id: "pele",
    titulo: "Pele e procedimentos",
    clientePreenche: false,
    campos: [
      {
        id: "fototipo",
        tipo: "escolha",
        rotulo: "Fototipo",
        opcoes: ["I", "II", "III", "IV", "V", "VI", "nao_sei"],
      },
      { id: "pele_sensivel", tipo: "sim_nao", rotulo: "Pele sensível ou reativa" },
      { id: "acidos_retinoides", tipo: "sim_nao", rotulo: "Usa ácidos ou retinoides" },
      {
        id: "procedimento_recente",
        tipo: "texto",
        rotulo: "Peeling, laser ou outro procedimento recente",
        max: 200,
      },
      { id: "exposicao_solar", tipo: "sim_nao", rotulo: "Exposição ao sol nos últimos 15 dias" },
    ],
  },
  cabelo: {
    id: "cabelo",
    titulo: "Cabelo e química",
    clientePreenche: false,
    campos: [
      { id: "tipo_de_cabelo", tipo: "texto", rotulo: "Tipo de cabelo", max: 80 },
      {
        id: "quimica_anterior",
        tipo: "texto",
        rotulo: "Química anterior (data e produto)",
        max: 200,
      },
      { id: "couro_cabeludo_sensivel", tipo: "sim_nao", rotulo: "Couro cabeludo sensível" },
      { id: "teste_de_mecha", tipo: "sim_nao", rotulo: "Teste de mecha feito" },
    ],
  },
  cilios_sobrancelha: {
    id: "cilios_sobrancelha",
    titulo: "Cílios e sobrancelha",
    clientePreenche: false,
    campos: [
      {
        id: "sensibilidade_ocular",
        tipo: "sim_nao",
        rotulo: "Sensibilidade ocular ou olho seco",
        alerta: "sensibilidade_ocular",
      },
      { id: "lentes", tipo: "sim_nao", rotulo: "Usa lentes de contato" },
      { id: "procedimento_anterior", tipo: "texto", rotulo: "Procedimento anterior", max: 200 },
      { id: "preferencia", tipo: "texto", rotulo: "Curvatura e espessura preferidas", max: 200 },
    ],
  },
  unhas: {
    id: "unhas",
    titulo: "Unhas",
    clientePreenche: false,
    campos: [
      { id: "micose", tipo: "sim_nao", rotulo: "Fungo ou micose nas unhas", alerta: "micose" },
      { id: "alongamento_atual", tipo: "texto", rotulo: "Alongamento atual", max: 120 },
      { id: "formato", tipo: "texto", rotulo: "Formato preferido", max: 80 },
      { id: "condicao", tipo: "texto", rotulo: "Condição das unhas", max: 200 },
    ],
  },
  pes: {
    id: "pes",
    titulo: "Pés e podologia",
    clientePreenche: false,
    campos: [
      { id: "circulacao", tipo: "sim_nao", rotulo: "Problema de circulação" },
      { id: "calosidades", tipo: "sim_nao", rotulo: "Calosidades" },
      { id: "unha_encravada", tipo: "sim_nao", rotulo: "Unha encravada" },
      { id: "micose", tipo: "sim_nao", rotulo: "Fungo ou micose", alerta: "micose" },
      { id: "calcado", tipo: "texto", rotulo: "Calçado de uso diário", max: 120 },
    ],
  },
  corpo: {
    id: "corpo",
    titulo: "Corpo e avaliação",
    clientePreenche: false,
    campos: [
      { id: "areas_de_dor", tipo: "texto", rotulo: "Áreas de dor ou tensão", max: 300 },
      { id: "contraindicacoes", tipo: "texto", rotulo: "Contraindicações conhecidas", max: 300 },
      { id: "medidas", tipo: "texto", rotulo: "Medidas (opcional)", max: 300 },
    ],
  },
};

/**
 * Blocos de cada ramo, na ordem em que a tela mostra. "Saúde e alergias" vem em todos.
 * O teste de contrato confere que todo `RamoId` está aqui e que nenhum bloco some.
 */
export const BLOCOS_POR_RAMO: Readonly<Record<RamoId, readonly BlocoId[]>> = {
  barbearia: ["saude", "cabelo"],
  salao: ["saude", "cabelo"],
  nails: ["saude", "unhas"],
  cilios: ["saude", "cilios_sobrancelha"],
  maquiagem: ["saude", "pele"],
  depilacao: ["saude", "pele"],
  micro: ["saude", "pele", "cilios_sobrancelha"],
  bronze: ["saude", "pele"],
  tattoo: ["saude", "pele"],
  estetica: ["saude", "pele", "corpo"],
  clinica: ["saude", "pele"],
  podologia: ["saude", "pes"],
  massagem: ["saude", "corpo"],
  academia: ["saude", "corpo"],
  holistico: ["saude", "corpo"],
};

/** Blocos de uma empresa com vários ramos: união, sem repetir, na ordem dos blocos. */
export function blocosDaEmpresa(ramos: readonly unknown[] | null | undefined): BlocoDaFicha[] {
  const ids = new Set<BlocoId>(["saude"]);
  for (const ramo of ramos ?? []) {
    if (typeof ramo !== "string" || !(RAMO_IDS as readonly string[]).includes(ramo)) continue;
    for (const bloco of BLOCOS_POR_RAMO[ramo as RamoId]) ids.add(bloco);
  }
  return BLOCO_IDS.filter((id) => ids.has(id)).map((id) => BLOCOS[id]);
}

function esquemaDoCampo(campo: CampoDaFicha): z.ZodType {
  switch (campo.tipo) {
    case "sim_nao":
      return z.boolean();
    case "texto":
      return z.string().trim().max(campo.max);
    case "lista":
      return z.array(z.string().trim().min(1).max(MAX_ITEM)).max(MAX_LISTA);
    case "escolha":
      return z.enum(campo.opcoes as [string, ...string[]]);
  }
}

function esquemaDoBloco(bloco: BlocoDaFicha): z.ZodType {
  const forma: Record<string, z.ZodType> = {};
  for (const campo of bloco.campos) forma[campo.id] = esquemaDoCampo(campo).optional();
  return z.object(forma).strict();
}

export type RespostasDaFicha = {
  versao_formulario: number;
  blocos: Partial<Record<BlocoId, Record<string, unknown>>>;
};

export type ResultadoDaValidacao =
  | { ok: true; respostas: RespostasDaFicha; alertas: AlertaId[] }
  | { ok: false; erro: string };

/**
 * Valida o que o cliente ou o profissional mandou contra os blocos da empresa:
 * bloco que a empresa não tem, campo desconhecido, tipo errado ou texto grande demais
 * recusam a ficha inteira (nada é gravado pela metade). A saúde é obrigatória.
 */
export function validarRespostas(
  ramos: readonly unknown[] | null | undefined,
  entrada: unknown,
): ResultadoDaValidacao {
  if (typeof entrada !== "object" || entrada === null) return { ok: false, erro: "ficha_invalida" };
  const bruto = entrada as { versao_formulario?: unknown; blocos?: unknown };
  if (bruto.versao_formulario !== VERSAO_FORMULARIO)
    return { ok: false, erro: "versao_desconhecida" };
  if (typeof bruto.blocos !== "object" || bruto.blocos === null || Array.isArray(bruto.blocos)) {
    return { ok: false, erro: "ficha_invalida" };
  }
  const permitidos = blocosDaEmpresa(ramos);
  const recebidos = bruto.blocos as Record<string, unknown>;
  for (const id of Object.keys(recebidos)) {
    if (!permitidos.some((b) => b.id === id)) return { ok: false, erro: `bloco_nao_existe:${id}` };
  }
  if (recebidos.saude === undefined) return { ok: false, erro: "saude_obrigatoria" };

  const blocos: RespostasDaFicha["blocos"] = {};
  for (const bloco of permitidos) {
    const valor = recebidos[bloco.id];
    if (valor === undefined) continue;
    const lido = esquemaDoBloco(bloco).safeParse(valor);
    if (!lido.success) return { ok: false, erro: `bloco_invalido:${bloco.id}` };
    blocos[bloco.id] = lido.data as Record<string, unknown>;
  }
  const respostas: RespostasDaFicha = { versao_formulario: VERSAO_FORMULARIO, blocos };
  return { ok: true, respostas, alertas: alertasDaFicha(respostas) };
}

/** Alertas que a ficha gera (ordem alfabética, a mesma do banco; sem repetir). Texto livre nunca gera alerta. */
export function alertasDaFicha(respostas: RespostasDaFicha): AlertaId[] {
  const achados = new Set<AlertaId>();
  for (const bloco of BLOCO_IDS) {
    const dados = respostas.blocos[bloco];
    if (!dados) continue;
    for (const campo of BLOCOS[bloco].campos) {
      if (campo.tipo !== "sim_nao" && campo.tipo !== "lista") continue;
      if (!campo.alerta) continue;
      const valor = dados[campo.id];
      const ligado =
        campo.tipo === "sim_nao" ? valor === true : Array.isArray(valor) && valor.length > 0;
      if (ligado) achados.add(campo.alerta);
    }
  }
  return [...achados].sort();
}
