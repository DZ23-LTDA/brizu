// D9: o ensaio da reversão das migrações novas (scripts/db/ensaio-reversao.sh) e o
// job reversao-das-migracoes do CI. O modo --conferir (só arquivos) roda aqui de
// verdade, contra uma raiz de exemplo e contra o repositório; o modo com banco é
// provado no banco descartável e no CI (o vitest não sobe contêiner).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const ROTEIRO = join(raiz, "scripts/db/ensaio-reversao.sh");

function rodar(args: string[], raizDoTeste?: string): { codigo: number; saida: string } {
  try {
    const saida = execFileSync("sh", [ROTEIRO, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...(raizDoTeste ? { ENSAIO_REVERSAO_RAIZ: raizDoTeste } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { codigo: 0, saida };
  } catch (e) {
    const erro = e as { status: number; stdout: string; stderr: string };
    return { codigo: erro.status, saida: `${erro.stdout}${erro.stderr}` };
  }
}

const pastas: string[] = [];
afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

/** Raiz de exemplo: migrações e rollbacks pelo nome, listas opcionais. */
function raizDeExemplo(arquivos: {
  migracoes: string[];
  rollbacks?: string[];
  semRollback?: string;
  ordem?: string;
}): string {
  const r = mkdtempSync(join(tmpdir(), "reversao-"));
  pastas.push(r);
  mkdirSync(join(r, "supabase/migrations"), { recursive: true });
  mkdirSync(join(r, "docs/deploy/rollback"), { recursive: true });
  for (const m of arquivos.migracoes)
    writeFileSync(join(r, "supabase/migrations", m), "SELECT 1;\n");
  for (const b of arquivos.rollbacks ?? [])
    writeFileSync(join(r, "docs/deploy/rollback", b), "SELECT 1;\n");
  if (arquivos.semRollback !== undefined)
    writeFileSync(
      join(r, "docs/deploy/rollback/sem-rollback-por-desenho.txt"),
      arquivos.semRollback,
    );
  if (arquivos.ordem !== undefined)
    writeFileSync(join(r, "docs/deploy/rollback/ordem-dos-rollbacks.txt"), arquivos.ordem);
  return r;
}

describe("ensaio da reversão: modo --conferir (só arquivos)", () => {
  it("migração com o rollback dela passa", () => {
    const r = raizDeExemplo({
      migracoes: ["20270101000010_a.sql"],
      rollbacks: ["20270101000010-desfaz-a.sql"],
    });
    const { codigo, saida } = rodar(["--conferir", "20270101000010"], r);
    expect(codigo, saida).toBe(0);
    expect(saida).toContain("rollback de 20270101000010: 20270101000010-desfaz-a.sql");
  });

  it("migração nova sem rollback reprova (código 1), com a versão na mensagem", () => {
    const r = raizDeExemplo({ migracoes: ["20270101000010_a.sql"] });
    const { codigo, saida } = rodar(["--conferir", "20270101000010"], r);
    expect(codigo).toBe(1);
    expect(saida).toMatch(/ACHADO: 20270101000010 não tem rollback/);
  });

  it("a lista de sem rollback por desenho aceita a versão, só com motivo", () => {
    const comMotivo = raizDeExemplo({
      migracoes: ["20270101000010_a.sql"],
      semRollback: "# comentário\n20270101000010 limpeza irreversível por desenho\n",
    });
    expect(rodar(["--conferir", "20270101000010"], comMotivo).codigo).toBe(0);
    const semMotivo = raizDeExemplo({
      migracoes: ["20270101000010_a.sql"],
      semRollback: "20270101000010\n",
    });
    expect(rodar(["--conferir", "20270101000010"], semMotivo).codigo).toBe(1);
  });

  it("anteriores-a vale só para versões menores", () => {
    const r = raizDeExemplo({
      migracoes: ["20270101000010_a.sql", "20270101000020_b.sql"],
      semRollback: "anteriores-a 20270101000020 antigas\n",
    });
    expect(rodar(["--conferir", "20270101000010"], r).codigo).toBe(0);
    expect(rodar(["--conferir", "20270101000020"], r).codigo).toBe(1);
  });

  it("versão com dois rollbacks exige a ordem inteira em ordem-dos-rollbacks.txt", () => {
    const base = {
      migracoes: ["20270101000010_a.sql"],
      rollbacks: ["20270101000010-desfaz-a.sql", "20270101000010-desfaz-indices.sql"],
    };
    expect(rodar(["--conferir", "20270101000010"], raizDeExemplo(base)).codigo).toBe(1);
    const incompleta = raizDeExemplo({ ...base, ordem: "20270101000010-desfaz-a.sql\n" });
    expect(rodar(["--conferir", "20270101000010"], incompleta).codigo).toBe(1);
    const completa = raizDeExemplo({
      ...base,
      ordem: "# a ordem\n20270101000010-desfaz-indices.sql\n20270101000010-desfaz-a.sql\n",
    });
    const { codigo, saida } = rodar(["--conferir", "20270101000010"], completa);
    expect(codigo, saida).toBe(0);
    // a ordem do arquivo, não a alfabética
    expect(saida).toContain("20270101000010-desfaz-indices.sql 20270101000010-desfaz-a.sql");
  });

  it("as listas com CRLF (checkout com core.autocrlf) valem igual", () => {
    const r = raizDeExemplo({
      migracoes: ["20270101000010_a.sql", "20270101000020_b.sql"],
      rollbacks: ["20270101000020-desfaz-b.sql", "20270101000020-desfaz-c.sql"],
      semRollback: "# lista\r\nanteriores-a 20270101000015 antigas\r\n",
      ordem: "20270101000020-desfaz-c.sql\r\n20270101000020-desfaz-b.sql\r\n",
    });
    const { codigo, saida } = rodar(["--conferir", "20270101000010", "20270101000020"], r);
    expect(codigo, saida).toBe(0);
    expect(saida).toContain("20270101000020-desfaz-c.sql 20270101000020-desfaz-b.sql");
  });

  it("versão sem migração, fora do formato ou fora de ordem não passa", () => {
    const r = raizDeExemplo({
      migracoes: ["20270101000010_a.sql", "20270101000020_b.sql"],
      rollbacks: ["20270101000010-desfaz-a.sql", "20270101000020-desfaz-b.sql"],
    });
    expect(rodar(["--conferir", "20270101000030"], r).codigo).toBe(1);
    expect(rodar(["--conferir", "2027010100001"], r).codigo).toBe(2);
    expect(rodar(["--conferir", "20270101000020", "20270101000010"], r).codigo).toBe(2);
    expect(rodar(["--conferir"], r).codigo).toBe(2);
  });

  it("no repositório, toda migração tem rollback ou está na lista de sem rollback", () => {
    const versoes = readdirSync(join(raiz, "supabase/migrations"))
      .map((n) => /^(\d{14})_.*\.sql$/.exec(n)?.[1])
      .filter((v): v is string => v !== undefined)
      .sort();
    expect(versoes.length).toBeGreaterThan(100);
    const { codigo, saida } = rodar(["--conferir", ...versoes]);
    expect(codigo, saida).toBe(0);
  });
});

describe("ensaio da reversão: o roteiro com banco", () => {
  const roteiro = readFileSync(ROTEIRO, "utf8");
  const semComentario = roteiro
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

  it("compara o esquema do banco inteiro com grants e as rotinas do pg_cron; normaliza só o ruído", () => {
    expect(semComentario).toMatch(
      /pg_dump -U supabase_admin -d postgres --schema-only \\\n\s+> "\$TMP\/bruto\.sql"/,
    );
    // nenhum recorte por esquema nem tirando os grants ou os donos
    expect(semComentario).not.toMatch(
      /pg_dump[^\n]*(\s-n\s|--schema=|--no-privileges|--no-acl|\s-x\b|--no-owner|\s-O\b)/,
    );
    expect(semComentario).toMatch(/FROM cron\.job/);

    expect(semComentario).toContain("-e '/^--/d' -e '/^SET /d'");
  });

  it("aplica como postgres e sem transação implícita (rollback com CONCURRENTLY)", () => {
    expect(semComentario).toMatch(
      /docker exec -i "\$CONTEINER" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q \\\n\s+< "\$1"/,
    );
    expect(semComentario).not.toMatch(/psql[^\n]*(-1|--single-transaction)/);
  });

  it("confere os arquivos antes do banco, roda os rollbacks em ordem reversa e compara as duas vezes", () => {
    expect(semComentario).toMatch(/conferir "\$@" \|\| \{ echo "FALHA: faltam arquivos/);
    expect(semComentario).toMatch(/sort -r/);
    // cada rollback contra o esquema de antes da SUA migração; cada reaplicação contra o de depois
    expect(semComentario).toMatch(/despejar "\$TMP\/s\$_k\.sql"/);
    expect(semComentario).toMatch(
      /diferente "\$TMP\/s\$_i\.sql" "\$TMP\/agora\.sql" \\\n\s+"depois do rollback de \$_v/,
    );
    expect(semComentario).toMatch(
      /diferente "\$TMP\/s\$_i\.sql" "\$TMP\/agora\.sql" \\\n\s+"reaplicada depois do rollback/,
    );
    // por trechos: a versão sem rollback fecha o trecho anterior, que é provado antes dela
    const fecha = semComentario.indexOf('if sem_rollback "$v" > /dev/null; then');
    expect(fecha).toBeGreaterThan(0);
    expect(semComentario.slice(fecha, fecha + 200)).toMatch(/provar_segmento \$SEGMENTO/);
  });

  it("não escreve o banco compartilhado: o contêiner é argumento", () => {
    expect(semComentario).not.toMatch(/brizu-supabase-db/);
  });
});

describe("ensaio descartável e ação do CI: só até uma versão (ENSAIO_ATE / ate)", () => {
  const ensaio = readFileSync(join(raiz, "scripts/db/ensaio-descartavel.sh"), "utf8");
  const acao = readFileSync(
    join(raiz, ".github/actions/banco-descartavel-pronto/action.yml"),
    "utf8",
  );

  it("ENSAIO_ATE: 14 dígitos, exige o contêiner mantido e para antes da semente", () => {
    expect(ensaio).toContain('echo "FALHA: ENSAIO_ATE deve ter 14 dígitos (a versão da migração)"');
    expect(ensaio).toContain(
      '[ "${ENSAIO_MANTER:-}" = "1" ] || { echo "FALHA: ENSAIO_ATE exige ENSAIO_MANTER=1"',
    );
    expect(ensaio).toMatch(/if \(substr\(n, 1, 14\) <= ate\) print/);
    const parada = ensaio.indexOf('echo "pronto até $ATE');
    expect(parada).toBeGreaterThan(0);
    expect(parada).toBeLessThan(ensaio.indexOf("scripts/ci/semear-banco-descartavel.sql ] ||"));
  });

  it('a ação aceita "ate" pelo ambiente e pula a semente com ele', () => {
    expect(acao).toMatch(/\n {2}ate:\n/);
    expect(acao).toContain("ATE: ${{ inputs.ate }}");
    // nunca interpolado direto no script (só pelo ambiente)
    expect(acao.match(/\$\{\{ inputs\.ate \}\}/g)).toHaveLength(1);
    expect(acao).toContain(`[[ "\${n:0:14}" > "$ATE" ]] || ate+=("$f")`);
    expect(acao).toContain("if: inputs.parte == 'banco' && inputs.ate == ''");
  });
});

describe("job reversao-das-migracoes (ci.yml)", () => {
  const ci = readFileSync(join(raiz, ".github/workflows/ci.yml"), "utf8");
  const inicio = ci.indexOf("\n  reversao-das-migracoes:\n");
  const job = ci.slice(inicio, ci.indexOf("\n  release-gate:\n"));

  it("compara com o ramo principal: base do PR, ou merge-base de origin/feat/base-dz23barber", () => {
    expect(inicio).toBeGreaterThan(0);
    expect(job).toContain("fetch-depth: 0");
    expect(job).toContain(
      "git fetch --no-tags origin +refs/heads/feat/base-dz23barber:refs/remotes/origin/feat/base-dz23barber",
    );
    expect(job).toContain('BASE="$(git merge-base "$BASE_DO_PR" HEAD)"');
    expect(job).toContain('BASE="$(git merge-base origin/feat/base-dz23barber HEAD)"');
    expect(job).toContain("git diff --no-renames --name-only --diff-filter=A");
    // nenhum arquivo novo na pasta some da lista: fora do formato, reprova
    expect(job).toContain('[[ "$f" =~ ^supabase/migrations/[0-9]{14}_[^/]+\\.sql$ ]]');
    expect(job).toContain("fora do formato <14 dígitos>_<nome>.sql");
    expect(job).not.toMatch(/origin\/main|refs\/heads\/main/);
  });

  it("sem migração nova sai cedo; com, confere os arquivos antes de subir o banco", () => {
    expect(job).toContain('echo "versoes=" >> "$GITHUB_OUTPUT"');
    const conferir = job.indexOf("sh scripts/db/ensaio-reversao.sh --conferir $VERSOES");
    const banco = job.indexOf("uses: ./.github/actions/banco-descartavel-pronto");
    const ensaio = job.indexOf("sh scripts/db/ensaio-reversao.sh brizu-supabase-db $VERSOES");
    expect(conferir).toBeGreaterThan(0);
    expect(banco).toBeGreaterThan(conferir);
    expect(ensaio).toBeGreaterThan(banco);
    expect(job).toContain("ate: ${{ steps.novas.outputs.ate }}");
    expect(job).toMatch(/fora de ordem/);
  });

  it("bloqueia no release-gate", () => {
    const gate = ci.slice(ci.indexOf("\n  release-gate:\n"));
    expect(gate).toMatch(/needs:[^\]]*reversao-das-migracoes/);
    expect(gate).toContain("REVERSAO_RESULT: ${{ needs.reversao-das-migracoes.result }}");
    expect(gate).toContain('test "$REVERSAO_RESULT" = success');
  });
});

// precisa do git (o Quality Gate do CI sempre tem; o brizu-unit do PC não)
const temGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!temGit)(
  "job reversao-das-migracoes: a detecção rodando de verdade (git temporário)",
  () => {
    const ci = readFileSync(join(raiz, ".github/workflows/ci.yml"), "utf8");
    // o script do passo, tirado do próprio ci.yml (sem cópia que possa divergir)
    const passo = ci.slice(ci.indexOf("- name: New migrations against the main branch"));
    const bloco = passo.slice(passo.indexOf("run: |\n") + "run: |\n".length);
    const script = bloco
      .slice(0, bloco.search(/\n {6}(- |#)/))
      .split("\n")
      .map((l) => l.replace(/^ {10}/, ""))
      .join("\n");

    function git(dir: string, ...args: string[]) {
      execFileSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=t", ...args], {
        cwd: dir,
        stdio: "pipe",
      });
    }

    /** origin com o ramo principal (uma migração antiga) e um clone com as mudanças pedidas. */
    function detectar(
      mudar: (dir: string) => void,
      base = ["20270101000010_antiga.sql"],
    ): { codigo: number; saida: string; out: string } {
      const r = mkdtempSync(join(tmpdir(), "deteccao-"));
      pastas.push(r);
      const origem = join(r, "origem");
      mkdirSync(join(origem, "supabase/migrations"), { recursive: true });
      for (const m of base) writeFileSync(join(origem, "supabase/migrations", m), "SELECT 1;\n");
      git(origem, "init", "-q", "-b", "feat/base-dz23barber");
      git(origem, "add", ".");
      git(origem, "commit", "-q", "-m", "base");
      const clone = join(r, "clone");
      git(r, "clone", "-q", origem, clone);
      git(clone, "checkout", "-q", "-b", "qa/teste");
      mudar(clone);
      git(clone, "add", "-A");
      git(clone, "commit", "-q", "--allow-empty", "-m", "mudança");
      const out = join(r, "github-output");
      writeFileSync(out, "");
      try {
        const saida = execFileSync("bash", ["-c", script], {
          cwd: clone,
          encoding: "utf8",
          env: { ...process.env, EVENTO: "push", BASE_DO_PR: "", GITHUB_OUTPUT: out },
          stdio: ["ignore", "pipe", "pipe"],
        });
        return { codigo: 0, saida, out: readFileSync(out, "utf8") };
      } catch (e) {
        const erro = e as { status: number; stdout: string; stderr: string };
        return {
          codigo: erro.status,
          saida: `${erro.stdout}${erro.stderr}`,
          out: readFileSync(out, "utf8"),
        };
      }
    }
    const mig = (dir: string, nome: string) =>
      writeFileSync(join(dir, "supabase/migrations", nome), "SELECT 1;\n");

    it("sem migração nova: versoes vazio e verde", () => {
      const r = detectar(() => {});
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toBe("versoes=\n");
    });

    it("migração nova depois da antiga: versoes e ate", () => {
      const r = detectar((d) => mig(d, "20270101000020_nova.sql"));
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toContain("ate=20270101000010\n");
      expect(r.out).toContain("versoes=20270101000020\n");
    });

    it("arquivo novo fora do formato (ou em subpasta) reprova, em vez de sumir", () => {
      expect(detectar((d) => mig(d, "nova_sem_versao.sql")).codigo).toBe(1);
      const sub = detectar((d) => {
        mkdirSync(join(d, "supabase/migrations/sub"));
        mig(d, "sub/20270101000030_x.sql");
      });
      expect(sub.codigo).toBe(1);
      expect(sub.saida).toContain("fora do formato");
    });

    it("migração nova com versão anterior à última antiga reprova", () => {
      const r = detectar((d) => mig(d, "20270101000005_atrasada.sql"));
      expect(r.codigo).toBe(1);
      expect(r.saida).toContain("fora de ordem");
    });

    it("migração antiga renomeada para versão nova conta como nova (--no-renames)", () => {
      // conteúdo igual: sem --no-renames o git veria só uma renomeação e a lista sairia vazia
      const r = detectar(
        (d) =>
          git(
            d,
            "mv",
            "supabase/migrations/20270101000020_segunda.sql",
            "supabase/migrations/20270101000040_segunda.sql",
          ),
        ["20270101000010_antiga.sql", "20270101000020_segunda.sql"],
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toContain("ate=20270101000010\n");
      expect(r.out).toContain("versoes=20270101000040\n");
      expect(r.saida).toContain("::warning::migração existente mudada");
    });
  },
);

describe("ensaio da reversão: a normalização do dump (--normalizar)", () => {
  function normalizar(texto: string): string {
    return execFileSync("sh", [ROTEIRO, "--normalizar"], { input: texto, encoding: "utf8" });
  }
  const cabecalho = "--\n-- PostgreSQL database dump\n--\nSET statement_timeout = 0;\n\n";

  it("tira cabeçalho, comentários, SET e linhas vazias", () => {
    expect(normalizar(`${cabecalho}CREATE TABLE t (id int);\n`)).toBe("CREATE TABLE t (id int);\n");
  });

  it("GRANTs seguidos em outra ordem ficam iguais (comutam: o rollback da 3010)", () => {
    const a =
      "REVOKE ALL ON FUNCTION f() FROM PUBLIC;\nGRANT ALL ON FUNCTION f() TO authenticated;\nGRANT ALL ON FUNCTION f() TO service_role;\n";
    const b =
      "REVOKE ALL ON FUNCTION f() FROM PUBLIC;\nGRANT ALL ON FUNCTION f() TO service_role;\nGRANT ALL ON FUNCTION f() TO authenticated;\n";
    expect(normalizar(a)).toBe(normalizar(b));
  });

  it("REVOKE nunca é reordenado: GRANT e REVOKE trocados ficam diferentes", () => {
    const a = "GRANT SELECT ON TABLE t TO x;\nREVOKE SELECT ON TABLE t FROM x;\n";
    const b = "REVOKE SELECT ON TABLE t FROM x;\nGRANT SELECT ON TABLE t TO x;\n";
    expect(normalizar(a)).not.toBe(normalizar(b));
  });

  it("GRANT a menos continua diferente, e as outras linhas não mudam de lugar", () => {
    const a = "CREATE TABLE b (id int);\nGRANT ALL ON TABLE b TO y;\nCREATE TABLE a (id int);\n";
    expect(normalizar(a)).toBe(a);
    expect(normalizar("CREATE TABLE b (id int);\nCREATE TABLE a (id int);\n")).not.toBe(
      normalizar(a),
    );
  });
});
