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

export type Chamador =
  | { tipo: "app"; arquivo: string }
  | { tipo: "sql"; arquivo: string }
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
  const linhas = texto.split("\n");
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]!;
    if (chamador.tipo === "app") {
      const corte = l.trimStart();
      // comentário não é chamada
      if (corte.startsWith("//") || corte.startsWith("*") || corte.startsWith("/*")) continue;
      if (ASPAS(nome).test(l)) return i + 1;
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
  ler: (arquivo: string) => string | null,
): string[] {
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
    if (c.tipo === "sql" && !c.arquivo.startsWith("supabase/migrations/")) {
      erros.push(`${nome}: chamador "sql" tem de ser uma migração (${c.arquivo})`);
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
