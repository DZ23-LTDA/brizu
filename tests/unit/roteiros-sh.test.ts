/**
 * A lista fechada de roteiros .sh do test-db-local (scripts/db/roteiros-sh.mjs)
 * e a exigência da linha final de sucesso: saída 0 sozinha não prova que o
 * roteiro terminou (no Git Bash, um sh morto por falha fatal do cygwin pode
 * sair 0 no meio da prova).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SH_PERMITIDOS, temLinhaFinal } from "../../scripts/db/roteiros-sh.mjs";

const raiz = join(__dirname, "..", "..");

describe("roteiros .sh do test-db-local", () => {
  it("a lista fechada é exatamente a dos .sh de tests/sql", () => {
    const naPasta = readdirSync(join(raiz, "tests", "sql"))
      .filter((f) => f.endsWith(".sh"))
      .map((f) => `tests/sql/${f}`)
      .sort();
    expect([...SH_PERMITIDOS.keys()].sort()).toEqual(naPasta);
  });

  it("cada linha final está, literal, no próprio roteiro", () => {
    for (const [arquivo, linha] of SH_PERMITIDOS) {
      expect(linha.length, arquivo).toBeGreaterThan(8);
      expect(readFileSync(join(raiz, arquivo), "utf8"), arquivo).toContain(linha);
    }
  });

  it("o test-db-local usa a lista do módulo e exige a linha final", () => {
    const fonte = readFileSync(join(raiz, "scripts", "test-db-local.mjs"), "utf8");
    expect(fonte).toContain('from "./db/roteiros-sh.mjs"');
    expect(fonte).not.toMatch(/const SH_PERMITIDOS\s*=/);
    expect(fonte).toMatch(/!semLinhaFinal &&/);
  });

  it("o test-db-local passa o contêiner explícito aos roteiros", () => {
    const fonte = readFileSync(join(raiz, "scripts", "test-db-local.mjs"), "utf8");
    expect(fonte).toMatch(/const ambienteSh = \{[^]*?BRIZU_DB_CONTAINER: CONTAINER,[^]*?\};/);
  });

  it("o roteiro da conciliação recusa o banco compartilhado, antes de tocar em banco", () => {
    // sem BRIZU_DB_CONTAINER e sem docker no PATH (só dirname e grep, que a
    // guarda usa): se o roteiro tentasse o banco padrão, o erro seria outro
    // (docker não encontrado), não a recusa da guarda (scripts/db/alvo-do-banco.sh)
    const bin = mkdtempSync(join(tmpdir(), "sem-docker-"));
    try {
      for (const ferramenta of ["dirname", "grep"]) {
        const onde = spawnSync("/bin/sh", ["-c", `command -v ${ferramenta}`], { encoding: "utf8" });
        symlinkSync(onde.stdout.trim(), join(bin, ferramenta));
      }
      const ambiente: NodeJS.ProcessEnv = { ...process.env, PATH: bin };
      for (const k of ["BRIZU_DB_CONTAINER", "SUPABASE_DB_CONTAINER", "GITHUB_ACTIONS"])
        delete ambiente[k];
      for (const args of [[], ["--limpar"]]) {
        const r = spawnSync(
          "/bin/sh",
          [join(raiz, "tests", "sql", "conciliacao-das-fichas-trava.sh"), ...args],
          { encoding: "utf8", env: ambiente },
        );
        expect(r.status, args.join(" ")).toBe(2);
        expect(`${r.stdout}${r.stderr}`, args.join(" ")).toContain(
          "RECUSADO: brizu-supabase-db não é banco descartável",
        );
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("temLinhaFinal", () => {
  const trava = "tests/sql/trava-do-banco.sh";

  it("passa com a linha final, também entre outras e com CRLF", () => {
    expect(temLinhaFinal(trava, "  fila: ok\r\nok: trava do banco\r\n")).toBe(true);
  });

  it("recusa a saída que parou no meio (sh morto pelo cygwin)", () => {
    const parou = [
      "  KILL no grupo do auxiliar: o vigia sobreviveu e matou o comando",
      "      0 [main] sh (63856) child_copy: cygheap read copy failed",
      "C:\\Program Files\\Git\\usr\\bin\\sh.exe: *** fatal error in forked process",
    ].join("\n");
    expect(temLinhaFinal(trava, parou)).toBe(false);
    expect(temLinhaFinal(trava, "")).toBe(false);
    expect(temLinhaFinal(trava, undefined)).toBe(false);
  });

  it("a linha tem de COMEÇAR com o texto (citada no meio de um erro não vale)", () => {
    expect(temLinhaFinal(trava, "FALHOU: esperava ok: trava do banco")).toBe(false);
    // o prefixo de aviso só é tirado no começo da linha, no formato do psql
    expect(temLinhaFinal(trava, "ERROR: operação falhou; NOTICE: ok: trava do banco")).toBe(false);
    expect(temLinhaFinal(trava, "FALHOU: veio NOTICE:  ok: trava do banco")).toBe(false);
  });

  it("aceita a linha vinda de um RAISE NOTICE do psql", () => {
    const acl = "tests/sql/acl-corte-espelha-migracoes.sh";
    expect(
      temLinhaFinal(acl, "NOTICE:  OK: roteiro de corte espelha as migrações (412 rotinas)"),
    ).toBe(true);
    expect(
      temLinhaFinal(
        acl,
        "psql:<stdin>:167: NOTICE:  OK: roteiro de corte espelha as migrações (412 rotinas)",
      ),
    ).toBe(true);
    // caminho do Windows (com dois-pontos) no prefixo do psql
    expect(
      temLinhaFinal(
        acl,
        "psql:C:/brizu/x.sql:12: NOTICE:  OK: roteiro de corte espelha as migrações",
      ),
    ).toBe(true);
  });

  it("roteiro fora da lista nunca passa", () => {
    expect(temLinhaFinal("tests/sql/outro.sh", "ok: trava do banco")).toBe(false);
  });
});
