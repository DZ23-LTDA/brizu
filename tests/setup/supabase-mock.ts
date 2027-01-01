/**
 * Mock chainable estilo PostgREST/supabase-js para testes — o mock ÚNICO do
 * Supabase nos testes.
 *
 * Uso básico (leitura):
 *   const sb = makeSupabaseMock({
 *     business_hours: [{ weekday: 1, opens_at: "09:00", closes_at: "19:00", closed: false, ... }],
 *     professionals: [{ id: "p1", name: "Ana" }],
 *   });
 *   vi.doMock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: sb }));
 *
 * A resolução acontece quando o builder é "await"ado (thenable) ou quando
 * .maybeSingle/.single são chamados.
 *
 * Aplicados como no PostgREST: eq, neq, gt, gte, lt, lte, in, is, like, ilike, not(col, op,
 * valor), or("a.eq.1,b.is.null,c.in.(x,y),and(d.eq.1,e.gt.2)"), order (várias colunas,
 * ascending/nullsFirst), range e limit; abortSignal(sinal) já abortado faz a
 * consulta falhar como o fetch abortado. Como no SQL, NULL nunca satisfaz
 * eq/neq/gt/gte/lt/lte/in/like (só `is`). Datas ISO são comparadas pelo instante
 * (`...T12:00:00Z` = `...T12:00:00.000Z`, como timestamptz). Um `or`/`not`
 * com operador não suportado falha no modo estrito e é ignorado no legado.
 *
 * Opções (segundo argumento, todas opcionais):
 *   - `gravar: true` — MODO ESTRITO: insert/update/upsert/delete alteram as
 *     fixtures, como o banco; com `.select()` depois da gravação devolvem as
 *     linhas afetadas, sem ele `data` é null (`return=minimal`). Também:
 *     tabela não declarada nas fixtures dá erro 42P01, RPC sem handler dá erro
 *     PGRST202, `.single()` com 0 ou várias linhas e `.maybeSingle()` com
 *     várias dão erro PGRST116. Sem `gravar`, o comportamento é o legado
 *     (gravações só encadeiam e devolvem as linhas; RPC sem handler = sucesso).
 *   - `erros` — `{ "tabela.operacao": { message, code? } }` faz aquela operação
 *     falhar (operacao: select | insert | update | upsert | delete).
 *   - `vazios` — `["tabela.operacao"]`: a operação "dá certo" mas não confirma
 *     nada (`{ data: null, error: null }`, nada gravado) — o ACK vazio que o
 *     PostgREST devolve quando a RLS barra a linha em silêncio.
 *   - `colunas` — `{ tabela: ["col", ...] }`: esquema declarado. Com ele, filtro
 *     (eq/in/order/or/not...), projeção do select ou gravação com coluna fora da lista falha com
 *     `{ code: "42703" }`, como coluna inexistente no Postgres. Sem ele a coluna
 *     não é conferida (o mock não conhece o esquema real).
 *   - `unicas` — `{ tabela: ["col1", "col2"] }` (uma chave) ou
 *     `{ tabela: [["a"], ["b", "c"]] }` (várias): com `gravar`, insert (ou a
 *     parte nova de um upsert) que repete uma chave — contra a tabela ou dentro
 *     do próprio lote — falha com `{ code: "23505" }`. Com chaves declaradas, o
 *     `onConflict` do upsert tem de ser uma delas ou a chave primária `id`
 *     (em qualquer ordem); senão falha com `{ code: "42P10" }`, como no banco
 *     sem índice único que corresponda. Sem `unicas` o mock não conhece os
 *     índices e aceita qualquer `onConflict`.
 *   - upsert com `{ ignoreDuplicates: true }` (ON CONFLICT DO NOTHING): a linha
 *     que casa com `onConflict` fica como está e não entra no `count` nem nas
 *     linhas devolvidas; sem ele, a existente é atualizada (DO UPDATE). No DO
 *     UPDATE, duas linhas do MESMO lote com a mesma chave do `onConflict` falham
 *     com `{ code: "21000" }` ("cannot affect row a second time"), com ou sem
 *     `unicas`; nada é gravado.
 *   - `padroes` — `{ tabela: { coluna: valor } }`: com `gravar`, linha nova
 *     (insert ou upsert) recebe as colunas omitidas, como o DEFAULT do banco.
 *   - contagem: `select(cols, { count: "exact", head: true })` devolve
 *     `count` (total que casa, sem range/limit) e `data` null; `delete({ count })`
 *     devolve em `count` quantas linhas apagou.
 *   - `rpc` — `{ nome: (args) => resultado }`; o resultado pode ser
 *     `{ data, error }` ou só o valor de `data`. Como no supabase-js, aceita
 *     `.rpc(nome, args).abortSignal(sinal)`: sinal já abortado falha sem
 *     chamar o handler; abortado DURANTE o handler, o efeito dele fica (o banco
 *     executou) mas quem chamou recebe o erro do abort. Limitação: o sinal tem
 *     de ser encadeado na mesma expressão do rpc (antes de qualquer await).
 *
 * Toda chamada fica em `sb.chamadas` (tabela, operação, dados, filtros — inclusive
 * or/not/order/range/limit), para o teste conferir O QUE foi gravado e com
 * quais filtros, em vez de ler o código-fonte. Leituras e gravações trabalham
 * com cópias profundas: alterar um resultado não altera a tabela.
 */
import { randomUUID } from "node:crypto";
import type { Database } from "@/integrations/supabase/types";
export type TableFixtures = Record<string, Array<Record<string, unknown>>>;

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Operacao = "select" | "insert" | "update" | "upsert" | "delete";
type ErroMock = { message: string; code?: string };
type Resultado = { data: unknown; error: ErroMock | null; count?: number | null };
type Ordem = { coluna: string; asc: boolean; nullsFirst: boolean };

export type ChamadaSupabase = {
  tabela: string;
  operacao: Operacao;
  dados?: unknown;
  opcoes?: unknown;
  filtros: Array<[string, string, unknown]>;
};

type ChamadaRpc = { nome: string; args: unknown };

export type OpcoesSupabaseMock = {
  gravar?: boolean;
  erros?: Record<string, ErroMock>;
  /** Operações que devolvem ACK vazio (sem erro e sem linha), ex. "tabela.insert". */
  vazios?: readonly string[];
  /** Esquema declarado por tabela: coluna fora da lista dá 42703. */
  colunas?: Record<string, string[]>;
  rpc?: Record<string, (args: unknown) => unknown>;
  /**
   * Chaves únicas por tabela (com `gravar`): uma chave (`["a", "b"]`) ou várias
   * (`[["a"], ["b", "c"]]`). Chave repetida falha com 23505; upsert com
   * `onConflict` que não é uma delas (nem `id`) falha com 42P10.
   */
  unicas?: Record<string, string[] | string[][]>;
  /** Valores padrão das colunas por tabela (com `gravar`), como o DEFAULT do banco. */
  padroes?: Record<string, Row>;
  /** Corta cada resposta em tantas linhas, como o PGRST_DB_MAX_ROWS do servidor. */
  tetoDeLinhas?: number;
};

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const nulo = (v: unknown) => v === null || v === undefined;
const copia = <T>(v: T): T => structuredClone(v);

/** Valor comparável: instante para datas ISO; o próprio valor no resto. */
function chave(v: unknown): unknown {
  if (typeof v === "string" && ISO.test(v)) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return v;
}
function igual(a: unknown, b: unknown): boolean {
  if (nulo(a) || nulo(b)) return false;
  if (a === b) return true;
  const ca = chave(a);
  const cb = chave(b);
  if (ca === cb) return true;
  // valores vindos de filtro em texto (or/not): "true" = true, "5" = 5
  return typeof a !== "object" && typeof b !== "object" && String(ca) === String(cb);
}
function comparar(a: unknown, b: unknown): number {
  const ca = chave(a) as number | string;
  const cb = chave(b) as number | string;
  if (typeof ca === "number" && typeof cb === "string" && cb.trim() !== "" && !Number.isNaN(+cb))
    return ca - Number(cb);
  return ca < cb ? -1 : ca > cb ? 1 : 0;
}

const OPERADORES: Record<string, (v: unknown, alvo: unknown) => boolean> = {
  eq: (v, alvo) => igual(v, alvo),
  neq: (v, alvo) => !nulo(v) && !nulo(alvo) && !igual(v, alvo),
  gt: (v, alvo) => !nulo(v) && !nulo(alvo) && comparar(v, alvo) > 0,
  gte: (v, alvo) => !nulo(v) && !nulo(alvo) && comparar(v, alvo) >= 0,
  lt: (v, alvo) => !nulo(v) && !nulo(alvo) && comparar(v, alvo) < 0,
  lte: (v, alvo) => !nulo(v) && !nulo(alvo) && comparar(v, alvo) <= 0,
  in: (v, alvo) => !nulo(v) && (alvo as unknown[]).some((a) => igual(v, a)),
  is: (v, alvo) => (alvo === null ? nulo(v) : v === alvo),
  // LIKE/ILIKE do Postgres: % (ou * , como no PostgREST) = qualquer sequência, _ = um caractere,
  // \ escapa; NULL nunca casa
  like: (v, alvo) => !nulo(v) && !nulo(alvo) && padraoLike(String(alvo), false).test(String(v)),
  ilike: (v, alvo) => !nulo(v) && !nulo(alvo) && padraoLike(String(alvo), true).test(String(v)),
};

/**
 * Valor de uma coluna como o PostgREST a filtra: "col", "col->>chave" (o
 * valor da chave do JSON como TEXTO), "col->chave" (o valor do JSON) e
 * "rel.col" (coluna de uma relação embutida, como em `professionals!inner(...)`
 * filtrada por `.eq("professionals.active", true)`). Relação embutida em
 * LISTA devolve a lista dos valores (a linha casa se algum casar).
 * Limitações (falham alto no builder, não filtram em silêncio): só UM nível de
 * JSON com chave identificador (`a->b->>c`, `a->>0` e chave com hífen dão
 * erro). `->>` de objeto/array lança (o texto canônico do jsonb não é
 * reproduzido): compare só escalares por `->>`. O embutido devolvido também é
 * filtrado como no PostgREST: em lista, só os itens que casam; objeto que não
 * casa vira null (sem !inner, a linha-mãe fica).
 */
function valorColuna(r: Row, col: string): unknown {
  const json = /^([A-Za-z_][A-Za-z0-9_]*)(->>?)([A-Za-z_][A-Za-z0-9_]*)$/.exec(col);
  if (json) {
    const base = r[json[1]!];
    if (nulo(base)) return null;
    // coluna-base não objeto/array: o mock não sabe o tipo da coluna e trata como
    // coluna escalar (o Postgres dá erro de tipo, 42883). Limitação: um jsonb que
    // guarda um escalar daria NULL no Postgres; use objeto ou array na fixture
    if (typeof base !== "object") throw new Error(`mock: ${json[1]} não é JSON (${col})`);
    // JSON array com chave de texto: NULL no Postgres
    if (Array.isArray(base)) return null;
    const v = (base as Row)[json[3]!];
    if (nulo(v)) return null;
    // objeto/array: "->" seria comparado por igualdade de JSON e "->>" pelo
    // texto canônico do jsonb (espaços, ordem das chaves); o mock não faz
    // nenhum dos dois e falha alto em vez de comparar errado (só escalares)
    if (typeof v === "object") throw new Error(`mock: JSON objeto/array não suportado (${col})`);
    if (json[2] === "->") return v;
    return String(v);
  }
  const ponto = col.indexOf(".");
  if (ponto > 0) {
    const rel = r[col.slice(0, ponto)];
    const c = col.slice(ponto + 1);
    // chave ausente (undefined) é fixture sem o embutido, não relação nula
    if (rel === undefined)
      throw new Error(`mock: a linha não traz a relação embutida "${col.slice(0, ponto)}"`);
    if (Array.isArray(rel)) return rel.map((x) => (nulo(x) ? null : (x as Row)[c]));
    return nulo(rel) || typeof rel !== "object" ? null : (rel as Row)[c];
  }
  return r[col];
}

/** aplica o operador ao valor da coluna; relação em lista: casa se algum item casar */
function casaColuna(r: Row, col: string, f: (v: unknown) => boolean): boolean {
  const v = valorColuna(r, col);
  // relação em LISTA (não coluna array dentro da relação): casa se algum item casar
  const ponto = col.indexOf(".");
  if (ponto > 0 && !col.includes("->") && Array.isArray(r[col.slice(0, ponto)]))
    return (v as unknown[]).some(f);
  return f(v);
}

function padraoLike(padrao: string, semCaixa: boolean): RegExp {
  let re = "";
  for (let i = 0; i < padrao.length; i++) {
    const c = padrao[i]!;
    if (c === "\\" && i + 1 < padrao.length)
      re += padrao[++i]!.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    else if (c === "%" || c === "*") re += "[\\s\\S]*";
    else if (c === "_") re += "[\\s\\S]";
    else re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, semCaixa ? "iu" : "u");
}

/** Valor de filtro em texto do PostgREST: null/true/false, lista (a,b), aspas. */
function valorTexto(op: string, bruto: string): unknown {
  const tira = (s: string) => s.trim().replace(/^"(.*)"$/, "$1");
  if (op === "in") {
    const m = /^\((.*)\)$/.exec(bruto.trim());
    if (!m) throw new Error(`in sem lista: ${bruto}`);
    return m[1] === "" ? [] : dividir(m[1]).map(tira);
  }
  const v = tira(bruto);
  if (op === "is") {
    if (v === "null") return null;
    if (v === "true") return true;
    if (v === "false") return false;
  }
  return v;
}

/** Divide por vírgula fora de parênteses e de aspas. */
function dividir(s: string): string[] {
  const partes: string[] = [];
  let atual = "";
  let nivel = 0;
  let aspas = false;
  for (const c of s) {
    if (c === '"') aspas = !aspas;
    if (!aspas && c === "(") nivel++;
    if (!aspas && c === ")") nivel--;
    if (!aspas && nivel === 0 && c === ",") {
      partes.push(atual);
      atual = "";
    } else atual += c;
  }
  partes.push(atual);
  return partes.map((p) => p.trim()).filter((p) => p !== "");
}

/** "col.op.valor" ou "col.not.op.valor" → predicado. */
function condicaoTexto(expr: string): Filter {
  // grupos aninhados do PostgREST: and(a,b) / or(a,b) / not.and(...)
  const grupo = /^(not\.)?(and|or)\(([\s\S]*)\)$/.exec(expr.trim());
  if (grupo) {
    const [, negado, tipo, dentro] = grupo;
    const ramos = dividir(dentro!).map(condicaoTexto);
    const f: Filter =
      tipo === "and" ? (r) => ramos.every((g) => g(r)) : (r) => ramos.some((g) => g(r));
    return negado ? (r) => !f(r) : f;
  }
  // coluna só com letras, números, _ (nada de parênteses ou ->> : não suportado)
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?(eq|neq|gt|gte|lt|lte|in|is)\.([\s\S]*)$/.exec(
    expr.trim(),
  );
  if (!m) throw new Error(`filtro não suportado pelo mock: ${expr}`);
  const [, col, negado, op, bruto] = m;
  const alvo = valorTexto(op!, bruto!);
  const base: Filter = (r) => OPERADORES[op!]!(r[col!], alvo);
  // NOT de comparação com NULL continua falso no SQL (exceto IS)
  return negado ? (r) => (op === "is" ? !base(r) : !nulo(r[col!]) && !base(r)) : base;
}

function applyFilters(rows: Row[], filters: Filter[]) {
  return rows.filter((r) => filters.every((f) => f(r)));
}

function ordenar(rows: Row[], ordens: Ordem[]): Row[] {
  if (ordens.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const o of ordens) {
      const va = a[o.coluna];
      const vb = b[o.coluna];
      if (nulo(va) && nulo(vb)) continue;
      if (nulo(va)) return o.nullsFirst ? -1 : 1;
      if (nulo(vb)) return o.nullsFirst ? 1 : -1;
      const c = comparar(va, vb);
      if (c !== 0) return o.asc ? c : -c;
    }
    return 0;
  });
}

function ehResultado(v: unknown): v is Resultado {
  return typeof v === "object" && v !== null && "data" in v && "error" in v;
}

const ERRO_CARDINALIDADE = (n: number): ErroMock => ({
  code: "PGRST116",
  message: `JSON object requested, multiple (or no) rows returned (${n})`,
});

function makeBuilder(
  table: string,
  fixtures: TableFixtures,
  opcoes: OpcoesSupabaseMock,
  chamadas: ChamadaSupabase[],
) {
  const estrito = !!opcoes.gravar;
  const filters: Filter[] = [];
  const ordens: Ordem[] = [];
  const chamada: ChamadaSupabase = { tabela: table, operacao: "select", filtros: [] };
  let registrada = false;
  let limit: number | undefined;
  let faixa: [number, number] | undefined;
  let devolverLinhas = false;
  // { count: "exact" } no select/delete: o resultado traz `count`; com
  // { head: true } o select devolve só a contagem (data null), como o supabase-js
  let contar = false;
  let soCabeca = false;
  let erroDeMontagem: ErroMock | null = null;
  let sinal: AbortSignal | undefined;
  // projeção simples pedida no select: [chave no resultado, coluna]; null =
  // devolve a linha inteira ("*", relação embutida, count ou sem select)
  let projecao: Array<[string, string]> | null = null;
  // relações embutidas no select ("rel(...)", "rel!inner(...)", "apelido:rel!fk(...)"):
  // nome -> é !inner (relação com apelido + filtro "rel.col" falha alto). Filtro "rel.col" só tira a linha-mãe com
  // !inner; sem ele o PostgREST filtra só o embutido e a linha-mãe fica.
  const embutidas = new Map<string, boolean>();
  const filtrosDeRelacao = new Set<string>();
  // predicados por relação, aplicados também aos itens do embutido devolvido
  const predicadosDaRelacao = new Map<string, Filter[]>();
  // relações embutidas com apelido: o mock não renomeia a chave devolvida
  const apelidadas = new Set<string>();

  const registrar = () => {
    if (!registrada) {
      chamadas.push(chamada);
      registrada = true;
    }
  };
  const esquema = opcoes.colunas?.[table];
  const conferirColuna = (col: string) => {
    if (col.includes("->")) {
      // só um nível com chave identificador; o resto falha alto (não vira no-op)
      if (!/^[A-Za-z_][A-Za-z0-9_]*->>?[A-Za-z_][A-Za-z0-9_]*$/.test(col)) {
        erroDeMontagem ??= {
          code: "MOCK",
          message: `caminho JSON não suportado pelo mock: ${col}`,
        };
        return;
      }
      col = col.split("->")[0]!;
    } else if (col.includes(".")) {
      // "rel.col": a relação precisa estar embutida no select (conferido na
      // execução); a coluna é conferida contra o esquema da tabela embutida,
      // quando declarado
      const [rel, c] = [col.slice(0, col.indexOf(".")), col.slice(col.indexOf(".") + 1)];
      // relação aninhada ("rel.sub.col") não é resolvida: falha alto
      if (c.includes(".")) {
        erroDeMontagem ??= { code: "MOCK", message: `relação aninhada não suportada: ${col}` };
        return;
      }
      filtrosDeRelacao.add(rel);
      const daRel = opcoes.colunas?.[rel];
      if (daRel && !daRel.includes(c) && !erroDeMontagem) {
        erroDeMontagem = { code: "42703", message: `column ${rel}.${c} does not exist` };
      }
      return;
    }
    if (esquema && col && !esquema.includes(col) && !erroDeMontagem) {
      erroDeMontagem = { code: "42703", message: `column ${table}.${col} does not exist` };
    }
  };
  const filtro = (metodo: string, col: string, val: unknown, f?: Filter) => {
    chamada.filtros.push([metodo, col, copia(val)]);
    conferirColuna(col);
    if (f && !col.includes("->") && col.includes(".")) {
      const rel = col.slice(0, col.indexOf("."));
      if (!predicadosDaRelacao.has(rel)) {
        predicadosDaRelacao.set(rel, []);
        // um filtro por relação: com !inner, UM MESMO item tem de casar todos os
        // filtros dela (como a subconsulta do PostgREST); sem !inner a linha fica
        filters.push((r) => {
          const v = r[rel];
          if (v === undefined)
            throw new Error(`mock: a linha não traz a relação embutida "${rel}"`);
          if (!embutidas.get(rel)) return true;
          const preds = predicadosDaRelacao.get(rel)!;
          const casa = (item: unknown) => preds.every((g) => g({ [rel]: item }));
          return Array.isArray(v) ? v.some(casa) : !nulo(v) && casa(v);
        });
      }
      predicadosDaRelacao.get(rel)!.push(f);
    } else if (f) filters.push(f);
  };
  const filtroTexto = (metodo: string, col: string, val: unknown, montar: () => Filter) => {
    // or/not não resolvem "rel.col" nem "col->chave": falha alto (nunca no-op),
    // com ou sem o modo estrito
    const citadas = metodo === "or" ? String(val) : col;
    const relOuJson =
      citadas.includes("->") ||
      (metodo === "not" && col.includes(".")) ||
      /(?:^|[,(])\s*[A-Za-z_][A-Za-z0-9_]*\.(?!(?:not|and|or|eq|neq|gt|gte|lt|lte|in|is|like|ilike|cs|cd|ov|fts|plfts|phfts|wfts|match|imatch|sl|sr|nxl|nxr|adj)\.)[A-Za-z_][A-Za-z0-9_]*\./.test(
        citadas,
      );
    if (relOuJson) {
      chamada.filtros.push([metodo, col, copia(val)]);
      erroDeMontagem ??= {
        code: "MOCK",
        message: `${metodo} com coluna de relação ou JSON não suportado pelo mock: ${citadas}`,
      };
      return;
    }
    // colunas citadas no texto do filtro (or/not) também são conferidas
    const texto = metodo === "or" ? String(val) : "";
    for (const m of texto.matchAll(
      /(?:^|[,(])\s*([A-Za-z_][A-Za-z0-9_]*)\.(?:not\.)?(?:eq|neq|gt|gte|lt|lte|in|is)\./g,
    )) {
      conferirColuna(m[1]!);
    }
    try {
      filtro(metodo, col, val, montar());
    } catch (e) {
      filtro(metodo, col, val);
      // legado: ignora; estrito: a consulta falha (não esconde filtro não aplicado)
      if (estrito) erroDeMontagem = { code: "MOCK", message: (e as Error).message };
    }
  };
  const escrever = (op: Operacao, dados?: unknown, opts?: unknown) => {
    for (const linha of (Array.isArray(dados) ? dados : dados ? [dados] : []) as Row[]) {
      for (const col of Object.keys(linha)) conferirColuna(col);
    }
    chamada.operacao = op;
    chamada.dados = copia(dados);
    chamada.opcoes = copia(opts);
    if ((opts as { count?: string } | undefined)?.count) contar = true;
    return builder;
  };
  const novaLinha = (nova: Row) => ({
    ...(opcoes.gravar ? defaultsDoBanco(table) : {}),
    ...copia(opcoes.padroes?.[table] ?? {}),
    ...copia(nova),
  });

  const executar = (): Resultado => {
    registrar();
    if (erroDeMontagem) return { data: null, error: erroDeMontagem };
    for (const rel of filtrosDeRelacao) {
      if (apelidadas.has(rel)) {
        return {
          data: null,
          error: { code: "MOCK", message: `filtro em relação com apelido não suportado: ${rel}` },
        };
      }
      if (!embutidas.has(rel)) {
        return {
          data: null,
          error: {
            code: "PGRST108",
            message: `'${rel}' is not an embedded resource in this request`,
          },
        };
      }
    }
    // pedido abortado: como o supabase-js sem throwOnError, a falha do fetch
    // volta como erro (nada é lido nem gravado). Limitação: o sinal só é
    // conferido na execução (abortar durante o await não muda o resultado) e
    // o erro é um objeto simples, não um DOMException.
    if (sinal?.aborted) {
      return { data: null, error: { code: "", message: "AbortError: This operation was aborted" } };
    }
    const erro = opcoes.erros?.[`${table}.${chamada.operacao}`];
    if (erro) return { data: null, error: erro };
    if (opcoes.vazios?.includes(`${table}.${chamada.operacao}`)) return { data: null, error: null };
    if (estrito && !(table in fixtures)) {
      return {
        data: null,
        error: { code: "42P01", message: `relation "public.${table}" does not exist` },
      };
    }
    const linhas = (fixtures[table] ??= []);
    const op = chamada.operacao;
    if (op === "select" || !estrito) {
      let rows = ordenar(applyFilters(linhas, filters), ordens);
      // o embutido devolvido só traz o que casa com os filtros da relação
      if (predicadosDaRelacao.size > 0) {
        rows = rows.map((r) => {
          const nova = { ...r };
          for (const [rel, preds] of predicadosDaRelacao) {
            const casa = (item: unknown) => preds.every((f) => f({ [rel]: item }));
            const v = nova[rel];
            if (Array.isArray(v)) nova[rel] = v.filter(casa);
            else if (!nulo(v) && !casa(v)) nova[rel] = null;
          }
          return nova;
        });
      }
      // a contagem do PostgREST ignora range/limit (é o total que casa)
      const total = rows.length;
      if (faixa) rows = rows.slice(faixa[0], faixa[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      if (opcoes.tetoDeLinhas != null) rows = rows.slice(0, opcoes.tetoDeLinhas);
      // estrito: o resultado tem só as colunas pedidas, com o apelido como chave
      // (como o PostgREST); o legado devolve a linha inteira
      if (estrito && projecao) {
        const p = projecao;
        rows = rows.map((r) =>
          Object.fromEntries(p.map(([chave, col]) => [chave, r[col] ?? null])),
        );
      }
      return {
        data: soCabeca ? null : copia(rows),
        error: null,
        // legado: gravações caem aqui sem gravar nada; só o select conta
        ...(contar && op === "select" ? { count: total } : {}),
      };
    }
    let afetadas: Row[] = [];
    if (op === "insert" || op === "upsert") {
      const novas = (Array.isArray(chamada.dados) ? chamada.dados : [chamada.dados]) as Row[];
      // alvo do ON CONFLICT como CONJUNTO de colunas (a inferência do Postgres
      // ignora repetição e ordem): "a, a" é o mesmo que "a"
      const conflito =
        op === "upsert"
          ? [
              ...new Set(
                ((chamada.opcoes as { onConflict?: string } | undefined)?.onConflict ?? "id")
                  .split(",")
                  .map((c) => c.trim()),
              ),
            ]
          : null;
      // chaves únicas declaradas: uma (["a", "b"]) ou várias ([["a"], ["b", "c"]]);
      // chave vazia não é chave
      const declaradas = opcoes.unicas?.[table];
      const chavesUnicas: string[][] = (
        !declaradas || declaradas.length === 0
          ? []
          : Array.isArray(declaradas[0])
            ? (declaradas as string[][])
            : [declaradas as string[]]
      ).filter((k) => k.length > 0);
      // ON CONFLICT exige um índice único que corresponda exatamente às colunas:
      // a chave primária `id` ou uma chave declarada
      if (conflito && chavesUnicas.length > 0) {
        const mesmoConjunto = (a: string[], b: string[]) => {
          const sb = new Set(b);
          return a.length === sb.size && a.every((c) => sb.has(c));
        };
        if (
          !mesmoConjunto(conflito, ["id"]) &&
          !chavesUnicas.some((k) => mesmoConjunto(conflito, k))
        ) {
          return {
            data: null,
            error: {
              message:
                "there is no unique or exclusion constraint matching the ON CONFLICT specification",
              code: "42P10",
            },
          };
        }
      }
      // a linha a inserir já com os DEFAULTs (o banco confere conflitos nela)
      const materializadas = novas.map((n) => novaLinha(n));
      // coluna de conflito nula ou ausente nunca casa (no banco seria linha nova)
      const casa = (l: Row, n: Row) =>
        !!conflito && conflito.every((c) => !nulo(n[c]) && igual(l[c], n[c]));
      // ON CONFLICT DO NOTHING: conflito com a tabela OU com uma linha anterior
      // do mesmo lote é pulado em silêncio (fora do count)
      const ignorarDuplicadas =
        op === "upsert" &&
        !!(chamada.opcoes as { ignoreDuplicates?: boolean } | undefined)?.ignoreDuplicates;
      // ON CONFLICT DO UPDATE: duas linhas do lote com a mesma chave de conflito
      // (já com os DEFAULTs) — o Postgres recusa o comando inteiro
      if (
        op === "upsert" &&
        !ignorarDuplicadas &&
        materializadas.some((n, i) => materializadas.some((m, j) => j < i && casa(m, n)))
      ) {
        return {
          data: null,
          error: {
            message: "ON CONFLICT DO UPDATE command cannot affect row a second time",
            code: "21000",
          },
        };
      }
      // passos na ORDEM do lote (o Postgres confere os índices únicos a cada linha)
      type Passo = { existente: Row; nova: Row } | { inserir: Row };
      const passos: Passo[] = [];
      const inseridasNoLote: Row[] = [];
      materializadas.forEach((mat, i) => {
        const existente = linhas.find((l) => casa(l, mat));
        if (existente) {
          // DO UPDATE grava as colunas enviadas (sem DEFAULTs)
          if (!ignorarDuplicadas) passos.push({ existente, nova: novas[i]! });
        } else if (ignorarDuplicadas && inseridasNoLote.some((x) => casa(x, mat))) {
          return;
        } else {
          inseridasNoLote.push(mat);
          passos.push({ inserir: mat });
        }
      });
      // simulação numa CÓPIA, linha a linha: a linha que acabou de mudar não
      // pode repetir nenhuma chave única (as declaradas e a chave primária
      // `id`); colisão = 23505 e nada muda. NULL nunca repete (NULLS DISTINCT).
      if (chavesUnicas.length > 0) {
        const chaves = chavesUnicas.some((k) => k.length === 1 && k[0] === "id")
          ? chavesUnicas
          : [...chavesUnicas, ["id"]];
        const repete = (a: Row, b: Row) =>
          chaves.some((k) => k.every((c) => !nulo(a[c]) && igual(a[c], b[c])));
        const copiaDe = new Map<Row, Row>(linhas.map((l) => [l, { ...l }]));
        const simulado: Row[] = [...copiaDe.values()];
        for (const p of passos) {
          let mudou: Row;
          if ("inserir" in p) {
            mudou = { ...p.inserir };
            simulado.push(mudou);
          } else {
            mudou = copiaDe.get(p.existente)!;
            Object.assign(mudou, copia(p.nova));
          }
          if (simulado.some((outra) => outra !== mudou && repete(mudou, outra))) {
            return {
              data: null,
              error: { message: "duplicate key value violates unique constraint", code: "23505" },
            };
          }
        }
      }
      for (const p of passos) {
        if ("inserir" in p) {
          linhas.push(p.inserir);
          afetadas.push(p.inserir);
        } else {
          Object.assign(p.existente, copia(p.nova));
          afetadas.push(p.existente);
        }
      }
    } else if (op === "update") {
      afetadas = applyFilters(linhas, filters);
      for (const l of afetadas) Object.assign(l, copia(chamada.dados as Row));
    } else if (op === "delete") {
      afetadas = applyFilters(linhas, filters);
      fixtures[table] = linhas.filter((l) => !afetadas.includes(l));
    }
    const contagem = contar ? { count: afetadas.length } : {};
    if (!devolverLinhas) return { data: null, error: null, ...contagem };
    const p = projecao;
    const saida = p
      ? afetadas.map((r) => Object.fromEntries(p.map(([chave, col]) => [chave, r[col] ?? null])))
      : afetadas;
    return { data: copia(saida), error: null, ...contagem };
  };
  const executarUma = (exigeUma: boolean): Resultado => {
    const r = executar();
    if (r.error) return r;
    const lista = (r.data as Row[] | null) ?? [];
    if (estrito && (lista.length > 1 || (exigeUma && lista.length === 0))) {
      // sem .select() numa gravação não há linhas a conferir
      if (!(chamada.operacao !== "select" && !devolverLinhas)) {
        return { data: null, error: ERRO_CARDINALIDADE(lista.length) };
      }
    }
    return { data: lista[0] ?? null, error: null };
  };

  const builder: Record<string, unknown> = {
    select: (colunasPedidas?: string, opcoesSelect?: { count?: string; head?: boolean }) => {
      if (opcoesSelect?.count) contar = true;
      if (opcoesSelect?.head) soCabeca = true;
      if (chamada.operacao !== "select") devolverLinhas = true;
      // projeção: cada coluna simples (com ou sem alias "apelido:coluna") é
      // conferida contra o esquema declarado; "*", relações embutidas
      // ("x(...)", "x!fk(...)") e agregações ("count") não são conferidas
      // (no estrito o resultado é recortado a essas colunas; o cast "::tipo" é
      // aceito mas não converte o valor)
      const partes: Array<[string, string]> = [];
      let inteira = false;
      for (const parte of dividir(colunasPedidas ?? "*")) {
        // "apelido:coluna" (um só ":"); "coluna::tipo" é cast, não apelido
        const alias = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:(?!:)([\s\S]*)$/.exec(parte);
        const apelido = alias ? alias[1]! : null;
        const semAlias = alias ? alias[2]! : parte;
        const col = semAlias.split("::")[0]!.trim();
        if (col === "*" || col.includes("(") || col.includes("!") || col === "count") {
          const rel = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:!|\()/.exec(col);
          if (rel) {
            embutidas.set(rel[1]!, /!inner\b/.test(col));
            if (apelido) apelidadas.add(rel[1]!);
          }
          inteira = true;
          continue;
        }
        conferirColuna(col);
        partes.push([apelido ?? col, col]);
      }
      // gravação com .select(): as colunas pedidas também recortam o retorno
      projecao = inteira || partes.length === 0 ? null : partes;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filtro("eq", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.eq!(v, val)));
      return builder;
    },
    neq: (col: string, val: unknown) => {
      filtro("neq", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.neq!(v, val)));
      return builder;
    },
    is: (col: string, val: unknown) => {
      filtro("is", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.is!(v, val)));
      return builder;
    },
    gte: (col: string, val: unknown) => {
      filtro("gte", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.gte!(v, val)));
      return builder;
    },
    lte: (col: string, val: unknown) => {
      filtro("lte", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.lte!(v, val)));
      return builder;
    },
    gt: (col: string, val: unknown) => {
      filtro("gt", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.gt!(v, val)));
      return builder;
    },
    like: (col: string, val: unknown) => {
      filtro("like", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.like!(v, val)));
      return builder;
    },
    ilike: (col: string, val: unknown) => {
      filtro("ilike", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.ilike!(v, val)));
      return builder;
    },
    lt: (col: string, val: unknown) => {
      filtro("lt", col, val, (r) => casaColuna(r, col, (v) => OPERADORES.lt!(v, val)));
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filtro("in", col, vals, (r) => casaColuna(r, col, (v) => OPERADORES.in!(v, vals)));
      return builder;
    },
    not: (col: string, op: string, val: unknown) => {
      filtroTexto("not", col, [op, val], () => {
        const texto = op === "in" && Array.isArray(val) ? `(${val.join(",")})` : String(val);
        return condicaoTexto(`${col}.not.${op}.${texto}`);
      });
      return builder;
    },
    or: (expr: string) => {
      filtroTexto("or", "", expr, () => {
        const ramos = dividir(String(expr)).map(condicaoTexto);
        return (r) => ramos.some((f) => f(r));
      });
      return builder;
    },
    order: (col: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => {
      const asc = o?.ascending ?? true;
      // padrão do Postgres: NULL por último no ASC, primeiro no DESC
      ordens.push({ coluna: col, asc, nullsFirst: o?.nullsFirst ?? !asc });
      filtro("order", col, o ?? null);
      return builder;
    },
    range: (de: number, ate: number) => {
      faixa = [de, ate];
      filtro("range", "", [de, ate]);
      return builder;
    },
    update: (dados: unknown, opts?: unknown) => escrever("update", dados, opts),
    insert: (dados: unknown, opts?: unknown) => escrever("insert", dados, opts),
    upsert: (dados: unknown, opts?: unknown) => escrever("upsert", dados, opts),
    delete: (opts?: unknown) => escrever("delete", undefined, opts),
    abortSignal: (s: AbortSignal) => {
      sinal = s;
      filtro("abortSignal", "", null);
      return builder;
    },
    limit: (n: number) => {
      limit = n;
      filtro("limit", "", n);
      return builder;
    },
    maybeSingle: async () => executarUma(false),
    single: async () => executarUma(true),
    // thenable: permite `await builder` resolver como lista
    then: (onF: (v: Resultado) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => executar())
        .then(onF, onR),
  };
  return builder;
}

/**
 * DEFAULT de coluna que o banco aplica e que o código depende de ler de volta
 * (com `gravar`, antes de `padroes`). created_at da reserva de idempotência é a
 * "ficha" do dono (migração 20261124001650).
 */
const DEFAULTS_DO_BANCO: Record<string, Record<string, () => unknown>> = {
  idempotency_keys: { created_at: () => new Date().toISOString() },
  // id uuid DEFAULT gen_random_uuid()
  whatsapp_conversations: { id: () => randomUUID() },
  // id uuid DEFAULT gen_random_uuid(): a saída gravada antes do envio é
  // atualizada pelo id (sofia-entrada-sem-agendamento.server.ts)
  whatsapp_messages: { id: () => randomUUID() },
  // id uuid DEFAULT gen_random_uuid(): o aviso é marcado pelo id (aviso-pagamento-desfeito.server.ts)
  payment_provider_events: { id: () => randomUUID() },
};
function defaultsDoBanco(table: string): Row {
  const d = DEFAULTS_DO_BANCO[table];
  return d ? Object.fromEntries(Object.entries(d).map(([c, f]) => [c, f()])) : {};
}

/**
 * Funções SQL do Brizu que o mock reproduz sozinho (com `gravar` e sem handler
 * em `rpc`), com o MESMO efeito da migração: o relógio é o `Date.now()` do teste
 * (o `clock_timestamp()` do banco).
 */
const RPC_DO_BANCO: Record<string, (t: TableFixtures, a: Record<string, unknown>) => unknown> = {
  // supabase/migrations/20261124001650_brizu_idempotencia_reserva_relogio_do_banco.sql
  brizu_idempotencia_renovar: (t, a) => {
    const l = (t.idempotency_keys ?? []).find(
      (r) =>
        r.key === a._key &&
        !nulo(r.reserva_dono) &&
        r.reserva_dono === a._dono &&
        nulo(r.response_status),
    );
    if (!l) return null;
    l.created_at = new Date().toISOString();
    return l.created_at;
  },
  brizu_idempotencia_retomar: (t, a) => {
    const prazo = Number(a._prazo_segundos);
    const l = (t.idempotency_keys ?? []).find(
      (r) =>
        r.key === a._key &&
        nulo(r.response_status) &&
        !nulo(a._novo_dono) &&
        prazo > 0 &&
        Date.parse(String(r.created_at)) < Date.now() - prazo * 1000,
    );
    if (!l) return null;
    l.reserva_dono = a._novo_dono;
    l.created_at = new Date().toISOString();
    return l.created_at;
  },
};

export function makeSupabaseMock(fixtures: TableFixtures, opcoes: OpcoesSupabaseMock = {}) {
  const chamadas: ChamadaSupabase[] = [];
  const chamadasRpc: ChamadaRpc[] = [];
  return {
    from: (table: string) => makeBuilder(table, fixtures, opcoes, chamadas),
    // Como no supabase-js, o retorno aceita `.abortSignal(sinal)` encadeado: o
    // sinal é conferido quando o RPC executa (um microtask depois da chamada),
    // e sinal já abortado falha sem chegar ao handler.
    rpc: (
      nome: string,
      args?: unknown,
    ): Promise<Resultado> & {
      abortSignal: (s: AbortSignal) => Promise<Resultado>;
    } => {
      chamadasRpc.push({ nome, args: copia(args) });
      let sinal: AbortSignal | undefined;
      let iniciado = false;
      const executar = async (): Promise<Resultado> => {
        iniciado = true;
        if (sinal?.aborted) {
          return {
            data: null,
            error: { code: "", message: "AbortError: This operation was aborted" },
          };
        }
        const doBanco = opcoes.gravar ? RPC_DO_BANCO[nome] : undefined;
        const handler =
          opcoes.rpc?.[nome] ??
          (doBanco
            ? (a: unknown) => doBanco(fixtures, (a ?? {}) as Record<string, unknown>)
            : undefined);
        if (!handler) {
          return opcoes.gravar
            ? {
                data: null,
                error: { code: "PGRST202", message: `function public.${nome} not found` },
              }
            : { data: null, error: null };
        }
        const r = copia(await handler(copia(args)));
        // abortado durante a execução: o banco pode ter executado, mas quem
        // chamou recebe o erro do abort (como o fetch cortado em voo)
        if (sinal?.aborted) {
          return {
            data: null,
            error: { code: "", message: "AbortError: This operation was aborted" },
          };
        }
        return ehResultado(r) ? r : { data: r ?? null, error: null };
      };
      const promessa = Promise.resolve().then(executar);
      return Object.assign(promessa, {
        abortSignal: (s: AbortSignal) => {
          // encadeado depois de o RPC já ter executado o sinal seria ignorado
          // em silêncio (falso verde em teste de prazo): falha alto
          if (iniciado) throw new Error(`abortSignal tardio no rpc ${nome}`);
          sinal = s;
          return promessa;
        },
      });
    },
    /** Toda chamada a `from(...)` que foi executada (await/maybeSingle/single). */
    chamadas,
    /** Toda chamada a `rpc(...)`. */
    chamadasRpc,
    /** As fixtures vivas (alteradas pelas gravações quando `gravar: true`). */
    tabelas: fixtures,
  };
}

/* ------------------------------------------------------------------ */
/* RPCs de contato (3661): o ÚNICO lugar que conhece o formato REAL    */
/* das funções do banco, tipado por Database["public"]["Functions"].  */
/* Cada teste passa só os dados do seu caso.                          */
/* ------------------------------------------------------------------ */
type Fns = Database["public"]["Functions"];
/** Uma ficha de `brizu_meu_contato`: { id, name, phone, shop_id }. */
export type FichaDeContato = Fns["brizu_meu_contato"]["Returns"][number];
/** Uma ficha de `brizu_minhas_fichas`: { aberta, id, shop_id }. */
export type FichaMinha = Fns["brizu_minhas_fichas"]["Returns"][number];

/**
 * Monta os handlers `rpc` das funções de contato no formato REAL do banco. Cada
 * fonte é chamada a CADA `rpc`, então o teste pode devolver um valor fixo ou uma
 * sequência (quando a tela relê, como o perfil). Devolver `null` em
 * `meuContato`/`minhasFichas`, ou `undefined` em `listaDeClientes`, simula a
 * função falhando (data null + error). O retorno encaixa direto em
 * `makeSupabaseMock({...}, { rpc: rpcDeContato({...}) })` ou num handler próprio
 * do teste: `const m = rpcDeContato({...}); m[nome]?.(args)`.
 */
export function rpcDeContato(fontes: {
  meuContato?: () => Fns["brizu_meu_contato"]["Returns"] | null;
  minhasFichas?: () => Fns["brizu_minhas_fichas"]["Returns"] | null;
  listaDeClientes?: (
    args: Fns["brizu_lista_de_clientes"]["Args"],
  ) => Fns["brizu_lista_de_clientes"]["Returns"] | undefined;
}): Record<string, (args: unknown) => { data: unknown; error: ErroMock | null }> {
  const envelope = (v: unknown) =>
    v === null || v === undefined
      ? { data: null, error: { message: "função de contato falhou" } }
      : { data: v, error: null };
  const map: Record<string, (args: unknown) => { data: unknown; error: ErroMock | null }> = {};
  if (fontes.meuContato) map.brizu_meu_contato = () => envelope(fontes.meuContato!());
  if (fontes.minhasFichas) map.brizu_minhas_fichas = () => envelope(fontes.minhasFichas!());
  if (fontes.listaDeClientes)
    map.brizu_lista_de_clientes = (a) =>
      envelope(fontes.listaDeClientes!(a as Fns["brizu_lista_de_clientes"]["Args"]));
  return map;
}
