/**
 * A planilha de clientes, lida no navegador (G0 da 20261124003597). O arquivo não sai do aparelho: daqui só seguem nome,
 * telefone, e-mail e aniversário. Quem decide o que entra é o banco; aqui só se lê e se arruma.
 */
import { gerarCsv } from "@/lib/comum/csv";
import { telefoneNacional } from "@/lib/comum/phone";
import { ANO_NAO_INFORMADO } from "@/lib/clientes/ficha-do-cliente";

export const LIMITE_DE_LINHAS = 2000;
const LIMITE_DE_BYTES = 2 * 1024 * 1024;
/** Uma célula maior que isto não é nome, telefone, e-mail nem data: vai cortada e o banco recusa a linha. */
const LIMITE_DA_CELULA = 300;

export const CAMPOS = [
  { campo: "nome", rotulo: "Nome", obrigatorio: true },
  { campo: "telefone", rotulo: "Telefone", obrigatorio: true },
  { campo: "email", rotulo: "E-mail", obrigatorio: false },
  { campo: "aniversario", rotulo: "Aniversário", obrigatorio: false },
] as const;
type Campo = (typeof CAMPOS)[number]["campo"];

/** De qual coluna da planilha sai cada campo; `null` = não tem. */
export type Colunas = Record<Campo, number | null>;

export type Planilha = {
  titulos: string[];
  /** `linha` é o número que a pessoa vê na planilha. */
  linhas: { linha: number; celulas: string[] }[];
  colunas: Colunas;
};

export type LinhaDaPlanilha = {
  linha: number;
  nome: string;
  telefone: string;
  email: string;
  aniversario: string;
};

export const ERRO_ARQUIVO_GRANDE =
  "O arquivo passa de 2 MB. Divida a planilha em partes menores e importe uma de cada vez.";
export const ERRO_LINHAS_DEMAIS = `A planilha tem mais de ${LIMITE_DE_LINHAS.toLocaleString("pt-BR")} clientes. Divida em partes e importe uma de cada vez.`;
export const ERRO_PLANILHA_VAZIA =
  "Não há clientes nesta planilha. Se o arquivo tem várias abas, deixe os clientes na primeira.";
export const ERRO_FORMATO = "Escolha um arquivo do Excel (.xlsx) ou CSV.";
export const avisoDeAspas = (linha: number) =>
  `Há uma aspa (") sem par perto da linha ${linha} da planilha. Apague a aspa e escolha o arquivo de novo.`;
class ErroDeAspas extends Error {}
export const ERRO_ILEGIVEL =
  "Não foi possível ler este arquivo. Abra a planilha, salve como CSV e tente de novo.";

const NOME_DO_EXEMPLO = "Maria Exemplo (apague esta linha)";

/** O modelo para baixar. A linha de exemplo, se ficar, é ignorada na volta. */
export const modeloDaPlanilha = () =>
  gerarCsv([
    CAMPOS.map((c) => c.rotulo),
    [NOME_DO_EXEMPLO, "(11) 91234-5678", "maria@exemplo.com", "25/12/1990"],
  ]);

const TITULOS: Record<Campo, readonly string[]> = {
  nome: ["nome", "nome completo", "nome do cliente", "cliente", "name"],
  telefone: ["telefone", "celular", "whatsapp", "fone", "tel", "telefone celular", "phone"],
  email: ["e-mail", "email"],
  aniversario: ["aniversario", "data de nascimento", "nascimento", "data de aniversario"],
};

const simplificar = (titulo: string) =>
  titulo.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

function acharColunas(titulos: readonly string[]): Colunas {
  const simples = titulos.map(simplificar);
  const achar = (campo: Campo) => {
    for (const titulo of TITULOS[campo]) {
      const i = simples.indexOf(titulo);
      if (i >= 0) return i;
    }
    return null;
  };
  return {
    nome: achar("nome"),
    telefone: achar("telefone"),
    email: achar("email"),
    aniversario: achar("aniversario"),
  };
}

/** UTF-8 se for UTF-8 de verdade; senão, o Windows-1252 que o Excel do Brasil grava. */
function decodificar(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * O separador da primeira linha com texto, fora das aspas. Ponto e vírgula ganha: em português a vírgula aparece dentro do
 * texto. O palpite do Papa não serve: ele desiste quando a planilha tem poucas colunas e linhas em branco.
 */
function separadorDe(texto: string): string {
  const primeira = texto.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const semAspas = primeira.replace(/"[^"]*"/g, "");
  return [";", "\t", ","].find((s) => semAspas.includes(s)) ?? ";";
}

async function lerCsv(bytes: Uint8Array): Promise<string[][]> {
  const { default: Papa } = await import("papaparse");
  const texto = decodificar(bytes);
  const { data, errors } = Papa.parse<string[]>(texto, { delimiter: separadorDe(texto) });
  // aspa que abre e não fecha engole as linhas seguintes: melhor não ler do que perder cliente calado
  const aspas = errors.find((e) => e.type === "Quotes");
  if (aspas) throw new ErroDeAspas(avisoDeAspas((aspas.row ?? 0) + 1));
  return data;
}

async function lerXlsx(bytes: Uint8Array): Promise<string[][]> {
  const XLSX = await import("xlsx");
  // cellFormula: false — a fórmula nem é lida; vale o resultado que a planilha guardou
  const livro = XLSX.read(bytes, {
    type: "array",
    cellFormula: false,
    cellHTML: false,
    cellNF: true,
  });
  const aba = livro.Sheets[livro.SheetNames[0] ?? ""];
  // planilha feita em Mac antigo conta os dias a partir de 1904, 1.462 dias depois das outras
  const desvio = livro.Workbook?.WBProps?.date1904 ? 1462 : 0;
  const tabela: string[][] = [];
  // só as células que existem: a área declarada pode ir até a linha 1.048.576 por causa de uma formatação
  for (const [endereco, valor] of Object.entries(aba ?? {})) {
    if (endereco.startsWith("!")) continue;
    const celula = valor as { t: string; v?: unknown; z?: string | number };
    if (celula.v === undefined || celula.t === "e") continue;
    const { r, c } = XLSX.utils.decode_cell(endereco);
    const linha = (tabela[r] ??= []);
    const serial = Number(celula.v) + desvio;
    const data =
      celula.t === "n" && celula.z !== undefined && XLSX.SSF.is_date(String(celula.z))
        ? (XLSX.SSF.parse_date_code(serial) as { d: number; m: number; y: number } | null)
        : null;
    if (data) {
      linha[c] = `${data.d}/${data.m}/${data.y}`;
    } else {
      // o número inteiro, e não o que a célula mostra: telefone com 55 aparece como 5,51E+12
      linha[c] = String(celula.v);
    }
  }
  return tabela;
}

/** Tira o que não se vê e o apóstrofo que o nosso próprio CSV põe na frente de "=", "+", "-" e "@". */
const limpar = (celula: string) =>
  celula
    .replace(/[\p{Cc}\u200B\uFEFF]/gu, " ")
    .trim()
    .replace(/^'(?=[=+\-@])/, "")
    .slice(0, LIMITE_DA_CELULA);

/** Lê o arquivo escolhido. Lança a mensagem que vai para a tela. */
export async function lerPlanilha(arquivo: File): Promise<Planilha> {
  const extensao = arquivo.name.split(".").pop()?.toLowerCase() ?? "";
  if (!["csv", "txt", "xlsx"].includes(extensao)) throw new Error(ERRO_FORMATO);
  if (arquivo.size > LIMITE_DE_BYTES) throw new Error(ERRO_ARQUIVO_GRANDE);

  let tabela: string[][];
  try {
    const bytes = new Uint8Array(await arquivo.arrayBuffer());
    tabela = await (extensao === "xlsx" ? lerXlsx(bytes) : lerCsv(bytes));
  } catch (e) {
    throw e instanceof ErroDeAspas ? e : new Error(ERRO_ILEGIVEL);
  }

  const cheias = tabela
    .map((celulas, i) => ({
      linha: i + 1,
      celulas: Array.from(celulas, (c: string | undefined) => limpar(c ?? "")),
    }))
    .filter((l) => l.celulas.some(Boolean));
  const primeira = cheias[0];
  if (!primeira) throw new Error(ERRO_PLANILHA_VAZIA);
  // planilha sem títulos: a primeira linha já é um cliente, com telefone
  const semTitulos = primeira.celulas.some((c) => telefoneNacional(c) !== null);
  const titulos = primeira.celulas.map((c, i) =>
    semTitulos ? `Coluna ${i + 1} (${c || "vazia"})` : c || `Coluna ${i + 1}`,
  );
  const linhas = (semTitulos ? cheias : cheias.slice(1)).filter(
    (l) => !l.celulas.includes(NOME_DO_EXEMPLO),
  );
  if (linhas.length === 0) throw new Error(ERRO_PLANILHA_VAZIA);
  if (linhas.length > LIMITE_DE_LINHAS) throw new Error(ERRO_LINHAS_DEMAIS);
  return { titulos, linhas, colunas: acharColunas(semTitulos ? [] : titulos) };
}

/**
 * dd/mm/aaaa, dd/mm ou aaaa-mm-dd para o formato do banco. O que não é data segue como veio, para o banco recusar a linha
 * com o motivo, em vez de o aniversário sumir calado.
 */
function aniversarioParaOBanco(valor: string): string {
  const br = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(valor);
  if (br) {
    return `${br[3] ?? ANO_NAO_INFORMADO}-${br[2]!.padStart(2, "0")}-${br[1]!.padStart(2, "0")}`;
  }
  return valor.replace(/^(\d{4}-\d{2}-\d{2})[ T].*$/, "$1");
}

export function linhasParaImportar(planilha: Planilha, colunas: Colunas): LinhaDaPlanilha[] {
  return planilha.linhas.map(({ linha, celulas }) => {
    const ler = (campo: Campo) => {
      const coluna = colunas[campo];
      return coluna === null ? "" : (celulas[coluna] ?? "");
    };
    return {
      linha,
      nome: ler("nome"),
      telefone: ler("telefone"),
      email: ler("email"),
      aniversario: aniversarioParaOBanco(ler("aniversario")),
    };
  });
}
