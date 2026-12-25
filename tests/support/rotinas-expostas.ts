/**
 * Inventário das rotinas de `public` que o navegador (anon, authenticated) ou qualquer
 * um (PUBLIC) pode executar, cruzado com o chamador de cada uma.
 *
 * A fonte do que está exposto é o roteiro do corte (scripts/cutover/reconciliar-acl-funcoes.sql),
 * gerado do banco com todas as migrações e provado igual a elas por
 * tests/sql/acl-corte-espelha-migracoes.sh. O registro fechado é tests/unit/rotinas-expostas.json:
 * cada rotina exposta tem de ter um chamador, do tipo
 *   - "app": um arquivo de src, server, services, scripts ou tools que cita o nome entre aspas
 *     (a chamada `.rpc("nome"`, ou um mapa de nomes);
 *   - "sql": uma migração em que outra função, política ou gatilho chama a rotina (precisa de
 *     EXECUTE porque roda como quem chama);
 *   - "teste-de-paridade": um teste de banco que a exerce de propósito (uma rotina antiga que ainda
 *     precisa ser comparada com a nova);
 *   - "pendente": a remoção já está a caminho; só vale com motivo e há um teto (TETO_DE_PENDENTES).
 * Rotina exposta sem registro reprova; registro de rotina que não está mais exposta, ou sem o
 * chamador, também.
 */

export type Papel = "anon" | "authenticated" | "PUBLIC";

/** Objeto de banco que chama a rotina: o chamador "sql" tem de ser um deles, não só o nome solto no texto. */
export type ObjetoDoBanco = "FUNCTION" | "POLICY" | "TRIGGER" | "VIEW";

export type Chamador =
  | { tipo: "app"; arquivo: string }
  | { tipo: "sql"; arquivo: string; objeto: ObjetoDoBanco; nome: string }
  | { tipo: "config-do-papel"; arquivo: string }
  | { tipo: "teste-de-paridade"; arquivo: string }
  | { tipo: "pendente"; motivo: string };

export type Registro = Record<string, { papeis: Papel[]; chamador: Chamador }>;

/** Quantas rotinas expostas podem ficar "pendente" ao mesmo tempo. */
export const TETO_DE_PENDENTES = 1;

const PAPEIS: readonly string[] = ["anon", "authenticated", "PUBLIC"];

/** nome -> papéis (dos três acima) com EXECUTE no roteiro do corte. */
export function lerExpostas(roteiro: string): Map<string, Papel[]> {
  const out = new Map<string, Set<Papel>>();
  const re = /^GRANT EXECUTE ON ROUTINE public\.([a-z0-9_]+)\((?:.*?)\) TO (.*);$/gm;
  for (const m of roteiro.matchAll(re)) {
    const papeis = m[2]!
      .split(",")
      .map((p) => p.trim())
      .filter((p): p is Papel => PAPEIS.includes(p));
    if (papeis.length === 0) continue;
    const nome = m[1]!;
    const atual = out.get(nome) ?? new Set<Papel>();
    for (const p of papeis) atual.add(p);
    out.set(nome, atual);
  }
  return new Map([...out].map(([n, s]) => [n, [...s].sort()]));
}

/** Nomes expostos com mais de uma assinatura (sobrecarga): o registro é por nome e não as distingue. */
export function sobrecargasExpostas(roteiro: string): string[] {
  const assinaturas = new Map<string, Set<string>>();
  const re = /^GRANT EXECUTE ON ROUTINE public\.([a-z0-9_]+)\((.*?)\) TO (.*);$/gm;
  for (const m of roteiro.matchAll(re)) {
    const papeis = m[3]!.split(",").map((p) => p.trim());
    if (!papeis.some((p) => PAPEIS.includes(p))) continue;
    const s = assinaturas.get(m[1]!) ?? new Set<string>();
    s.add(m[2]!);
    assinaturas.set(m[1]!, s);
  }
  return [...assinaturas].filter(([, s]) => s.size > 1).map(([n]) => n);
}

const semComentarioSql = (s: string) => s.replace(/--.*$/gm, (c) => " ".repeat(c.length));

const CRIA =
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?(FUNCTION|POLICY|TRIGGER|MATERIALIZED\s+VIEW|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|[\w.]+)/gim;
const TAG = /\$[A-Za-z_0-9]*\$/g;

type Objeto = { objeto: ObjetoDoBanco; nome: string; inicio: number; texto: string };

/** Os CREATE de função, política, gatilho e view de um arquivo de migração, com o corpo de cada um. */
const memoObjetos = new Map<string, Objeto[]>();

export function objetosDoSql(bruto: string): Objeto[] {
  // sem comentários desde o começo (os índices ficam iguais: viram espaços): um `-- CREATE POLICY ...` ou um
  // `);  -- ok` não cria objeto nem muda onde a instrução termina
  // o mesmo arquivo é lido por várias entradas do registro: o parse de cada migração (milhares de linhas)
  // é feito uma vez só
  const guardado = memoObjetos.get(bruto);
  if (guardado) return guardado;
  const sql = semComentarioSql(bruto);
  const out: Objeto[] = [];
  for (const m of sql.matchAll(CRIA)) {
    const tipo = m[1]!.toUpperCase();
    const objeto = (tipo.includes("VIEW") ? "VIEW" : tipo) as ObjetoDoBanco;
    const nome = m[2]!.replace(/"/g, "").split(".").pop()!;
    const ini = m.index!;
    const depois = ini + m[0].length;
    let fim = sql.length;
    if (objeto === "FUNCTION") {
      TAG.lastIndex = depois;
      const a = TAG.exec(sql);
      if (!a) continue;
      const b = sql.indexOf(a[0], a.index + a[0].length);
      fim = b >= 0 ? b + a[0].length : sql.length;
    } else {
      const resto = sql.slice(depois);
      const f = /;[ \t]*$/m.exec(resto);
      fim = f ? depois + f.index + f[0].length : sql.length;
    }
    out.push({ objeto, nome, inicio: ini, texto: sql.slice(ini, fim) });
  }
  memoObjetos.set(bruto, out);
  return out;
}

/** O objeto (kind+nome) chama a rotina? Devolve a linha (1 = primeira do arquivo) ou null. */
function linhaDaChamadaNoObjeto(sql: string, nome: string, o: Objeto): number | null {
  const corpo = semComentarioSql(o.texto);
  const re = new RegExp(`(?<![A-Za-z0-9_])(?:public\\.)?${nome}\\s*\\(`);
  const m = re.exec(corpo);
  if (!m) return null;
  return sql.slice(0, o.inicio + m.index).split("\n").length;
}

/** Última palavra sobre o objeto nas migrações, em ordem: criado (vivo) ou apagado (morto). */
export function objetoVive(
  objeto: ObjetoDoBanco,
  nome: string,
  migracoes: string[],
  ler: (arquivo: string) => string | null,
): boolean {
  let vivo = false;
  const kind = objeto === "VIEW" ? "(?:MATERIALIZED\\s+)?VIEW" : objeto;
  const drop = new RegExp(
    `^DROP\\s+${kind}\\s+(?:IF\\s+EXISTS\\s+)?(?:[\\w."]+\\.)?"?${nome}"?(?![\\w])`,
    "im",
  );
  for (const arq of [...migracoes].sort()) {
    const sql = ler(arq);
    if (sql === null) continue;
    const eventos: Array<[number, boolean]> = [];
    for (const o of objetosDoSql(sql))
      if (o.objeto === objeto && o.nome === nome) eventos.push([o.inicio, true]);
    const d = drop.exec(sql);
    if (d) eventos.push([d.index, false]);
    eventos.sort((a, b) => a[0] - b[0]);
    for (const [, v] of eventos) vivo = v;
  }
  return vivo;
}

const ASPAS = (nome: string) => new RegExp(`["'\`]${nome}["'\`]`);
const PALAVRA = (nome: string) => new RegExp(`(?<![A-Za-z0-9_])${nome}(?![A-Za-z0-9_])`);
// linha que só declara, concede, comenta ou apaga a rotina (não é um uso)
const DECLARACAO =
  /\b(create|drop|alter|grant|revoke|comment)\b.*\b(function|routine)\b|\bon\s+function\b|\bfunction\s+public\./i;

/** Primeira linha (1 = primeira) do arquivo em que o chamador do tipo dado aparece, ou null. */
export function linhaDoChamador(
  nome: string,
  chamador: Exclude<Chamador, { tipo: "pendente" }>,
  ler: (arquivo: string) => string | null,
): number | null {
  const texto = ler(chamador.arquivo);
  if (texto === null) return null;
  if (chamador.tipo === "sql") {
    for (const o of objetosDoSql(texto)) {
      if (o.objeto !== chamador.objeto || o.nome !== chamador.nome || o.nome === nome) continue;
      const l = linhaDaChamadaNoObjeto(texto, nome, o);
      if (l !== null) return l;
    }
    return null;
  }
  const linhas = texto.split("\n");
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]!;
    if (chamador.tipo === "app") {
      const corte = l.trimStart();
      // comentário não é chamada
      if (corte.startsWith("//") || corte.startsWith("*") || corte.startsWith("/*")) continue;
      if (ASPAS(nome).test(l)) return i + 1;
    } else if (chamador.tipo === "config-do-papel") {
      if (l.trimStart().startsWith("--")) continue;
      if (/db_pre_request/i.test(l) && PALAVRA(nome).test(l)) return i + 1;
    } else {
      if (l.trimStart().startsWith("--")) continue;
      if (!PALAVRA(nome).test(l)) continue;
      if (DECLARACAO.test(l) && !/execute\s+function/i.test(l)) continue;
      return i + 1;
    }
  }
  return null;
}

/** Tudo o que está errado entre o que está exposto e o registro (vazio = tudo certo). */
export function conferir(
  expostas: Map<string, Papel[]>,
  registro: Registro,
  lerSemCache: (arquivo: string) => string | null,
  migracoes: string[] = [],
): string[] {
  // cada arquivo é lido do disco uma vez só (o registro tem dezenas de entradas que olham as mesmas migrações)
  const cache = new Map<string, string | null>();
  const ler = (arquivo: string): string | null => {
    if (!cache.has(arquivo)) cache.set(arquivo, lerSemCache(arquivo));
    return cache.get(arquivo) ?? null;
  };
  const erros: string[] = [];
  for (const [nome, papeis] of expostas) {
    const r = registro[nome];
    if (!r) {
      erros.push(
        `${nome}: exposta a ${papeis.join("/")} e sem registro. Dê a ela um chamador em tests/unit/rotinas-expostas.json ou tire o EXECUTE (REVOKE) numa migração.`,
      );
      continue;
    }
    if (JSON.stringify([...r.papeis].sort()) !== JSON.stringify(papeis)) {
      erros.push(`${nome}: papéis expostos ${papeis.join("/")}, registrados ${r.papeis.join("/")}`);
    }
  }
  for (const [nome, r] of Object.entries(registro)) {
    if (!expostas.has(nome)) {
      erros.push(`${nome}: registrada, mas já não está exposta; tire a entrada do registro`);
      continue;
    }
    const c = r.chamador;
    if (c.tipo === "pendente") {
      if (!c.motivo || c.motivo.trim().length < 20) {
        erros.push(`${nome}: pendente sem motivo`);
      }
      continue;
    }
    if (c.tipo === "app" && !/^(src|server|services|scripts|tools)\//.test(c.arquivo)) {
      erros.push(
        `${nome}: chamador "app" tem de ser de src, server, services, scripts ou tools (${c.arquivo})`,
      );
      continue;
    }
    if (
      c.tipo === "app" &&
      /\.(test|spec)\.|^src\/integrations\/supabase\/types\.ts$/.test(c.arquivo)
    ) {
      erros.push(`${nome}: teste ou tipo gerado não conta como chamador (${c.arquivo})`);
      continue;
    }
    if (
      (c.tipo === "sql" || c.tipo === "config-do-papel") &&
      !c.arquivo.startsWith("supabase/migrations/")
    ) {
      erros.push(`${nome}: chamador "${c.tipo}" tem de ser uma migração (${c.arquivo})`);
      continue;
    }
    if (c.tipo === "sql" && migracoes.length > 0 && !objetoVive(c.objeto, c.nome, migracoes, ler)) {
      erros.push(
        `${nome}: o ${c.objeto} ${c.nome} que a chamaria foi apagado numa migração posterior; sem chamador vivo, tire o EXECUTE`,
      );
      continue;
    }
    if (c.tipo === "teste-de-paridade" && !/^(tests|supabase\/verificacoes)\//.test(c.arquivo)) {
      erros.push(
        `${nome}: chamador "teste-de-paridade" tem de ser um teste de banco (${c.arquivo})`,
      );
      continue;
    }
    if (linhaDoChamador(nome, c, ler) === null) {
      erros.push(
        `${nome}: o chamador registrado (${c.arquivo}) não usa a rotina; atualize o registro`,
      );
    }
  }
  const pendentes = Object.entries(registro).filter(([, r]) => r.chamador.tipo === "pendente");
  if (pendentes.length > TETO_DE_PENDENTES) {
    erros.push(
      `${pendentes.length} rotinas pendentes (teto ${TETO_DE_PENDENTES}): ${pendentes.map(([n]) => n).join(", ")}`,
    );
  }
  return erros;
}
