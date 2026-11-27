/**
 * Mock chainable estilo PostgREST/supabase-js para testes — o mock ÚNICO do
 * Supabase nos testes (correção 11 do BRIZU-DESEMBARACO.md).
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
 * Aplicados como no PostgREST: eq, neq, gt, gte, lt, lte, in, is, not(col, op,
 * valor), or("a.eq.1,b.is.null,c.in.(x,y)"), order (várias colunas,
 * ascending/nullsFirst), range e limit. Como no SQL, NULL nunca satisfaz
 * eq/neq/gt/gte/lt/lte/in (só `is`). Datas ISO são comparadas pelo instante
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
 *   - `unicas` — `{ tabela: ["col1", "col2"] }`: com `gravar`, insert (ou a
 *     parte nova de um upsert) que repete a chave — contra a tabela ou dentro
 *     do próprio lote — falha com `{ code: "23505" }`.
 *   - `padroes` — `{ tabela: { coluna: valor } }`: com `gravar`, linha nova
 *     (insert ou upsert) recebe as colunas omitidas, como o DEFAULT do banco.
 *   - `rpc` — `{ nome: (args) => resultado }`; o resultado pode ser
 *     `{ data, error }` ou só o valor de `data`.
 *
 * Toda chamada fica em `sb.chamadas` (tabela, operação, dados, filtros — inclusive
 * or/not/order/range/limit), para o teste conferir O QUE foi gravado e com
 * quais filtros, em vez de ler o código-fonte. Leituras e gravações trabalham
 * com cópias profundas: alterar um resultado não altera a tabela.
 */
export type TableFixtures = Record<string, Array<Record<string, unknown>>>;

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Operacao = "select" | "insert" | "update" | "upsert" | "delete";
type ErroMock = { message: string; code?: string };
type Resultado = { data: unknown; error: ErroMock | null };
type Ordem = { coluna: string; asc: boolean; nullsFirst: boolean };

export type ChamadaSupabase = {
  tabela: string;
  operacao: Operacao;
  dados?: unknown;
  opcoes?: unknown;
  filtros: Array<[string, string, unknown]>;
};

export type ChamadaRpc = { nome: string; args: unknown };

export type OpcoesSupabaseMock = {
  gravar?: boolean;
  erros?: Record<string, ErroMock>;
  rpc?: Record<string, (args: unknown) => unknown>;
  /** Chaves únicas por tabela (com `gravar`): chave repetida falha com 23505. */
  unicas?: Record<string, string[]>;
  /** Valores padrão das colunas por tabela (com `gravar`), como o DEFAULT do banco. */
  padroes?: Record<string, Row>;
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
};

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
  const m = /^([^.]+)\.(not\.)?(eq|neq|gt|gte|lt|lte|in|is)\.([\s\S]*)$/.exec(expr.trim());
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
  let erroDeMontagem: ErroMock | null = null;

  const registrar = () => {
    if (!registrada) {
      chamadas.push(chamada);
      registrada = true;
    }
  };
  const filtro = (metodo: string, col: string, val: unknown, f?: Filter) => {
    chamada.filtros.push([metodo, col, copia(val)]);
    if (f) filters.push(f);
  };
  const filtroTexto = (metodo: string, col: string, val: unknown, montar: () => Filter) => {
    try {
      filtro(metodo, col, val, montar());
    } catch (e) {
      filtro(metodo, col, val);
      // legado: ignora; estrito: a consulta falha (não esconde filtro não aplicado)
      if (estrito) erroDeMontagem = { code: "MOCK", message: (e as Error).message };
    }
  };
  const escrever = (op: Operacao, dados?: unknown, opts?: unknown) => {
    chamada.operacao = op;
    chamada.dados = copia(dados);
    chamada.opcoes = copia(opts);
    return builder;
  };
  const novaLinha = (nova: Row) => ({ ...copia(opcoes.padroes?.[table] ?? {}), ...copia(nova) });

  const executar = (): Resultado => {
    registrar();
    if (erroDeMontagem) return { data: null, error: erroDeMontagem };
    const erro = opcoes.erros?.[`${table}.${chamada.operacao}`];
    if (erro) return { data: null, error: erro };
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
      if (faixa) rows = rows.slice(faixa[0], faixa[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      return { data: copia(rows), error: null };
    }
    let afetadas: Row[] = [];
    if (op === "insert" || op === "upsert") {
      const novas = (Array.isArray(chamada.dados) ? chamada.dados : [chamada.dados]) as Row[];
      const conflito =
        op === "upsert"
          ? ((chamada.opcoes as { onConflict?: string } | undefined)?.onConflict ?? "id")
              .split(",")
              .map((c) => c.trim())
          : null;
      // coluna de conflito ausente nunca casa (no banco seria uma linha nova)
      const casa = (l: Row, n: Row) =>
        !!conflito && conflito.every((c) => !nulo(n[c]) && igual(l[c], n[c]));
      const inserir: Row[] = [];
      const atualizar: Array<[Row, Row]> = [];
      for (const nova of novas) {
        const existente = linhas.find((l) => casa(l, nova));
        if (existente) atualizar.push([existente, nova]);
        else inserir.push(novaLinha(nova));
      }
      const unica = opcoes.unicas?.[table];
      if (unica) {
        const repete = (a: Row, b: Row) => unica.every((c) => igual(a[c], b[c]));
        const conflitoUnico = inserir.some(
          (n, i) =>
            linhas.some((l) => repete(l, n)) || inserir.some((m, j) => j < i && repete(m, n)),
        );
        if (conflitoUnico) {
          return {
            data: null,
            error: { message: "duplicate key value violates unique constraint", code: "23505" },
          };
        }
      }
      for (const [existente, nova] of atualizar) {
        Object.assign(existente, copia(nova));
        afetadas.push(existente);
      }
      for (const linha of inserir) {
        linhas.push(linha);
        afetadas.push(linha);
      }
    } else if (op === "update") {
      afetadas = applyFilters(linhas, filters);
      for (const l of afetadas) Object.assign(l, copia(chamada.dados as Row));
    } else if (op === "delete") {
      afetadas = applyFilters(linhas, filters);
      fixtures[table] = linhas.filter((l) => !afetadas.includes(l));
    }
    return { data: devolverLinhas ? copia(afetadas) : null, error: null };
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
    select: () => {
      if (chamada.operacao !== "select") devolverLinhas = true;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filtro("eq", col, val, (r) => OPERADORES.eq!(r[col], val));
      return builder;
    },
    neq: (col: string, val: unknown) => {
      filtro("neq", col, val, (r) => OPERADORES.neq!(r[col], val));
      return builder;
    },
    is: (col: string, val: unknown) => {
      filtro("is", col, val, (r) => OPERADORES.is!(r[col], val));
      return builder;
    },
    gte: (col: string, val: unknown) => {
      filtro("gte", col, val, (r) => OPERADORES.gte!(r[col], val));
      return builder;
    },
    lte: (col: string, val: unknown) => {
      filtro("lte", col, val, (r) => OPERADORES.lte!(r[col], val));
      return builder;
    },
    gt: (col: string, val: unknown) => {
      filtro("gt", col, val, (r) => OPERADORES.gt!(r[col], val));
      return builder;
    },
    lt: (col: string, val: unknown) => {
      filtro("lt", col, val, (r) => OPERADORES.lt!(r[col], val));
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filtro("in", col, vals, (r) => OPERADORES.in!(r[col], vals));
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

export function makeSupabaseMock(fixtures: TableFixtures, opcoes: OpcoesSupabaseMock = {}) {
  const chamadas: ChamadaSupabase[] = [];
  const chamadasRpc: ChamadaRpc[] = [];
  return {
    from: (table: string) => makeBuilder(table, fixtures, opcoes, chamadas),
    rpc: async (nome: string, args?: unknown): Promise<Resultado> => {
      chamadasRpc.push({ nome, args: copia(args) });
      const handler = opcoes.rpc?.[nome];
      if (!handler) {
        return opcoes.gravar
          ? {
              data: null,
              error: { code: "PGRST202", message: `function public.${nome} not found` },
            }
          : { data: null, error: null };
      }
      const r = copia(await handler(copia(args)));
      return ehResultado(r) ? r : { data: r ?? null, error: null };
    },
    /** Toda chamada a `from(...)` que foi executada (await/maybeSingle/single). */
    chamadas,
    /** Toda chamada a `rpc(...)`. */
    chamadasRpc,
    /** As fixtures vivas (alteradas pelas gravações quando `gravar: true`). */
    tabelas: fixtures,
  };
}
