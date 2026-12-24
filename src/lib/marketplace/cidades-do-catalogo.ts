/**
 * Cidades do catálogo público (R58 F0.2a): o que a busca de /sou-cliente usa para sugerir
 * "onde". Módulo puro, sem banco: agrupa as linhas (estado, cidade) dos perfis publicados
 * e responde às sugestões por começo do nome.
 *
 * A fonte é o próprio catálogo (a mesma da lista), não a vitrine do sitemap: assim nenhuma
 * cidade com perfil publicado fica fora das sugestões, e a leitura é a barata (medida no G0).
 */

/** Quantas sugestões voltam por pedido. */
export const MAXIMO_DE_SUGESTOES = 8;

/* As duas listas de private.brizu_normalizar_busca (migração 20261124003115): mesma ordem,
   mesmos caracteres. O teste tests/unit/cidades-do-catalogo-espelho.test.ts confere este
   módulo contra a tabela de nomes que tests/sql/cidades-normalizacao-espelho.sql prova no banco. */
const COM_ACENTO = "áàâãäåāéèêëēíìîïīóòôõöøōúùûüūçñýÿÁÀÂÃÄÅĀÉÈÊËĒÍÌÎÏĪÓÒÔÕÖØŌÚÙÛÜŪÇÑÝŸ";
const SEM_ACENTO = "aaaaaaaeeeeeiiiiiooooooouuuuucnyyAAAAAAAEEEEEIIIIIOOOOOOOUUUUUCNYY";
const TROCA = new Map([...COM_ACENTO].map((letra, i) => [letra, SEM_ACENTO[i]!]));
/* O que o \s do banco casa (medido no banco; o espelho prova): não é o \s do JavaScript, que
   deixa de fora U+001C a U+001F e U+0085 e inclui U+FEFF. */
const ESPACOS_DO_BANCO = new Set([
  9, 10, 11, 12, 13, 28, 29, 30, 31, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198,
  8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288,
]);

/** Espaços em sequência viram um e somem das pontas, como no banco. */
function umEspaco(texto: string): string {
  let saida = "";
  let pendente = false;
  for (const letra of texto) {
    if (ESPACOS_DO_BANCO.has(letra.codePointAt(0)!)) {
      pendente = true;
      continue;
    }
    if (pendente && saida !== "") saida += " ";
    pendente = false;
    saida += letra;
  }
  return saida;
}

/**
 * O mesmo resultado de private.brizu_normalizar_busca: troca os acentos da lista acima,
 * minúsculas, espaços em sequência viram um, sem espaço nas pontas; vazio vira null.
 * Hífen, apóstrofo e ponto ficam como estão (o banco também não mexe neles).
 */
export function normalizarComoOBanco(texto: string): string | null {
  const semAcento = [...texto].map((letra) => TROCA.get(letra) ?? letra).join("");
  const limpo = umEspaco(semAcento.toLowerCase());
  return limpo === "" ? null : limpo;
}

/** Uma cidade com perfil publicado: a sigla do estado e o nome como aparece na tela. */
export type CidadeDoCatalogo = { uf: string; cidade: string };

/** A cidade agrupada: a chave de comparação e quantos perfis publicados ela tem. */
export type CidadeAgrupada = CidadeDoCatalogo & { chave: string; perfis: number };

/**
 * O contrato da leitura das cidades, qualquer que seja a fonte: uma linha por estado (em
 * maiúsculas) e cidade COMO GRAVADA, com quantos perfis publicados têm exatamente essa
 * grafia. É o que a leitura em páginas devolve hoje e o que a função SQL do R58 devolverá.
 * Os campos chegam como `unknown` porque vêm de fora (banco): linha fora do contrato é pulada.
 */
export type LinhaDeCidade = { uf: unknown; cidade: unknown; perfis: unknown };

/**
 * Agrupa as linhas da leitura por estado + nome normalizado. O nome mostrado é a grafia
 * com mais perfis (empate: a primeira em ordem alfabética, para a lista não mudar entre
 * leituras). Ficam de fora: estado que não é uma sigla de duas letras, cidade vazia e
 * quantidade que não é um inteiro positivo.
 * Sai ordenado por quantidade de perfis (maior primeiro) e, no empate, por estado e nome.
 */
export function agruparCidades(linhas: readonly LinhaDeCidade[]): CidadeAgrupada[] {
  const grupos = new Map<string, { uf: string; chave: string; grafias: Map<string, number> }>();
  for (const linha of linhas) {
    if (typeof linha.uf !== "string" || typeof linha.cidade !== "string") continue;
    if (typeof linha.perfis !== "number" || !Number.isInteger(linha.perfis) || linha.perfis < 1) {
      continue;
    }
    const uf = linha.uf.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(uf)) continue;
    const chave = normalizarComoOBanco(linha.cidade);
    if (!chave) continue;
    const id = `${uf}|${chave}`;
    const grupo = grupos.get(id) ?? { uf, chave, grafias: new Map<string, number>() };
    const grafia = umEspaco(linha.cidade);
    grupo.grafias.set(grafia, (grupo.grafias.get(grafia) ?? 0) + linha.perfis);
    grupos.set(id, grupo);
  }
  const cidades = [...grupos.values()].map(({ uf, chave, grafias }) => {
    const [cidade] = [...grafias.entries()].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )[0]!;
    const perfis = [...grafias.values()].reduce((soma, n) => soma + n, 0);
    return { uf, cidade, chave, perfis };
  });
  return cidades.sort(
    (a, b) =>
      b.perfis - a.perfis ||
      (a.uf < b.uf ? -1 : a.uf > b.uf ? 1 : 0) ||
      (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0),
  );
}

/**
 * Sem hífen, espaço, apóstrofo (reto ou curvo) e ponto: "mogi guacu" e "mogi-guacu", "d oeste"
 * e "d'oeste", "s jose" e "s. jose" passam a começar igual.
 */
const semSeparador = (chave: string) => chave.replace(/[- '’.]/g, "");

/**
 * Até MAXIMO_DE_SUGESTOES cidades cujo nome começa com o texto (sem acento, sem diferença de
 * maiúsculas), na ordem da lista (as com mais perfis primeiro). Com `uf`, só as daquele
 * estado. Devolve só sigla e nome: a quantidade nunca sai daqui.
 *
 * Só aqui, na sugestão, hífen, espaço, apóstrofo e ponto não contam: quem digita "Mogi
 * Guaçu" acha "Mogi-Guaçu", e "santa barbara doeste" acha "Santa Bárbara d'Oeste". A busca no banco continua comparando o nome como gravado, e é por isso que
 * a sugestão devolve a grafia da cidade, que é a que vai para a busca.
 */
export function sugerirCidades(
  cidades: readonly CidadeAgrupada[],
  texto: string,
  uf?: string,
): CidadeDoCatalogo[] {
  const comeco = normalizarComoOBanco(texto);
  if (!comeco) return [];
  const solto = semSeparador(comeco);
  if (!solto) return [];
  const estado = uf?.trim().toUpperCase() || null;
  const achadas: CidadeDoCatalogo[] = [];
  for (const c of cidades) {
    if (estado && c.uf !== estado) continue;
    if (!semSeparador(c.chave).startsWith(solto)) continue;
    achadas.push({ uf: c.uf, cidade: c.cidade });
    if (achadas.length === MAXIMO_DE_SUGESTOES) break;
  }
  return achadas;
}
