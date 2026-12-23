/**
 * O CSS do app vai inteiro dentro do HTML (inlineCss, vite.config.ts). Mesmo assim,
 * todo import dinâmico cujo fecho alcança o pedaço dono da folha levava o .css na
 * lista de pré-carga, e o auxiliar do Vite, sem achar um <link> para reconhecer,
 * inseria <link rel="stylesheet"> depois de hidratar: a folha (~160 KB) era baixada
 * de novo em /login, /agendar, na página da loja e no painel.
 *
 * `build.modulePreload.resolveDependencies` não resolve: o Vite separa os .css,
 * chama a função só com os .js e junta os .css de volta (vite 8.3.5,
 * dist/node/chunks/node.js, "cssDeps"). Por isso este plugin age no pedaço pronto:
 * tira, de cada `__vite__mapDeps([índices])`, os índices que apontam para um .css.
 * A lista de arquivos (`m.f=[...]`) não muda e a pré-carga dos .js fica idêntica.
 * O texto mantém o mesmo tamanho e o mesmo número de linhas (espaços no lugar do
 * que sai): tudo o que vem depois de cada chamada fica na mesma posição. Dentro da
 * chamada alterada, os índices que ficam andam para a esquerda; o mapa de código,
 * quando existe, não é refeito (só essas poucas colunas ficam deslocadas).
 *
 * Falha alta, nunca calada: se o formato que o Vite escreve mudar (lista ou chamada
 * que este arquivo não reconhece), o build FALHA dizendo o pedaço e o que era
 * esperado. E, depois de corrigir, o conferidor afirma que nenhuma chamada de
 * nenhum pedaço aponta para .css.
 *
 * Premissa: o build tem UMA folha de estilo, a do __root, e ela está no HTML de
 * toda resposta. Se aparecer uma segunda folha (CSS próprio de uma rota ou de uma
 * biblioteca carregada sob demanda), o build falha: tirá-la das dependências
 * deixaria a tela sem aquele estilo. Aí é decidir de novo, não seguir calado.
 */
const LISTA = /m\.f\s*\|\|\s*\(\s*m\.f\s*=\s*(\[[^\]]*\])\s*\)/;
// (?<![\w$]): um nome que só termina em __vite__mapDeps não é a função do Vite
const CHAMADA = /(?<![\w$])__vite__mapDeps\s*\(\s*\[([\d,\s]*)\]\s*\)/g;
const USO = /(?<![\w$])__vite__mapDeps\s*\(/g;
const EH_CSS = /\.css(?:[?#].*)?$/;

const ESPERADO =
  'esperado: uma lista `m.f||(m.f=["arquivo", ...])` e chamadas `__vite__mapDeps([0,1,...])` só com números';

export type SemCss = { codigo: string; tirados: number };

const erro = (nome: string, problema: string) =>
  new Error(
    `sem-css-no-import-dinamico: ${nome}: ${problema} (${ESPERADO}; o formato do Vite mudou?)`,
  );

/** Os arquivos da lista de dependências do pedaço; undefined se ele não usa a pré-carga. */
function arquivosDe(codigo: string, nome: string): string[] | undefined {
  // sem nenhuma chamada não há o que corrigir (o nome solto num texto não conta)
  if (!codigo.includes("__vite__mapDeps") || !codigo.match(USO)) return undefined;
  const lista = LISTA.exec(codigo);
  if (!lista) throw erro(nome, "usa __vite__mapDeps, mas a lista de dependências não foi achada");
  let arquivos: unknown;
  try {
    arquivos = JSON.parse(lista[1]!);
  } catch {
    arquivos = undefined;
  }
  if (!Array.isArray(arquivos) || arquivos.some((a) => typeof a !== "string"))
    throw erro(nome, "a lista de dependências não é um vetor de textos");
  // toda chamada tem de estar no formato que este arquivo sabe ler
  const usos = codigo.match(USO)?.length ?? 0;
  const lidas = codigo.match(CHAMADA)?.length ?? 0;
  if (usos !== lidas)
    throw erro(nome, `${usos - lidas} chamada(s) __vite__mapDeps(...) em formato desconhecido`);
  return arquivos as string[];
}

const indicesDe = (texto: string) =>
  texto
    .split(",")
    .map((i) => i.trim())
    .filter((i) => i !== "");

/** O código de um pedaço sem os .css nas dependências dos imports dinâmicos. */
export function semCssNasDependencias(codigo: string, nome = "pedaço"): SemCss {
  const arquivos = arquivosDe(codigo, nome);
  if (!arquivos) return { codigo, tirados: 0 };
  const deCss = new Set(arquivos.flatMap((a, i) => (EH_CSS.test(a) ? [i] : [])));
  if (deCss.size === 0) return { codigo, tirados: 0 };

  let tirados = 0;
  const novo = codigo.replace(CHAMADA, (inteiro: string, indices: string) => {
    const todos = indicesDe(indices);
    const ficam = todos.filter((i) => !deCss.has(Number(i)));
    if (ficam.length === todos.length) return inteiro;
    tirados += todos.length - ficam.length;
    // mesmo tamanho e mesmas linhas de antes: espaço dentro do vetor não muda o programa
    const quebras = indices.match(/\n/g)?.length ?? 0;
    const miolo = ficam.join(",").padEnd(indices.length - quebras, " ") + "\n".repeat(quebras);
    return inteiro.replace(`[${indices}]`, `[${miolo}]`);
  });
  return { codigo: novo, tirados };
}

/** As chamadas do pedaço que ainda apontam para um .css (vazio = nenhuma). */
export function chamadasComCss(codigo: string, nome = "pedaço"): string[] {
  const arquivos = arquivosDe(codigo, nome);
  if (!arquivos) return [];
  return [...codigo.matchAll(CHAMADA)].flatMap((m) =>
    indicesDe(m[1]!)
      .map((i) => arquivos[Number(i)])
      .filter((a): a is string => typeof a === "string" && EH_CSS.test(a))
      .map((a) => `${nome}: ${a}`),
  );
}

type Pedaco = { type: string; code?: string };

/** As folhas de estilo do pacote. O plugin só vale com uma (a que vai no HTML). */
export function folhasDoPacote(pacote: Record<string, { type: string }>): string[] {
  return Object.keys(pacote).filter((nome) => EH_CSS.test(nome));
}
type Pacote = Record<string, Pedaco>;

export function semCssNoImportDinamico() {
  return {
    name: "brizu:sem-css-no-import-dinamico",
    applyToEnvironment: (ambiente: { name: string }) => ambiente.name === "client",
    generateBundle: {
      // depois que o Vite trocou os marcadores de pré-carga pelas listas
      order: "post" as const,
      handler(_opcoes: unknown, pacote: Pacote) {
        const folhas = folhasDoPacote(pacote);
        if (folhas.length > 1)
          throw new Error(
            `sem-css-no-import-dinamico: o build tem ${folhas.length} folhas de estilo (${folhas.join(", ")}). Este plugin tira TODA folha das dependências dos imports dinâmicos porque a única folha vai dentro do HTML (inlineCss); com mais de uma, confira se todas chegam à página antes de seguir`,
          );
        const sobrou: string[] = [];
        for (const [nome, p] of Object.entries(pacote)) {
          if (p.type !== "chunk" || typeof p.code !== "string") continue;
          p.code = semCssNasDependencias(p.code, nome).codigo;
          // conferidor: o que vai para o disco não pede folha de estilo
          sobrou.push(...chamadasComCss(p.code, nome));
        }
        if (sobrou.length > 0)
          throw new Error(
            `sem-css-no-import-dinamico: import dinâmico ainda aponta para folha de estilo: ${sobrou.join("; ")}`,
          );
      },
    },
  };
}
