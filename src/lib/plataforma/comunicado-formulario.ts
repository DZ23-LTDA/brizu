/** Formulário de /platform/comunicados: o que se digita, no relógio de Brasília, e o que vai para o banco (3469). */
import { z } from "zod";
import { TIPOS_DE_COMUNICADO, type TipoDeComunicado } from "@/lib/comum/comunicado";
import { PLANO } from "@/lib/comum/rotulos";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import { campoParaInstante, instanteParaCampo } from "@/lib/loja/data-e-hora-do-campo";
import { RAMO_IDS, RAMOS, type RamoId } from "@/lib/loja/ramos";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

/** Os planos que o banco aceita como público, na ordem da escolha. */
const IDS_DOS_PLANOS = ["trial", "free", ...TIERS] as const;
type PlanoDoPublico = (typeof IDS_DOS_PLANOS)[number];
export const PLANOS_DO_PUBLICO: { id: PlanoDoPublico; nome: string }[] = IDS_DOS_PLANOS.map(
  (id) => ({ id, nome: id === "trial" ? "Teste grátis" : id === "free" ? "Sem plano" : PLANO[id] }),
);

/** Quantos e-mails a rotina de cada minuto tenta. A tela usa os mesmos números para dizer até que horas todos saem. */
export const EMAILS_POR_MINUTO = 30;
/** Parada tem pressa: a rotina manda pouco mais que isto por minuto. */
export const PARADAS_POR_MINUTO = 200;

export const TITULO_MAXIMO = 80;
export const TEXTO_MAXIMO = 400;
const LINK = /https?:\/\/|www\./i;

const instante = z.iso.datetime({ offset: true });
export const publicoDoComunicado = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("todos") }),
  z.object({ tipo: z.literal("ramo"), alvo: z.enum(RAMO_IDS) }),
  z.object({ tipo: z.literal("plano"), alvo: z.enum(IDS_DOS_PLANOS) }),
]);
export type PublicoDoComunicado = z.infer<typeof publicoDoComunicado>;

/** O pedido que o servidor aceita. As regras são as das travas da tabela. */
export const entradaDoComunicado = z
  .object({
    id: z.uuid().nullable(),
    tipo: z.enum(TIPOS_DE_COMUNICADO),
    titulo: z.string().trim().min(1).max(TITULO_MAXIMO),
    texto: z.string().trim().min(1).max(TEXTO_MAXIMO),
    apareceEm: instante.nullable(),
    comecaEm: instante,
    terminaEm: instante.nullable(),
    publico: publicoDoComunicado,
    aoCliente: z.boolean(),
    porEmail: z.boolean(),
  })
  .refine((c) => !LINK.test(`${c.titulo} ${c.texto}`))
  .refine((c) => (c.tipo === "contrato") === (c.terminaEm === null))
  .refine((c) => !c.terminaEm || Date.parse(c.terminaEm) > Date.parse(c.comecaEm))
  .refine((c) => !c.apareceEm || Date.parse(c.apareceEm) <= Date.parse(c.comecaEm))
  .refine((c) => !c.aoCliente || c.tipo === "parada")
  .refine((c) => (c.tipo === "novidade" ? !c.porEmail : c.tipo !== "contrato" || c.porEmail));
export type EntradaDoComunicado = z.infer<typeof entradaDoComunicado>;

export type CamposDoComunicado = {
  tipo: TipoDeComunicado;
  titulo: string;
  texto: string;
  publico: PublicoDoComunicado["tipo"];
  ramo: RamoId;
  plano: PlanoDoPublico;
  /** `datetime-local` em Brasília; vazio = aparece ao publicar */
  aparece: string;
  comeca: string;
  termina: string;
  aoCliente: boolean;
  porEmail: boolean;
};
export type ErrosDoComunicado = Partial<Record<keyof CamposDoComunicado, string>>;

export const CAMPOS_VAZIOS: CamposDoComunicado = {
  tipo: "manutencao",
  titulo: "",
  texto: "",
  publico: "todos",
  ramo: RAMOS[0]!.id,
  plano: "trial",
  aparece: "",
  comeca: "",
  termina: "",
  aoCliente: false,
  porEmail: true,
};

/** Trocar o tipo não deixa para trás uma opção que o tipo novo não aceita. */
export function comTipo(c: CamposDoComunicado, tipo: TipoDeComunicado): CamposDoComunicado {
  return {
    ...c,
    tipo,
    aoCliente: tipo === "parada" && c.aoCliente,
    porEmail: tipo === "contrato" || (tipo !== "novidade" && (c.tipo === "novidade" || c.porEmail)),
  };
}

const CAMPO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
function lerInstante(campo: string): string | null {
  if (!CAMPO.test(campo)) return null;
  try {
    return campoParaInstante(campo, FUSO_PLATAFORMA);
  } catch {
    return null;
  }
}

export function lerFormulario(
  c: CamposDoComunicado,
  id: string | null,
): { entrada: EntradaDoComunicado } | { erros: ErrosDoComunicado } {
  const erros: ErrosDoComunicado = {};
  const titulo = c.titulo.trim();
  const texto = c.texto.trim();
  if (!titulo) erros.titulo = "Escreva o título.";
  else if (LINK.test(titulo)) erros.titulo = "O comunicado não leva link.";
  if (!texto) erros.texto = "Escreva o texto.";
  else if (LINK.test(texto)) erros.texto = "O comunicado não leva link.";
  const comecaEm = lerInstante(c.comeca);
  const terminaEm = c.tipo === "contrato" ? null : lerInstante(c.termina);
  const apareceEm = c.tipo === "novidade" ? null : lerInstante(c.aparece);
  if (!comecaEm) erros.comeca = "Diga o dia e a hora.";
  if (c.tipo !== "contrato") {
    if (!terminaEm) erros.termina = "Diga o dia e a hora.";
    else if (comecaEm && Date.parse(terminaEm) <= Date.parse(comecaEm))
      erros.termina = "O fim precisa ser depois do começo.";
  }
  if (c.tipo !== "novidade" && c.aparece && !apareceEm) erros.aparece = "Confira o dia e a hora.";
  else if (apareceEm && comecaEm && Date.parse(apareceEm) > Date.parse(comecaEm))
    erros.aparece = "O aviso não pode aparecer depois do começo.";
  if (Object.keys(erros).length > 0) return { erros };
  return {
    entrada: {
      id,
      tipo: c.tipo,
      titulo,
      texto,
      apareceEm,
      comecaEm: comecaEm!,
      terminaEm,
      publico:
        c.publico === "todos"
          ? { tipo: "todos" }
          : c.publico === "ramo"
            ? { tipo: "ramo", alvo: c.ramo }
            : { tipo: "plano", alvo: c.plano },
      aoCliente: c.aoCliente,
      porEmail: c.porEmail,
    },
  };
}

const comunicadoDaPlataforma = z.object({
  id: z.string(),
  tipo: z.enum(TIPOS_DE_COMUNICADO),
  titulo: z.string(),
  texto: z.string(),
  aparece_em: z.string().nullable(),
  comeca_em: z.string(),
  termina_em: z.string().nullable(),
  publico: z.enum(["todos", "ramo", "plano"]),
  alvo: z.string().nullable(),
  mostrar_ao_cliente: z.boolean(),
  por_email: z.boolean(),
  situacao: z.enum(["rascunho", "agendado", "no_ar", "encerrado"]),
  encerrado_em: z.string().nullable(),
  leram: z.number(),
  emails: z.object({ pendentes: z.number(), enviados: z.number(), desistidos: z.number() }),
});
export type ComunicadoDaPlataforma = z.infer<typeof comunicadoDaPlataforma>;
export const listaDaPlataforma = z.array(comunicadoDaPlataforma);
export const alcanceDoComunicado = z.object({
  estabelecimentos: z.number(),
  pessoas: z.number(),
  emails: z.number(),
});
export type AlcanceDoComunicado = z.infer<typeof alcanceDoComunicado>;

/** E-mails que ainda vão sair de um comunicado, e a partir de quando (em ms). */
export type EmailsNaFila = { tipo: TipoDeComunicado; emails: number; desde: number };

/** A ordem da fila no banco. */
const ORDEM_DA_FILA: TipoDeComunicado[] = ["parada", "manutencao", "contrato"];

/** Até que horas saem todos os e-mails de `novo`, minuto a minuto, contando os que passam na frente, inclusive os agendados. */
export function previsaoDosEmails(novo: EmailsNaFila, outros: EmailsNaFila[], agora: number): Date {
  // o novo vai por último entre os do mesmo tipo
  const fila = [...outros, novo]
    .map((c) => ({ ...c, eDoNovo: c === novo }))
    .sort((a, b) => ORDEM_DA_FILA.indexOf(a.tipo) - ORDEM_DA_FILA.indexOf(b.tipo));
  let hora = agora;
  while (fila.some((c) => c.eDoNovo && c.emails > 0)) {
    const faltam = fila.filter((c) => c.emails > 0);
    const prontos = faltam.filter((c) => c.desde <= hora);
    if (prontos.length === 0) {
      hora = Math.min(...faltam.map((c) => c.desde));
      continue;
    }
    const parada = prontos[0]!.tipo === "parada";
    let cabem = parada ? PARADAS_POR_MINUTO : EMAILS_POR_MINUTO;
    for (const c of prontos) {
      if ((c.tipo === "parada") !== parada) break;
      const saem = Math.min(cabem, c.emails);
      c.emails -= saem;
      cabem -= saem;
    }
    hora += 60_000;
  }
  // mais um minuto: a rotina pode ter acabado de passar
  return new Date(hora + 60_000);
}

export function camposDoRascunho(c: ComunicadoDaPlataforma): CamposDoComunicado {
  const campo = (iso: string | null) => (iso ? instanteParaCampo(iso, FUSO_PLATAFORMA) : "");
  return {
    tipo: c.tipo,
    titulo: c.titulo,
    texto: c.texto,
    publico: c.publico,
    ramo: RAMO_IDS.find((r) => r === c.alvo) ?? CAMPOS_VAZIOS.ramo,
    plano: IDS_DOS_PLANOS.find((p) => p === c.alvo) ?? CAMPOS_VAZIOS.plano,
    aparece: c.tipo === "novidade" ? "" : campo(c.aparece_em),
    comeca: campo(c.comeca_em),
    termina: campo(c.termina_em),
    aoCliente: c.mostrar_ao_cliente,
    porEmail: c.por_email,
  };
}

export function textoDoPublico(c: Pick<ComunicadoDaPlataforma, "publico" | "alvo">): string {
  if (c.publico === "ramo")
    return `Ramo: ${RAMOS.find((r) => r.id === c.alvo)?.nome ?? c.alvo ?? ""}`;
  if (c.publico === "plano")
    return `Plano: ${PLANOS_DO_PUBLICO.find((p) => p.id === c.alvo)?.nome ?? c.alvo ?? ""}`;
  return "Todos os estabelecimentos";
}
