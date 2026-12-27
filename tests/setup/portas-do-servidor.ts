import { posix } from "node:path";
import ts from "typescript";
import {
  BANCO_QUE_CONFERE,
  CONFERENCIAS,
  type Conferencia,
  FUNCOES_QUE_CONFEREM,
} from "./conferencias-aprovadas";

/*
 * Lê as portas do servidor (server functions e rotas com `handlers`) pela árvore do TypeScript e segue cada
 * uma na ordem do código, inclusive pelas funções que ela chama em outros arquivos de src. Quem usa:
 * tests/unit/portas-do-servidor.test.ts.
 *
 * Desvio: conferência só num lado de um `if`, `switch`, `&&` ou `try`, ou dentro de um laço, não vale depois dele.
 *
 * O que isto prova: a porta passa por uma conferência antes de usar a chave de serviço. O que NÃO prova:
 * - que a loja conferida é a mesma que foi lida ou gravada;
 * - que a porta obedece à resposta de uma função do banco: só que a leu;
 * - em porta pública que grava sem a chave de serviço, se o limite de chamadas vale em todos os caminhos: só que existe;
 * - a server function que grava só com a sessão da pessoa: quem recusa é o banco (RLS), provado em tests/sql;
 * - o motivo escrito em cada exceção, que é lido por gente;
 * - o método de um objeto montado em outra função, que não é seguido;
 * - se a função entregue a outra (`tentar(async () => ...)`) é mesmo chamada por ela: vale como chamada;
 * - o `loader` de página: ele roda também no navegador e só pode chamar server function, que é lida aqui (o teste cobra).
 */

/** "permissao": loja, papel ou segredo, um em cada lado do desvio também serve */
type Estado = ReadonlySet<Conferencia | "permissao">;
/** Depois de `return` ou `throw` nada roda: não tira conferência de quem segue pelo outro lado. */
const NAO_SEGUE: Estado = new Set([...CONFERENCIAS, "permissao"]);
const emTodos = (estados: Estado[]): Estado =>
  estados.reduce((x, y) => new Set([...x].filter((c) => y.has(c))), NAO_SEGUE);

export type Porta = {
  /** arquivo#nome (server function) ou arquivo#MÉTODO (rota) */
  id: string;
  tipo: "funcao" | "rota";
  arquivo: string;
  /** a server function passa pelo middleware de sessão */
  sessaoNoMiddleware: boolean;
  /** pode gravar: rota que não é GET ou server function POST */
  escreve: boolean;
  /** o que a porta conferiu, em qualquer ponto do caminho */
  conferiu: Set<Conferencia>;
  /** primeiro uso da chave de serviço antes de conferir loja, papel ou segredo */
  chaveSemConferencia: string | null;
  /** primeiro uso da chave de serviço antes do limite de chamadas ou do segredo */
  chaveSemLimite: string | null;
  /** as conferências aprovadas que ela usa */
  usou: Set<string>;
  /** o que ela chama com nome de conferência, não está na lista aprovada e não confere nada */
  desconhecidas: Set<string>;
};

type Achada = { m: Modulo; no: ts.Node; nome: string };

type Modulo = {
  arquivo: string;
  fonte: ts.SourceFile;
  declaradas: Map<string, ts.Node>;
  importadas: Map<string, { arquivo: string | null; nome: string }>;
  /** `const hub = await import("...")` */
  inteiros: Map<string, string>;
  /** `const admin = await loadAdmin()`: variável -> função chamada */
  recebidas: Map<string, string>;
};

type Andamento = Pick<
  Porta,
  "conferiu" | "chaveSemConferencia" | "chaveSemLimite" | "usou" | "desconhecidas"
> & {
  /** o que já foi conferido em todo caminho que chega até aqui */
  agora: Estado;
  /** função e o que já estava conferido ao entrar nela -> o que está conferido ao sair */
  prontas: Map<ts.Node, Map<string, Estado>>;
};

/** Nome de quem confere alguma coisa e recusa. */
const NOME_DE_CONFERENTE = /^(assert|exigir)[A-Z]/;
/** Nome de função do banco que responde se a pessoa pode. */
const NOME_DE_RPC_QUE_CONFERE =
  /^((is|has|can|eh|pode)_|brizu_(dona|gerencia|escopo|operador|profissional_do|pode|eh)_)/;

const comecar = (): Andamento => ({
  conferiu: new Set(),
  chaveSemConferencia: null,
  chaveSemLimite: null,
  usou: new Set(),
  desconhecidas: new Set(),
  agora: new Set(),
  prontas: new Map(),
});

const semEspera = (no: ts.Expression): ts.Expression =>
  ts.isAwaitExpression(no) || ts.isParenthesizedExpression(no) ? semEspera(no.expression) : no;

const textoDoNome = (nome: ts.PropertyName) =>
  ts.isIdentifier(nome) || ts.isStringLiteralLike(nome) ? nome.text : nome.getText();

/** Texto do módulo dentro de um `await import("...")`. */
function moduloDoImport(no: ts.Node): string | null {
  if (ts.isCallExpression(no) && no.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const alvo = no.arguments[0];
    return alvo && ts.isStringLiteralLike(alvo) ? alvo.text : null;
  }
  if (ts.isAwaitExpression(no) || ts.isParenthesizedExpression(no))
    return moduloDoImport(no.expression);
  return null;
}

/** `const { data, error } = await rpc(...)` em que a RESPOSTA não é usada depois: olhar só o erro não confere. */
function nuncaLida(no: ts.Node): boolean {
  if (!ts.isVariableDeclaration(no)) return false;
  const nomes = new Set<string>();
  const juntar = (n: ts.BindingName) => {
    if (ts.isIdentifier(n)) nomes.add(n.text);
    else for (const e of n.elements) if (ts.isBindingElement(e)) juntar(e.name);
  };
  const dado = ts.isObjectBindingPattern(no.name)
    ? no.name.elements.find((e) => (e.propertyName ?? e.name).getText() === "data")
    : undefined;
  juntar(dado?.name ?? no.name);
  let bloco: ts.Node = no;
  while (bloco.parent && !ts.isBlock(bloco)) bloco = bloco.parent;
  // o mesmo nome declarado de novo num bloco ou função de dentro é outra variável
  const declara = (n: ts.Node, dentro: ts.Node): boolean =>
    (ts.isVariableDeclaration(n) || ts.isParameter(n)) && nomeia(n.name)
      ? true
      : n !== dentro && (ts.isBlock(n) || ts.isFunctionLike(n))
        ? false
        : !!ts.forEachChild(n, (f) => declara(f, dentro));
  const nomeia = (n: ts.BindingName): boolean =>
    ts.isIdentifier(n)
      ? nomes.has(n.text)
      : n.elements.some((e) => ts.isBindingElement(e) && nomeia(e.name));
  const usa = (n: ts.Node): boolean => {
    if (n === no) return false;
    if (n !== bloco && (ts.isBlock(n) || ts.isFunctionLike(n)) && declara(n, n)) return false;
    // nome de campo (`x.data`, `{ data: y }`) não é a variável
    if (ts.isIdentifier(n) && nomes.has(n.text)) {
      const p = n.parent;
      return !(
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        (ts.isPropertyAssignment(p) && p.name === n) ||
        (ts.isBindingElement(p) && p.propertyName === n)
      );
    }
    return !!ts.forEachChild(n, usa);
  };
  return !usa(bloco);
}

export function criarLeitor(fontes: Map<string, string>) {
  const modulos = new Map<string, Modulo>();

  const resolver = (de: string, alvo: string): string | null => {
    const base = alvo.startsWith("@/")
      ? `src/${alvo.slice(2)}`
      : alvo.startsWith(".")
        ? posix.join(posix.dirname(de), alvo)
        : null;
    if (!base) return null;
    return (
      [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => fontes.has(f)) ?? null
    );
  };

  const abrir = (arquivo: string): Modulo => {
    const pronto = modulos.get(arquivo);
    if (pronto) return pronto;
    const tipo = arquivo.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const fonte = ts.createSourceFile(
      arquivo,
      fontes.get(arquivo)!,
      ts.ScriptTarget.Latest,
      true,
      tipo,
    );
    const m: Modulo = {
      arquivo,
      fonte,
      declaradas: new Map(),
      importadas: new Map(),
      inteiros: new Map(),
      recebidas: new Map(),
    };
    modulos.set(arquivo, m);
    const nomes = (
      itens: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
      alvo: ts.Expression,
    ) => {
      const de = resolver(arquivo, (alvo as ts.StringLiteral).text);
      for (const i of itens)
        m.importadas.set(i.name.text, { arquivo: de, nome: (i.propertyName ?? i.name).text });
    };
    const visitar = (no: ts.Node) => {
      if (ts.isFunctionDeclaration(no) && no.name) m.declaradas.set(no.name.text, no);
      if (ts.isImportDeclaration(no) && no.importClause?.namedBindings) {
        const b = no.importClause.namedBindings;
        if (ts.isNamedImports(b)) nomes(b.elements, no.moduleSpecifier);
        else {
          const de = resolver(arquivo, (no.moduleSpecifier as ts.StringLiteral).text);
          if (de) m.inteiros.set(b.name.text, de);
        }
      }
      if (
        ts.isExportDeclaration(no) &&
        no.moduleSpecifier &&
        no.exportClause &&
        ts.isNamedExports(no.exportClause)
      )
        nomes(no.exportClause.elements, no.moduleSpecifier);
      // `import("...").then((b) => b.fazer())`
      if (
        ts.isParameter(no) &&
        ts.isIdentifier(no.name) &&
        ts.isCallExpression(no.parent.parent) &&
        ts.isPropertyAccessExpression(no.parent.parent.expression)
      ) {
        const alvo = moduloDoImport(no.parent.parent.expression.expression);
        const de = alvo ? resolver(arquivo, alvo) : null;
        if (de) m.inteiros.set(no.name.text, de);
      }
      if (ts.isVariableDeclaration(no) && no.initializer) {
        const alvo = moduloDoImport(no.initializer);
        const de = alvo ? resolver(arquivo, alvo) : null;
        if (ts.isIdentifier(no.name)) {
          const chamada = semEspera(no.initializer);
          if (ts.isCallExpression(chamada) && ts.isIdentifier(chamada.expression))
            m.recebidas.set(no.name.text, chamada.expression.text);
          if (de) m.inteiros.set(no.name.text, de);
          else if (!m.declaradas.has(no.name.text)) m.declaradas.set(no.name.text, no.initializer);
        } else if (alvo && ts.isObjectBindingPattern(no.name))
          for (const e of no.name.elements)
            if (ts.isIdentifier(e.name))
              m.importadas.set(e.name.text, {
                arquivo: de,
                nome: (e.propertyName ?? e.name).getText(fonte),
              });
      }
      ts.forEachChild(no, visitar);
    };
    visitar(fonte);
    return m;
  };

  /** Onde a função está escrita, seguindo import e reexportação. */
  const acharFuncao = (m: Modulo, nome: string): Achada | null => {
    let onde = m;
    let qual = nome;
    for (let i = 0; i < 6; i++) {
      const no = onde.declaradas.get(qual);
      if (no) return ts.isFunctionLike(no) ? { m: onde, no, nome: qual } : null;
      const de = onde.importadas.get(qual);
      if (!de?.arquivo) return null;
      onde = abrir(de.arquivo);
      qual = de.nome;
    }
    return null;
  };

  /** `return supabaseAdmin`, `return { supabaseAdmin }` ou `() => supabaseAdmin`: entrega, não usa. */
  const entrega = (id: ts.Identifier) => {
    const pai = ts.isShorthandPropertyAssignment(id.parent) ? id.parent.parent : id;
    return ts.isReturnStatement(pai.parent) || ts.isArrowFunction(pai.parent);
  };

  /** A função só entrega a chave de serviço (loadAdmin e parecidas). */
  const entregaAChave = (no: ts.Node): boolean => {
    let achou = false;
    const olhar = (x: ts.Node) => {
      if (ts.isIdentifier(x) && x.text === "supabaseAdmin" && x.parent && entrega(x)) achou = true;
      ts.forEachChild(x, olhar);
    };
    olhar(no);
    return achou;
  };

  const ehChave = (m: Modulo, id: ts.Identifier) => {
    const pai = id.parent;
    if (ts.isBindingElement(pai) || ts.isImportSpecifier(pai) || ts.isExportSpecifier(pai))
      return false;
    if (ts.isVariableDeclaration(pai) && pai.name === id) return false;
    if (ts.isPropertyAccessExpression(pai) && pai.name === id) return false;
    if ((m.importadas.get(id.text)?.nome ?? id.text) === "supabaseAdmin") return !entrega(id);
    const origem = m.recebidas.get(id.text);
    const funcao = origem ? acharFuncao(m, origem) : null;
    return funcao !== null && entregaAChave(funcao.no);
  };

  /** `x.supabaseAdmin`, ou `ctx.admin` de requireApiAuth; `x.auth.admin` é outra coisa. */
  const ehChaveGuardada = ({ name, expression }: ts.PropertyAccessExpression) =>
    name.text === "supabaseAdmin" ||
    (name.text === "admin" &&
      !(ts.isPropertyAccessExpression(expression) && expression.name.text === "auth"));

  /** Os nomes possíveis de uma RPC: texto, ou variável com um texto (ou um de dois). */
  const nomesDaRpc = (m: Modulo, no: ts.Node | undefined): string[] => {
    if (!no) return [];
    if (ts.isStringLiteralLike(no)) return [no.text];
    if (ts.isConditionalExpression(no))
      return [...nomesDaRpc(m, no.whenTrue), ...nomesDaRpc(m, no.whenFalse)];
    if (ts.isIdentifier(no)) {
      const valor = m.declaradas.get(no.text);
      return valor && !ts.isIdentifier(valor) ? nomesDaRpc(m, valor) : [];
    }
    return [];
  };

  /** A função que a chamada roda, quando está escrita em src. */
  const destinoDe = (m: Modulo, alvo: ts.Expression): Achada | null => {
    if (ts.isIdentifier(alvo)) return acharFuncao(m, alvo.text);
    if (!ts.isPropertyAccessExpression(alvo)) return null;
    const inteiro = ts.isIdentifier(alvo.expression)
      ? m.inteiros.get(alvo.expression.text)
      : resolver(m.arquivo, moduloDoImport(alvo.expression) ?? "");
    return inteiro ? acharFuncao(abrir(inteiro), alvo.name.text) : null;
  };

  /** Anda na ordem do código e anota o que foi conferido e onde a chave de serviço apareceu. */
  const andar = (m: Modulo, no: ts.Node, a: Andamento, abertas: ts.Node[]) => {
    /** o que estava conferido em cada `return` da função e em cada `break` do `switch` */
    let retornos: Estado[] = [];
    let quebras: Estado[] | null = null;
    const anotar = (c: Conferencia) => {
      a.conferiu.add(c);
      a.agora = new Set([...a.agora, c]);
      if (c === "loja" || c === "papel" || c === "segredo")
        a.agora = new Set([...a.agora, "permissao"]);
    };
    /** Anda por um lado do desvio a partir do mesmo ponto e devolve o que ficou conferido no fim dele. */
    const lado = (inicio: Estado, ...partes: (ts.Node | undefined)[]): Estado => {
      a.agora = inicio;
      for (const parte of partes) if (parte) visitar(parte);
      return a.agora;
    };
    const usouAChave = (x: ts.Node) => {
      const linha = m.fonte.getLineAndCharacterOfPosition(x.getStart(m.fonte)).line + 1;
      const onde = `${m.arquivo}:${linha}`;
      const c = a.agora;
      if (!c.has("permissao")) a.chaveSemConferencia ??= onde;
      if (!c.has("limite") && !c.has("segredo")) a.chaveSemLimite ??= onde;
    };
    const seguir = (destino: Achada) => {
      if (abertas.includes(destino.no)) return;
      const chegada = [...a.agora].sort().join();
      const prontas = a.prontas.get(destino.no) ?? new Map<string, Estado>();
      a.prontas.set(destino.no, prontas);
      const saida = prontas.get(chegada);
      if (saida) a.agora = saida;
      else {
        andar(destino.m, destino.no, a, [...abertas, destino.no]);
        prontas.set(chegada, a.agora);
      }
    };
    /** O que está conferido quando a condição dá verdadeiro e quando dá falso: `!a || !confere()` */
    const condicao = (x: ts.Expression): { sim: Estado; nao: Estado } => {
      if (ts.isParenthesizedExpression(x)) return condicao(x.expression);
      if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) {
        const { sim, nao } = condicao(x.operand);
        return { sim: nao, nao: sim };
      }
      const sinal = ts.isBinaryExpression(x) ? x.operatorToken.kind : null;
      const ou = sinal === ts.SyntaxKind.BarBarToken;
      if (ts.isBinaryExpression(x) && (ou || sinal === ts.SyntaxKind.AmpersandAmpersandToken)) {
        const esquerda = condicao(x.left);
        a.agora = ou ? esquerda.nao : esquerda.sim;
        const direita = condicao(x.right);
        return ou
          ? { sim: emTodos([esquerda.sim, direita.sim]), nao: direita.nao }
          : { sim: direita.sim, nao: emTodos([esquerda.nao, direita.nao]) };
      }
      visitar(x);
      return { sim: a.agora, nao: a.agora };
    };
    /** `return false` e `return { ok: false }`: quem chamou não segue. */
    const recusa = (x: ts.Expression | undefined): boolean =>
      x !== undefined &&
      (x.kind === ts.SyntaxKind.FalseKeyword ||
        (ts.isObjectLiteralExpression(x) &&
          x.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              ["ok", "allowed"].includes(textoDoNome(p.name)) &&
              semEspera(p.initializer).getText().startsWith("false"),
          )));
    /** `if`, `switch`, `try`, laço e saída. Devolve false quando não é desvio. */
    const desviar = (x: ts.Node): boolean => {
      if (ts.isIfStatement(x) || ts.isConditionalExpression(x)) {
        const quando = condicao(ts.isIfStatement(x) ? x.expression : x.condition);
        const [sim, nao] = ts.isIfStatement(x)
          ? [x.thenStatement, x.elseStatement]
          : [x.whenTrue, x.whenFalse];
        a.agora = emTodos([lado(quando.sim, sim), lado(quando.nao, nao)]);
      } else if (
        ts.isBinaryExpression(x) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(x.operatorToken.kind)
      ) {
        visitar(x.left);
        const inicio = a.agora;
        a.agora = emTodos([inicio, lado(inicio, x.right)]);
      } else if (ts.isSwitchStatement(x)) {
        visitar(x.expression);
        const inicio = a.agora;
        const deFora = quebras;
        quebras = [];
        let fim = NAO_SEGUE;
        for (const caso of x.caseBlock.clauses)
          fim = lado(emTodos([inicio, fim]), ...caso.statements);
        if (!x.caseBlock.clauses.some(ts.isDefaultClause)) quebras.push(inicio);
        a.agora = emTodos([...quebras, fim]);
        quebras = deFora;
      } else if (ts.isTryStatement(x)) {
        const inicio = a.agora;
        const saidas = [lado(inicio, x.tryBlock)];
        if (x.catchClause) saidas.push(lado(inicio, x.catchClause));
        const fim = emTodos(saidas);
        // o `finally` roda mesmo quando a conferência recusou
        a.agora = x.finallyBlock ? new Set([...fim, ...lado(inicio, x.finallyBlock)]) : fim;
      } else if (ts.isIterationStatement(x, false)) {
        const inicio = a.agora;
        const deFora = quebras;
        quebras = null;
        ts.forEachChild(x, visitar);
        quebras = deFora;
        a.agora = inicio;
      } else if (ts.isReturnStatement(x) || ts.isThrowStatement(x)) {
        if (x.expression) visitar(x.expression);
        if (ts.isReturnStatement(x) && !recusa(x.expression)) retornos.push(a.agora);
        a.agora = NAO_SEGUE;
      } else if (ts.isBreakStatement(x) || ts.isContinueStatement(x)) {
        if (ts.isBreakStatement(x)) quebras?.push(a.agora);
        a.agora = NAO_SEGUE;
      } else return false;
      return true;
    };
    const visitar = (x: ts.Node): void => {
      // função guardada em variável só conta quando é chamada; a passada direto a outra função conta ali
      if (x !== no && ts.isFunctionDeclaration(x)) return;
      if (
        ts.isVariableDeclaration(x) &&
        ts.isIdentifier(x.name) &&
        x.initializer &&
        ts.isFunctionLike(x.initializer)
      )
        return;
      if (desviar(x)) return;
      if (x !== no && ts.isFunctionLike(x)) {
        const deFora = retornos;
        retornos = [];
        ts.forEachChild(x, visitar);
        a.agora = emTodos([...retornos, a.agora]);
        retornos = deFora;
        return;
      }
      if (ts.isCallExpression(x)) {
        const alvo = x.expression;
        const nome = ts.isIdentifier(alvo)
          ? alvo.text
          : ts.isPropertyAccessExpression(alvo)
            ? alvo.name.text
            : null;
        const destino = destinoDe(m, alvo);
        const id = destino ? `${destino.m.arquivo}#${destino.nome}` : `${m.arquivo}#${nome}`;
        const aprovada = destino ? FUNCOES_QUE_CONFEREM[id] : undefined;
        // quem confere recebe a chave para conferir com ela: passá-la a ele não é uso
        const recebeAChave = aprovada?.confere === "loja";
        x.arguments.forEach((arg) => {
          if (!recebeAChave || !ts.isIdentifier(arg)) visitar(arg);
        });
        if (aprovada) {
          a.usou.add(id);
          anotar(aprovada.confere);
          return;
        }
        if (nome && NOME_DE_CONFERENTE.test(nome)) {
          const sozinha = comecar();
          if (destino) andar(destino.m, destino.no, sozinha, [destino.no]);
          if (!sozinha.conferiu.size) a.desconhecidas.add(id);
        }
        // `x.auth.getUser(...)`: o servidor do Auth confere o token
        if (
          nome === "getUser" &&
          ts.isPropertyAccessExpression(alvo) &&
          ts.isPropertyAccessExpression(alvo.expression) &&
          alvo.expression.name.text === "auth"
        )
          anotar("sessao");
        const rpcs = nome === "rpc" ? nomesDaRpc(m, x.arguments[0]) : [];
        for (const r of rpcs)
          if (r in BANCO_QUE_CONFERE) a.usou.add(r);
          else if (NOME_DE_RPC_QUE_CONFERE.test(r)) a.desconhecidas.add(r);
        if (rpcs.length && rpcs.every((r) => r in BANCO_QUE_CONFERE)) {
          // resposta jogada fora, ou guardada e nunca lida, não confere nada
          let topo: ts.Node = x;
          while (ts.isAwaitExpression(topo.parent) || ts.isParenthesizedExpression(topo.parent))
            topo = topo.parent;
          if (!ts.isExpressionStatement(topo.parent) && !nuncaLida(topo.parent)) {
            anotar(rpcs.every((r) => BANCO_QUE_CONFERE[r] === "papel") ? "papel" : "loja");
            return;
          }
        }
        if (destino) {
          // `(await loadAdmin()).from(...)`: a chave é usada ali mesmo, sem passar por variável
          let topo: ts.Node = x;
          while (ts.isAwaitExpression(topo.parent) || ts.isParenthesizedExpression(topo.parent))
            topo = topo.parent;
          if (!ts.isVariableDeclaration(topo.parent) && entregaAChave(destino.no)) usouAChave(x);
          seguir(destino);
          return;
        }
        visitar(alvo);
        return;
      }
      // função entregue como valor, `resolver(slug, consultar)` ou `{ consultar }`: quem recebe a chama
      if (
        ts.isIdentifier(x) &&
        ((ts.isCallExpression(x.parent) && x.parent.expression !== x) ||
          (ts.isPropertyAssignment(x.parent) && x.parent.initializer === x) ||
          ts.isShorthandPropertyAssignment(x.parent))
      ) {
        const entregue = acharFuncao(m, x.text);
        if (entregue) seguir(entregue);
      }
      const chave =
        (ts.isIdentifier(x) && ehChave(m, x)) ||
        (ts.isPropertyAccessExpression(x) && ehChaveGuardada(x));
      if (chave) usouAChave(x);
      ts.forEachChild(x, visitar);
    };
    if (ts.isFunctionLike(no) && "body" in no && no.body) visitar(no.body as ts.Node);
    else ts.forEachChild(no, visitar);
    a.agora = emTodos([...retornos, a.agora]);
  };

  /** Tudo o que a função chama, direto ou por outra: funções do banco, tabelas e nomes. */
  const alcance = (id: string): Set<string> => {
    const [arquivo, nome] = id.split("#");
    const nomes = new Set<string>();
    const vistas = new Set<ts.Node>();
    const olhar = (m: Modulo, no: ts.Node) => {
      if (ts.isCallExpression(no)) {
        const alvo = no.expression;
        const chamada = ts.isPropertyAccessExpression(alvo) ? alvo.name.text : alvo.getText();
        nomes.add(chamada);
        if (chamada === "rpc") for (const r of nomesDaRpc(m, no.arguments[0])) nomes.add(r);
        const tabela = no.arguments[0];
        if (chamada === "from" && tabela && ts.isStringLiteralLike(tabela)) nomes.add(tabela.text);
        const destino = destinoDe(m, alvo);
        if (destino && !vistas.has(destino.no)) {
          vistas.add(destino.no);
          olhar(destino.m, destino.no);
        }
      }
      ts.forEachChild(no, (x) => olhar(m, x));
    };
    const achada = fontes.has(arquivo) ? acharFuncao(abrir(arquivo), nome) : null;
    if (achada) olhar(achada.m, achada.no);
    return nomes;
  };

  const portas: Porta[] = [];
  const porta = (
    m: Modulo,
    dados: Pick<Porta, "id" | "tipo" | "sessaoNoMiddleware" | "escreve">,
    codigo: ts.Node | null,
  ) => {
    const a = comecar();
    if (codigo) {
      // `handler(funcao)` e `POST: funcao`: segue até onde ela está escrita
      const achada = ts.isIdentifier(codigo) ? acharFuncao(m, codigo.text) : null;
      andar(achada?.m ?? m, achada?.no ?? codigo, a, []);
    }
    const { agora: _agora, prontas: _prontas, ...achado } = a;
    portas.push({ ...dados, arquivo: m.arquivo, ...achado });
  };

  /** `so`: só as portas desse arquivo (as chamadas dele seguem por todas as fontes). */
  const ler = (so?: string): Porta[] => {
    portas.length = 0;
    for (const [arquivo, texto] of fontes) {
      if ((so && so !== arquivo) || !/createServerFn|\bhandlers\b/.test(texto)) continue;
      const m = abrir(arquivo);
      const visitar = (no: ts.Node) => {
        if (
          ts.isCallExpression(no) &&
          ts.isIdentifier(no.expression) &&
          (m.importadas.get(no.expression.text)?.nome ?? no.expression.text) === "createServerFn"
        ) {
          let topo: ts.Node = no;
          let sessao = false;
          let codigo: ts.Node | null = null;
          while (
            (ts.isPropertyAccessExpression(topo.parent) || ts.isCallExpression(topo.parent)) &&
            topo.parent.expression === topo
          ) {
            topo = topo.parent;
            if (!ts.isCallExpression(topo) || !ts.isPropertyAccessExpression(topo.expression))
              continue;
            const passo = topo.expression.name.text;
            const valor = topo.arguments[0];
            if (passo === "middleware" && valor && ts.isArrayLiteralExpression(valor))
              sessao = valor.elements.some(
                // requireConfirmacao traz o requireSupabaseAuth dentro (o teste cobra); requireSessaoNaEntrada não conta
                (e) =>
                  ts.isIdentifier(e) &&
                  /^require(SupabaseAuth(OuSuporte)?|Confirmacao)$/.test(e.text),
              );
            if (passo === "handler") codigo = valor ?? null;
          }
          const dona = topo.parent;
          // criada dentro de uma função (que entrega a porta pronta a outros arquivos): o código de quem a usa
          // não é visto daqui, então vira porta sem conferência nenhuma
          const noTopo =
            ts.isVariableDeclaration(dona) && ts.isSourceFile(dona.parent.parent.parent);
          const nome = noTopo ? dona.name.getText(m.fonte) : "?";
          if (!noTopo) {
            sessao = false;
            codigo = null;
          }
          // opções que não dá para ler contam como POST
          const opcoes = no.arguments[0];
          const metodo =
            opcoes && ts.isObjectLiteralExpression(opcoes)
              ? opcoes.properties.find((p) => p.name && textoDoNome(p.name) === "method")
              : opcoes;
          const post =
            metodo !== undefined &&
            !(
              ts.isPropertyAssignment(metodo) &&
              ts.isStringLiteralLike(metodo.initializer) &&
              metodo.initializer.text === "GET"
            );
          porta(
            m,
            { id: `${arquivo}#${nome}`, tipo: "funcao", sessaoNoMiddleware: sessao, escreve: post },
            codigo,
          );
        }
        if (
          (ts.isPropertyAssignment(no) || ts.isShorthandPropertyAssignment(no)) &&
          textoDoNome(no.name) === "handlers"
        ) {
          const metodos =
            ts.isPropertyAssignment(no) && ts.isObjectLiteralExpression(no.initializer)
              ? no.initializer.properties
              : null;
          // `handlers` que não é um objeto escrito ali não dá para ler: vira porta sem conferência nenhuma
          if (!metodos)
            porta(
              m,
              { id: `${arquivo}#?`, tipo: "rota", sessaoNoMiddleware: false, escreve: true },
              null,
            );
          for (const h of metodos ?? []) {
            const metodo = h.name ? textoDoNome(h.name) : "?";
            porta(
              m,
              {
                id: `${arquivo}#${metodo}`,
                tipo: "rota",
                sessaoNoMiddleware: false,
                escreve: !["GET", "HEAD", "OPTIONS"].includes(metodo),
              },
              ts.isPropertyAssignment(h) ? h.initializer : h,
            );
          }
        }
        ts.forEachChild(no, visitar);
      };
      visitar(m.fonte);
    }
    return [...portas];
  };
  return { ler, alcance };
}

export const lerPortas = (fontes: Map<string, string>, so?: string) => criarLeitor(fontes).ler(so);
