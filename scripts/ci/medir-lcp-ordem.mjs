// Modo A/B do medir-lcp.mjs: base e alvo medidos no MESMO runner, intercalados,
// para a classe da máquina ser a mesma por construção (dimensão 5). Funções
// puras, testadas em tests/unit/medir-lcp-ordem.test.ts.

const NOME = /^[a-z][a-z0-9-]{0,19}$/;

/**
 * Lê VARIANTES="base=https://localhost:4432,alvo=https://localhost:4431".
 * Devolve [{ nome, url }] na ordem dada, ou lança erro com o motivo.
 */
export function lerVariantes(texto) {
  const partes = String(texto ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (partes.length < 2) throw new Error("VARIANTES precisa de pelo menos duas: nome=url,nome=url");
  const vistos = new Set();
  return partes.map((parte) => {
    const i = parte.indexOf("=");
    const nome = i > 0 ? parte.slice(0, i) : "";
    const url = i > 0 ? parte.slice(i + 1) : "";
    if (!NOME.test(nome)) throw new Error(`nome de variante inválido: "${nome}"`);
    if (vistos.has(nome)) throw new Error(`variante repetida: "${nome}"`);
    vistos.add(nome);
    let endereco;
    try {
      endereco = new URL(url);
    } catch {
      throw new Error(`endereço inválido para "${nome}": "${url}"`);
    }
    if (endereco.protocol !== "https:" && endereco.protocol !== "http:") {
      throw new Error(`endereço de "${nome}" precisa ser http(s)`);
    }
    return { nome, url: endereco.origin };
  });
}

/**
 * A ordem das medições: para cada execução, método e página, uma medição de
 * cada variante, uma logo depois da outra. Nas execuções pares a ordem das
 * variantes se inverte (base, alvo; depois alvo, base), para nenhuma levar
 * sempre a vantagem ou o custo de vir primeiro (cache do disco, aquecimento).
 */
export function ordemDasMedicoes({ execucoes, metodos, paginas, variantes }) {
  const ordem = [];
  for (let execucao = 1; execucao <= execucoes; execucao++) {
    const vez = execucao % 2 === 1 ? variantes : [...variantes].reverse();
    for (const metodo of metodos) {
      for (const pagina of paginas) {
        for (const variante of vez) ordem.push({ execucao, metodo, pagina, variante });
      }
    }
  }
  return ordem;
}
