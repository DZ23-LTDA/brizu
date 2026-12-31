/**
 * Vigia das rotinas (20261124003454): toda rotina que as migrações agendam precisa ter linha em
 * private.brizu_rotinas, com prazo e o que se perde quando ela para. Rotina nova sem linha reprova aqui.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const pasta = join(__dirname, "..", "..", "supabase", "migrations");
const migracoes = readdirSync(pasta)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(pasta, f), "utf8"));

/**
 * Nome da rotina agendada → a rota do app é chamada (true) ou é só SQL (false). Na ordem das migrações: a que uma
 * migração posterior desagenda de vez sai (e não pode ter linha na vigia, senão acusaria atraso para sempre).
 */
function agendadas(): Map<string, boolean> {
  const rotinas = new Map<string, boolean>();
  for (const sql of migracoes) {
    const passos: [number, string, boolean][] = [];
    for (const m of sql.matchAll(/cron\.schedule\(\s*'([a-z0-9-]+)'([\s\S]{0,1200}?)\);/g)) {
      passos.push([m.index, m[1]!, m[2]!.includes("/api/")]);
    }
    for (const m of sql.matchAll(/brizu_agendar_rotina_do_app\(\s*'(brizu-[a-z0-9-]+)'/g)) {
      passos.push([m.index, m[1]!, true]);
    }
    for (const [, nome, pelaRota] of passos.sort((a, b) => a[0] - b[0]))
      rotinas.set(nome, pelaRota);
    // desagendada de vez: a migração tira e não volta a agendar (quem reagenda também desagenda antes)
    for (const m of sql.matchAll(
      /cron\.unschedule\((?:\s*'|jobname\) FROM cron\.job\s+WHERE jobname = ')([a-z0-9-]+)'/g,
    )) {
      if (!passos.some(([, nome]) => nome === m[1])) rotinas.delete(m[1]!);
    }
  }
  return rotinas;
}

/** Rotina chamada pelo app → arquivo da rota dela. */
function rotas(): Map<string, string> {
  const achadas = new Map<string, string>();
  for (const sql of migracoes) {
    for (const m of sql.matchAll(/cron\.schedule\(\s*'([a-z0-9-]+)'([\s\S]{0,1200}?)\);/g)) {
      const caminho = /\/api\/(public\/hooks|cron)\/([a-z0-9-]+)/.exec(m[2]!);
      if (caminho) achadas.set(m[1]!, `${caminho[1]}/${caminho[2]}`);
    }
    for (const m of sql.matchAll(
      /brizu_agendar_rotina_do_app\(\s*'(brizu-[a-z0-9-]+)',\s*'[^']+',\s*'([a-z0-9-]+)'/g,
    )) {
      achadas.set(m[1]!, `public/hooks/${m[2]}`);
    }
  }
  return achadas;
}

/** Linhas inseridas na lista do vigia: nome → pela rota. */
function vigiadas(): Map<string, boolean> {
  const linhas = new Map<string, boolean>();
  for (const sql of migracoes) {
    for (const bloco of sql.matchAll(/INSERT INTO private\.brizu_rotinas\b([\s\S]*?);\n/g)) {
      for (const m of bloco[1]!.matchAll(
        /\(\s*'([a-z0-9-]+)',\s*interval '[^']+',\s*(true|false),/g,
      )) {
        linhas.set(m[1]!, m[2] === "true");
      }
    }
  }
  return linhas;
}

describe("vigia das rotinas", () => {
  const ordenar = (m: Map<string, boolean>) => [...m].sort(([a], [b]) => a.localeCompare(b));

  it("enxerga as rotinas das migrações, com e sem rota", () => {
    const rotinas = agendadas();
    expect(rotinas.get("barber-outbox-process")).toBe(true);
    expect(rotinas.get("brizu-lembretes")).toBe(true);
    expect(rotinas.get("brizu-retencao-teste-gratis")).toBe(false);
  });

  it("toda rotina agendada tem linha, com o mesmo tipo, e não sobra linha", () => {
    expect(ordenar(vigiadas())).toEqual(ordenar(agendadas()));
  });

  it("toda rota de rotina registra o próprio fim, com o nome da rotina", () => {
    const vigiaveis = [...agendadas()].filter(([, pelaRota]) => pelaRota);
    const mudas = vigiaveis.filter(([nome]) => {
      const rota = rotas().get(nome);
      if (!rota) return true;
      const codigo = readFileSync(
        join(pasta, "..", "..", "src", "routes", "api", `${rota}.ts`),
        "utf8",
      );
      return !new RegExp(`(vigiada\\(\\s*|nome:\\s*)"${nome}"`).test(codigo);
    });
    expect(mudas.map(([nome]) => nome)).toEqual([]);
  });
});
