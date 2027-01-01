// Leitura estrutural de migrações SQL para os testes: o que é comando de verdade, sem comentários nem
// conteúdo de strings. Segue as regras léxicas do PostgreSQL:
// - comentários: -- até o fim da linha, e /* */ ANINHÁVEIS (contados até a profundidade zerar);
// - o miolo das strings: '...' ('' é aspa), E'...' (barra invertida escapa) e dollar-quoted $tag$...$tag$,
//   inclusive corpos de função;
// - $ grudado em identificador (preco$b$, ação$b$) faz parte do nome e não abre dollar-quote; logo depois
//   de um dollar-quote fechado ($a$...$a$$b$...$b$), abre outro;
// - identificadores entre aspas duplas ("a--b", "a""b") passam inteiros: não abrem comentário nem string.
// Identificador sem aspas, como no PostgreSQL: letras (inclusive não ASCII), dígitos, _ e $.
// O que sai vira espaços; quebras de linha e posições ficam, para comparar com o texto original.
// O auxiliar só tira comentário e string e confere a estrutura da transação; o que cada migração pode
// conter (UPDATE, índice, colunas) quem afirma é o teste dela.

const branco = (trecho: string) => trecho.replace(/[^\n]/g, " ");
const letraDeIdentificador = /[\p{L}\p{N}_$]/u;

export function soComandos(texto: string): string {
  let saida = "";
  let i = 0;
  // o caractere anterior foi lido como parte de um identificador sem aspas (não de string nem de tag)
  let noIdentificador = false;
  while (i < texto.length) {
    const c = texto[i];
    const dolar =
      c === "$" && !noIdentificador ? /^\$([\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(texto.slice(i)) : null;
    const escape = (c === "E" || c === "e") && texto[i + 1] === "'" && !noIdentificador;
    noIdentificador = false;
    if (dolar) {
      const fim = texto.indexOf(dolar[0], i + dolar[0].length);
      const ate = fim === -1 ? texto.length : fim + dolar[0].length;
      saida += branco(texto.slice(i, ate));
      i = ate;
    } else if (c === "'" || escape) {
      const abre = escape ? i + 1 : i;
      let fim = abre + 1;
      while (fim < texto.length) {
        if (escape && texto[fim] === "\\") fim += 2;
        else if (texto[fim] === "'" && texto[fim + 1] === "'") fim += 2;
        else if (texto[fim] === "'") break;
        else fim += 1;
      }
      saida +=
        texto.slice(i, abre + 1) +
        branco(texto.slice(abre + 1, fim)) +
        (fim < texto.length ? "'" : "");
      i = fim + 1;
    } else if (c === '"') {
      let fim = i + 1;
      while (fim < texto.length && !(texto[fim] === '"' && texto[fim + 1] !== '"')) {
        fim += texto[fim] === '"' ? 2 : 1;
      }
      const ate = Math.min(fim + 1, texto.length);
      saida += texto.slice(i, ate);
      i = ate;
    } else if (c === "-" && texto[i + 1] === "-") {
      const fim = texto.indexOf("\n", i);
      const ate = fim === -1 ? texto.length : fim;
      saida += branco(texto.slice(i, ate));
      i = ate;
    } else if (c === "/" && texto[i + 1] === "*") {
      let fim = i + 2;
      let profundidade = 1;
      while (fim < texto.length && profundidade > 0) {
        if (texto[fim] === "/" && texto[fim + 1] === "*") {
          profundidade += 1;
          fim += 2;
        } else if (texto[fim] === "*" && texto[fim + 1] === "/") {
          profundidade -= 1;
          fim += 2;
        } else fim += 1;
      }
      saida += branco(texto.slice(i, fim));
      i = fim;
    } else {
      saida += c;
      noIdentificador = letraDeIdentificador.test(c);
      i += 1;
    }
  }
  return saida;
}

// Valor do literal '...' de um comando, lido no texto original. `codigo` é soComandos(sql); `nome` é o
// parâmetro (lock_timeout). A busca é feita em `codigo`, onde comentário e string já são espaço, então um
// comentário que cite o mesmo parâmetro não atrapalha. Devolve undefined se o comando não tiver literal.
export function valorDoLiteral(
  sql: string,
  codigo: string,
  nome: string,
  desde = 0,
  ate = codigo.length,
) {
  const m = new RegExp(`\\b${nome}\\s*=\\s*'`, "i").exec(codigo.slice(desde, ate));
  if (!m) return undefined;
  const abre = desde + m.index + m[0].length - 1;
  const fecha = codigo.indexOf("'", abre + 1);
  return fecha === -1 ? undefined : sql.slice(abre + 1, fecha).replace(/''/g, "'");
}

export type TransacaoEsperada = {
  lockTimeout: string;
  statementTimeout: string;
  alterTable: number;
  addColumn: number;
};

// Problemas para uma migração que reescreve tabela: ela inteira é UMA transação, com os dois prazos logo
// depois do BEGIN, e as reescritas são exatamente as previstas. Lista vazia = tudo certo.
export function problemasDeTransacaoUnica(sql: string, esperado: TransacaoEsperada): string[] {
  const problemas: string[] = [];
  const codigo = soComandos(sql);
  const inicio =
    /^\s*BEGIN\s*;\s*SET\s+LOCAL\s+lock_timeout\s*=\s*'\s*'\s*;\s*SET\s+LOCAL\s+statement_timeout\s*=\s*'\s*'\s*;/i.exec(
      codigo,
    );
  if (!inicio) {
    problemas.push("não começa com BEGIN; e os dois SET LOCAL de prazo");
  } else {
    // os valores ficam dentro de strings: lidos no texto original, na posição do próprio comando
    const lock = valorDoLiteral(sql, codigo, "lock_timeout", 0, inicio[0].length);
    const statement = valorDoLiteral(sql, codigo, "statement_timeout", 0, inicio[0].length);
    if (lock !== esperado.lockTimeout)
      problemas.push(`lock_timeout ${lock}, esperado ${esperado.lockTimeout}`);
    if (statement !== esperado.statementTimeout)
      problemas.push(`statement_timeout ${statement}, esperado ${esperado.statementTimeout}`);
  }
  if (!/COMMIT\s*;\s*$/i.test(codigo)) problemas.push("não termina com COMMIT;");
  // controle de transação por comando (o que abre comando, depois de um ';'): só o BEGIN do começo e o
  // COMMIT do fim. END é sinônimo de COMMIT; ROLLBACK, ABORT e PREPARE TRANSACTION também encerram.
  // CASE ... END fica no meio do comando e não conta. ROLLBACK TO SAVEPOINT também conta e reprova: é
  // conservador, porque a migração de transação única não precisa de savepoint.
  // um ';' dentro de identificador entre aspas ("a;b") não separa comandos
  const controle = codigo
    .replace(/"(?:[^"]|"")*"/g, (identificador) => '"'.padEnd(identificador.length - 1, "_") + '"')
    .split(";")
    .map((comando) => comando.trim())
    .filter((comando) =>
      /^(begin|start\s+transaction|commit|end|rollback|abort|prepare\s+transaction)\b/i.test(
        comando,
      ),
    );
  if (controle.length !== 2) {
    problemas.push(
      `${controle.length} comandos de controle de transação, esperado 2 (BEGIN e COMMIT)`,
    );
  }
  const conta = (re: RegExp) => [...codigo.matchAll(re)].length;
  const alter = conta(/\balter\s+table\b/gi);
  if (alter !== esperado.alterTable)
    problemas.push(`${alter} ALTER TABLE, esperado ${esperado.alterTable}`);
  const add = conta(/\badd\s+column\b/gi);
  if (add !== esperado.addColumn)
    problemas.push(`${add} ADD COLUMN, esperado ${esperado.addColumn}`);
  return problemas;
}
