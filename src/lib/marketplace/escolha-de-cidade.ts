/**
 * Regras da tela de escolha de cidade de /sou-cliente (R58 F0.2b). Módulo puro.
 *
 * A busca nacional sem lugar deixou de existir: a lista só é pedida ao banco com estado E
 * cidade (a consulta rápida). Tudo o mais cai numa tela que pergunta "onde?".
 */
import {
  normalizarComoOBanco,
  type CidadeAgrupada,
  type CidadeDoCatalogo,
} from "@/lib/marketplace/cidades-do-catalogo";
import { cidadeIndexavel } from "@/lib/marketplace/indice-de-cidades";
import { ufName } from "@/lib/marketplace/uf";
import { citySlug } from "@/lib/marketplace/verticals";

/** Quantos atalhos de cidade a tela mostra. */
export const MAXIMO_DE_ATALHOS = 8;

/** É a sigla de um estado brasileiro (ou DF)? */
export function ehSiglaDeEstado(valor: string): boolean {
  return /^[A-Za-z]{2}$/.test(valor) && ufName(valor) !== valor.toUpperCase();
}

/**
 * O que a URL pede:
 *  - "lista": estado e cidade, a única combinação que consulta o catálogo;
 *  - "estado": só o estado (mostra as cidades dele);
 *  - "cidade-sem-estado": só a cidade (links antigos e o formulário da home);
 *  - "escolha": nenhum lugar, com ou sem termo, serviço ou dia.
 * Estado que não é uma sigla válida conta como ausente.
 */
export type ModoDaBusca = "lista" | "estado" | "cidade-sem-estado" | "escolha";

export function modoDaBusca(busca: { uf: string; cidade: string }): ModoDaBusca {
  const temUf = ehSiglaDeEstado(busca.uf.trim());
  const temCidade = normalizarComoOBanco(busca.cidade) !== null;
  if (temUf && temCidade) return "lista";
  if (temUf) return "estado";
  return temCidade ? "cidade-sem-estado" : "escolha";
}

/**
 * Lê o que a pessoa digitou no campo "Sua cidade". Aceita o estado no fim, separado por
 * vírgula, hífen, barra ou espaço ("Xis, SP", "Xis - SP", "Xis/SP", "Xis SP"); sem estado
 * reconhecível, devolve só o nome (a tela pergunta o estado). Vazio devolve null.
 * O hífen só separa o estado quando tem espaço dos dois lados: "Mogi-Guaçu" segue inteiro.
 * A sigla só é lida depois de um separador: "Rio de Janeiro" não vira "Rio de Janei" + RO.
 */
export function lerCidadeDigitada(texto: string): { cidade: string; uf: string | null } | null {
  const limpo = texto.replace(/\s+/g, " ").trim();
  if (!limpo) return null;
  const comEstado = /^(.*\S)(?:\s*[,/]\s*|\s+-\s+|\s+)([A-Za-z]{2})$/.exec(limpo);
  if (comEstado && ehSiglaDeEstado(comEstado[2]!)) {
    const cidade = comEstado[1]!.replace(/[\s,/-]+$/, "").trim();
    if (cidade) return { cidade, uf: comEstado[2]!.toUpperCase() };
  }
  // estado pela metade ("Campinas," ou "Campinas, S"): enquanto a pessoa digita, vale o nome
  const semEstadoPelaMetade = limpo.replace(/\s*[,/]\s*[A-Za-z]?$/, "").trim();
  return semEstadoPelaMetade ? { cidade: semEstadoPelaMetade, uf: null } : null;
}

/**
 * O que o formulário da home manda para /sou-cliente: o termo e o lugar já separado em estado
 * e cidade ("Campinas, SP"). Só o nome segue sem estado, e a tela seguinte resolve; só a sigla
 * ("SP") vale como estado. Campo vazio não vai no endereço.
 */
export function buscaDaHome(
  termo: string,
  onde: string,
): { q?: string; uf?: string; cidade?: string } {
  const q = termo.trim();
  const sigla = onde.trim().toUpperCase();
  const lido = ehSiglaDeEstado(sigla) ? { uf: sigla, cidade: "" } : lerCidadeDigitada(onde);
  return {
    ...(q ? { q } : {}),
    ...(lido?.uf ? { uf: lido.uf } : {}),
    ...(lido?.cidade ? { cidade: lido.cidade } : {}),
  };
}

/** Uma cidade com página própria (/buscar/<uf>/<cidade>). */
export type PaginaDeCidade = CidadeDoCatalogo & { caminho: string };

/**
 * As páginas de cidade que valem um link: as que a própria página põe no índice do buscador
 * (LOJAS_MINIMAS_PARA_INDICE lojas ativas), as com mais lojas primeiro. Recebe a contagem de
 * LOJAS (marketplace_shops), não a de perfis do catálogo: pré-cadastro não aparece naquela
 * página. Grafias que dão o mesmo endereço ("Mogi-Guaçu" e "Mogi Guaçu") contam juntas.
 */
export function paginasDeCidade(lojas: readonly CidadeAgrupada[]): PaginaDeCidade[] {
  const paginas = new Map<string, { pagina: PaginaDeCidade; lojas: number }>();
  for (const { uf, cidade, perfis } of lojas) {
    const slug = citySlug(cidade);
    if (!slug) continue;
    const caminho = `/buscar/${uf.toLowerCase()}/${slug}`;
    const ja = paginas.get(caminho);
    if (ja) ja.lojas += perfis;
    else paginas.set(caminho, { pagina: { uf, cidade, caminho }, lojas: perfis });
  }
  return [...paginas.values()]
    .filter((p) => cidadeIndexavel(p.lojas))
    .sort((a, b) => b.lojas - a.lojas)
    .slice(0, MAXIMO_DE_ATALHOS)
    .map((p) => p.pagina);
}

/** Os estados que têm ao menos uma cidade com perfil publicado, em ordem alfabética da sigla. */
export function estadosComCidade(cidades: readonly CidadeAgrupada[]): string[] {
  return [...new Set(cidades.map((c) => c.uf))].sort();
}

/** Todas as cidades de um estado, em ordem alfabética do nome (sem acento). */
export function cidadesDoEstado(
  cidades: readonly CidadeAgrupada[],
  uf: string,
): CidadeDoCatalogo[] {
  const estado = uf.trim().toUpperCase();
  return cidades
    .filter((c) => c.uf === estado)
    .sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0))
    .map((c) => ({ uf: c.uf, cidade: c.cidade }));
}

/**
 * Os atalhos da tela sem lugar: as cidades com mais perfis (a lista já vem nessa ordem),
 * sem mostrar número. Só sigla e nome saem daqui.
 */
export function atalhosDeCidade(cidades: readonly CidadeAgrupada[]): CidadeDoCatalogo[] {
  return cidades.slice(0, MAXIMO_DE_ATALHOS).map((c) => ({ uf: c.uf, cidade: c.cidade }));
}

/**
 * As cidades com exatamente este nome (comparado como o banco compara), uma por estado,
 * em ordem de sigla. Uma só: dá para ir direto; várias: a tela pergunta qual; nenhuma:
 * não há perfil publicado numa cidade com esse nome.
 */
export function cidadesComONome(
  cidades: readonly CidadeAgrupada[],
  nome: string,
): CidadeDoCatalogo[] {
  const chave = normalizarComoOBanco(nome);
  if (!chave) return [];
  return cidades
    .filter((c) => c.chave === chave)
    .sort((a, b) => (a.uf < b.uf ? -1 : a.uf > b.uf ? 1 : 0))
    .map((c) => ({ uf: c.uf, cidade: c.cidade }));
}

/** O que a busca de /sou-cliente leva no endereço (os mesmos campos da rota). */
export type BuscaNoEndereco = {
  q?: string;
  uf?: string;
  cidade?: string;
  bairro?: string;
  servico?: string;
  disponibilidade?: string;
  data?: string;
};

/**
 * O endereço de /sou-cliente com esta busca: só os campos preenchidos, na ordem fixa acima,
 * sempre na primeira página. Usado nos links da tela de escolha (funcionam sem JavaScript).
 */
export function enderecoDaBusca(busca: BuscaNoEndereco): string {
  const campos = ["q", "uf", "cidade", "bairro", "servico", "disponibilidade", "data"] as const;
  const consulta = new URLSearchParams();
  for (const campo of campos) {
    const valor = busca[campo]?.trim();
    if (valor) consulta.set(campo, valor);
  }
  const texto = consulta.toString();
  return texto ? `/sou-cliente?${texto}` : "/sou-cliente";
}

/** As 27 siglas, em ordem alfabética do nome do estado (para a pergunta "em qual estado?"). */
export const SIGLAS_DOS_ESTADOS = [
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
] as const;
