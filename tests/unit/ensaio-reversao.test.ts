// D9: o ensaio da reversão das migrações novas (scripts/db/ensaio-reversao.sh) e o
// job reversao-das-migracoes do CI. O modo --conferir (só arquivos) roda aqui de
// verdade, contra uma raiz de exemplo e contra o repositório; o modo com banco é
// provado no banco descartável e no CI (o vitest não sobe contêiner).
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const ROTEIRO = join(raiz, "scripts/db/ensaio-reversao.sh");
// o marco de produção (passo 6.10 do roteiro de deploy): só nasce no primeiro deploy
const MARCO = "docs/deploy/migracoes-em-producao.txt";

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
    // o laço principal é o ÚLTIMO uso (a conferência dos arquivos, antes, chama do mesmo jeito)
    const fecha = semComentario.lastIndexOf('if sem_rollback "$v" > /dev/null; then');
    expect(fecha).toBeGreaterThan(0);
    expect(semComentario.slice(fecha, fecha + 200)).toMatch(/provar_segmento \$SEGMENTO/);
  });

  it("não escreve o banco compartilhado: o contêiner é argumento", () => {
    expect(semComentario).not.toMatch(/brizu-supabase-db/);
  });

  it("passa pela guarda comum do descartável antes do primeiro docker exec", () => {
    const guarda = semComentario.indexOf('exigir_descartavel "$CONTEINER"');
    expect(semComentario).toContain('. "$(dirname "$0")/alvo-do-banco.sh"');
    expect(guarda).toBeGreaterThan(0);
    expect(semComentario.indexOf("docker exec")).toBeGreaterThan(guarda);
  });

  it("recusa (saída 2) o banco compartilhado sem rodar docker exec nenhum", () => {
    // docker falso: o inspect "acha" qualquer contêiner (sem o rótulo do ensaio) e
    // cada chamada fica anotada
    const r = mkdtempSync(join(tmpdir(), "guarda-"));
    pastas.push(r);
    const log = join(r, "chamadas.txt");
    writeFileSync(join(r, "docker"), `#!/bin/sh\necho "$*" >> "${log}"\nexit 0\n`, {
      mode: 0o755,
    });
    const res = spawnSync("sh", [ROTEIRO, "brizu-supabase-db", "20261124003010"], {
      encoding: "utf8",
      // fora do CI do GitHub (lá a guarda aceita o contêiner que nasce no job)
      env: {
        ...process.env,
        PATH: `${r}:${process.env.PATH}`,
        GITHUB_ACTIONS: "",
        BRIZU_ENSAIO_TOKEN: "",
      },
    });
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(2);
    expect(res.stderr).toContain("RECUSADO: brizu-supabase-db não é banco descartável");
    expect(readFileSync(log, "utf8")).not.toMatch(/^exec/m);
  });
});

describe("ensaio da reversão: leitura cortada do banco não vira resultado", () => {
  const VERSAO = "20270101000010";
  const FIM_DO_DUMP =
    "\n--\n-- PostgreSQL database dump complete\n--\n\n\\unrestrict chaveDeExemplo\n\n";
  const ESQUEMA = "CREATE TABLE public.a (id int);\nGRANT SELECT ON TABLE public.a TO anon;\n";
  const ROTINAS = "cron.job: rotina-a | * * * * * | SELECT 1;\ncron.job: fim, 1 rotina(s)\n";

  /** O roteiro com banco contra um docker falso, que devolve o dump e as rotinas pedidos. */
  function ensaiar(respostas: {
    dump?: string;
    temCron?: string;
    rotinas?: string;
    /** quantas leituras do dump chegam cortadas antes da primeira inteira */
    cortesAntes?: number;
  }) {
    const r = raizDeExemplo({
      migracoes: [`${VERSAO}_a.sql`],
      rollbacks: [`${VERSAO}-desfaz-a.sql`],
    });
    writeFileSync(join(r, "dump.txt"), respostas.dump ?? ESQUEMA + FIM_DO_DUMP);
    writeFileSync(join(r, "tem-cron.txt"), respostas.temCron ?? "t\n");
    writeFileSync(join(r, "rotinas.txt"), respostas.rotinas ?? ROTINAS);
    // sempre código 0: é assim que o docker exec devolve uma saída cortada
    writeFileSync(
      join(r, "docker"),
      `#!/bin/sh
case "$*" in
  *brizu.ensaio*) echo 0123456789abcdef01234567 ;;
  *pg_dump*)
    echo x >> "${r}/leituras.txt"
    if [ "$(wc -l < "${r}/leituras.txt")" -le ${respostas.cortesAntes ?? 0} ]; then echo "CREATE TAB"
    else cat "${r}/dump.txt"; fi ;;
  *to_regclass*) cat "${r}/tem-cron.txt" ;;
  *"-U supabase_admin"*) cat > /dev/null; cat "${r}/rotinas.txt" ;;
  *"-U postgres"*) cat > /dev/null; echo aplicado >> "${r}/aplicados.txt" ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const res = spawnSync("sh", [ROTEIRO, "brizu-ensaio-0123456789ab", VERSAO], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${r}:${process.env.PATH}`,
        ENSAIO_REVERSAO_RAIZ: r,
        GITHUB_ACTIONS: "",
        BRIZU_ENSAIO_TOKEN: "",
      },
    });
    const aplicou = spawnSync("test", ["-e", join(r, "aplicados.txt")]).status === 0;
    return { codigo: res.status, saida: `${res.stdout}${res.stderr}`, aplicou };
  }

  it("leituras inteiras: aplica, desfaz, reaplica e aprova", () => {
    const { codigo, saida, aplicou } = ensaiar({});
    expect(codigo, saida).toBe(0);
    expect(saida).toContain(`ok: reversão conferida em: ${VERSAO}`);
    expect(aplicou).toBe(true);
  });

  it("leituras inteiras com CRLF não são tomadas por corte", () => {
    const crlf = (texto: string) => texto.replace(/\n/g, "\r\n");
    const { codigo, saida } = ensaiar({
      dump: crlf(ESQUEMA + FIM_DO_DUMP),
      temCron: "t\r\n",
      rotinas: crlf(ROTINAS),
    });
    expect(codigo, saida).toBe(0);
  });

  it("banco sem pg_cron: não há rotina a comparar, e aprova", () => {
    const { codigo, saida } = ensaiar({ temCron: "f\n", rotinas: "" });
    expect(codigo, saida).toBe(0);
  });

  it("pg_cron instalado e nenhuma rotina agendada: aprova", () => {
    const { codigo, saida } = ensaiar({ rotinas: "cron.job: fim, 0 rotina(s)\n" });
    expect(codigo, saida).toBe(0);
  });

  it.each([
    ["no meio do esquema", ESQUEMA],
    ["no meio da própria marca", `${ESQUEMA}\n--\n-- PostgreSQL database dump comp`],
  ])("dump cortado %s: código 2, diz que foi corte, e nada é aplicado", (_caso, dump) => {
    const { codigo, saida, aplicou } = ensaiar({ dump });
    expect(codigo, saida).toBe(2);
    expect(saida).toContain("FALHA: leitura cortada: o dump do esquema");
    expect(saida).toContain("falha do ambiente, não da migração");
    expect(saida).not.toContain("ACHADO");
    expect(aplicou).toBe(false);
  });

  it("dump cortado e depois inteiro: lê de novo, avisa e aprova; quatro cortes seguidos reprovam", () => {
    const tres = ensaiar({ cortesAntes: 3 });
    expect(tres.codigo, tres.saida).toBe(0);
    expect(tres.saida.match(/aviso: dump do esquema cortado na leitura/g)).toHaveLength(3);
    const quatro = ensaiar({ cortesAntes: 4 });
    expect(quatro.codigo, quatro.saida).toBe(2);
    expect(quatro.saida).toContain("FALHA: leitura cortada: o dump do esquema");
    expect(quatro.aplicou).toBe(false);
  });

  it("dump vazio: código 2, com a mensagem própria", () => {
    const { codigo, saida } = ensaiar({ dump: "" });
    expect(codigo, saida).toBe(2);
    expect(saida).toContain("FALHA: o dump do esquema saiu vazio");
  });

  it("lista de rotinas do pg_cron cortada, ou a consulta sem resposta: código 2", () => {
    const cortada = ensaiar({ rotinas: "cron.job: rotina-a | * * * * * | SELECT 1;\n" });
    expect(cortada.codigo, cortada.saida).toBe(2);
    expect(cortada.saida).toContain("FALHA: leitura cortada: a lista de rotinas do pg_cron");
    // o fim chegou, mas falta uma rotina: a contagem do banco não bate com o que veio
    const faltando = ensaiar({ rotinas: ROTINAS.replace("fim, 1 ", "fim, 2 ") });
    expect(faltando.codigo, faltando.saida).toBe(2);
    expect(faltando.saida).toContain("FALHA: leitura cortada: a lista de rotinas do pg_cron");
    const muda = ensaiar({ temCron: "" });
    expect(muda.codigo, muda.saida).toBe(2);
    expect(muda.saida).toContain("FALHA: a consulta do pg_cron voltou sem resposta");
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
    // a base do PR só num PR PARA o ramo principal; o PR do principal para main (#1)
    // compara com o principal, senão todas as migrações do produto seriam "novas"
    expect(job).toContain("RAMO_BASE_DO_PR: ${{ github.event.pull_request.base.ref }}");
    expect(job).toContain(
      'if [ "$EVENTO" = pull_request ] && [ "$RAMO_BASE_DO_PR" = feat/base-dz23barber ]; then',
    );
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

  it("lê o marco de produção: migração já aplicada mudada reprova; sem o marco, só avisa", () => {
    expect(job).toContain("MARCO=docs/deploy/migracoes-em-producao.txt");
    expect(job).toContain("::error::migração já aplicada em produção");
    expect(job).toContain("::warning::migração existente mudada (produção não reaplica)");
    // o marco ainda não existe: nasce no primeiro deploy (passo 6.10 do roteiro)
    expect(spawnSync("test", ["-e", join(raiz, MARCO)]).status).not.toBe(0);
  });

  it("o roteiro de deploy ensina o ensaio (0.4b, só no descartável) e o marco (6.10)", () => {
    const roteiro = readFileSync(join(raiz, "docs/deploy/roteiro-de-deploy.md"), "utf8");
    const p04b = roteiro.slice(
      roteiro.indexOf("### 0.4b Ensaio da volta das migrações pendentes"),
      roteiro.indexOf("### 0.5 Backup"),
    );
    expect(p04b.length).toBeGreaterThan(500);
    expect(p04b).toContain("**só num banco descartável**");
    expect(p04b).toContain("**Nunca** aponte o `ensaio-reversao.sh` para produção");
    expect(p04b).toContain("scripts/db/alvo-do-banco.sh");
    expect(p04b).toContain("ENSAIO_ATE=<última em produção> sh scripts/db/ensaio-descartavel.sh");
    expect(p04b).toContain(
      "sh scripts/db/ensaio-reversao.sh <nome do contêiner> <versões pendentes>",
    );
    expect(p04b).toContain("ok: reversão conferida em:");
    expect(p04b).toContain("**BLOQUEADOR**");
    expect(p04b).toContain(MARCO);
    const p610 = roteiro.slice(roteiro.indexOf("### 6.10 Fechar"));
    expect(p610).toContain(MARCO);
    expect(p610).toContain("`ultima <versão de 14 dígitos");
    expect(roteiro).toMatch(/^\| 0\.4b +\| ensaio da volta/m);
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
      marcoNaBase?: string,
      depoisDoClone?: (origem: string) => void,
      // o evento simulado; "{main}" e "{principal}" viram o commit de main (sem
      // migração, anterior ao principal) e a ponta do principal no clone
      evento: Record<string, string> = { EVENTO: "push", BASE_DO_PR: "", RAMO_BASE_DO_PR: "" },
    ): { codigo: number; saida: string; out: string } {
      const r = mkdtempSync(join(tmpdir(), "deteccao-"));
      pastas.push(r);
      const origem = join(r, "origem");
      mkdirSync(join(origem, "supabase/migrations"), { recursive: true });
      for (const m of base) writeFileSync(join(origem, "supabase/migrations", m), "SELECT 1;\n");
      if (marcoNaBase !== undefined) {
        mkdirSync(join(origem, "docs/deploy"), { recursive: true });
        writeFileSync(join(origem, MARCO), marcoNaBase);
      }
      git(origem, "init", "-q", "-b", "feat/base-dz23barber");
      // main: o começo do histórico, sem migração (o PR #1 é main <- principal)
      git(origem, "commit", "-q", "--allow-empty", "-m", "main");
      git(origem, "branch", "main");
      git(origem, "add", ".");
      git(origem, "commit", "-q", "-m", "base");
      const clone = join(r, "clone");
      git(r, "clone", "-q", origem, clone);
      git(clone, "checkout", "-q", "-b", "qa/teste");
      // o ramo principal anda depois que este divergiu (o passo faz o fetch dele)
      depoisDoClone?.(origem);
      mudar(clone);
      git(clone, "add", "-A");
      git(clone, "commit", "-q", "--allow-empty", "-m", "mudança");
      const out = join(r, "github-output");
      writeFileSync(out, "");
      const sha = (ref: string) =>
        execFileSync("git", ["rev-parse", ref], { cwd: clone, encoding: "utf8" }).trim();
      const env = Object.fromEntries(
        Object.entries(evento).map(([k, v]) => [
          k,
          v === "{main}"
            ? sha("origin/main")
            : v === "{principal}"
              ? sha("origin/feat/base-dz23barber")
              : v,
        ]),
      );
      try {
        const saida = execFileSync("bash", ["-c", script], {
          cwd: clone,
          encoding: "utf8",
          env: { ...process.env, ...env, GITHUB_OUTPUT: out },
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
    const editar = (dir: string, nome: string) =>
      writeFileSync(join(dir, "supabase/migrations", nome), "SELECT 2;\n");
    const marco = (dir: string, texto: string) => {
      mkdirSync(join(dir, "docs/deploy"), { recursive: true });
      writeFileSync(join(dir, MARCO), texto);
    };
    const duas = ["20270101000010_antiga.sql", "20270101000020_segunda.sql"];

    it("sem migração nova: versoes vazio e verde", () => {
      const r = detectar(() => {});
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toBe("versoes=\n");
    });

    const prParaMain = { EVENTO: "pull_request", BASE_DO_PR: "{main}", RAMO_BASE_DO_PR: "main" };
    const prDeFatia = {
      EVENTO: "pull_request",
      BASE_DO_PR: "{principal}",
      RAMO_BASE_DO_PR: "feat/base-dz23barber",
    };

    it("PR do principal para main (o #1): nenhuma migração nova, verde em segundos", () => {
      // contra main, a antiga seria "nova" e o job caía em "sem migração antiga"
      const r = detectar(() => {}, undefined, undefined, undefined, prParaMain);
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toBe("versoes=\n");
      expect(r.saida).toContain("nenhuma migração nova");
      expect(r.saida).toContain("(PR para main): merge-base com o ramo principal");
    });

    it("PR para main com migração que o principal não tem: ensaia (não afrouxa)", () => {
      const r = detectar(
        (d) => mig(d, "20270101000020_nova.sql"),
        undefined,
        undefined,
        undefined,
        prParaMain,
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toContain("ate=20270101000010\n");
      expect(r.out).toContain("versoes=20270101000020\n");
    });

    it("PR de fatia para o principal com migração nova: base do PR, ensaia", () => {
      const r = detectar(
        (d) => mig(d, "20270101000020_nova.sql"),
        undefined,
        undefined,
        undefined,
        prDeFatia,
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.saida).toContain("PR para o ramo principal: base do PR");
      expect(r.out).toContain("versoes=20270101000020\n");
    });

    it("PR para outro ramo com migração que o principal não tem: ensaia", () => {
      const r = detectar(
        (d) => mig(d, "20270101000020_nova.sql"),
        undefined,
        undefined,
        undefined,
        { EVENTO: "pull_request", BASE_DO_PR: "{main}", RAMO_BASE_DO_PR: "release/x" },
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.saida).toContain("(PR para release/x): merge-base com o ramo principal");
      expect(r.out).toContain("versoes=20270101000020\n");
    });

    it("PR de fatia sem migração nova: versoes vazio", () => {
      const r = detectar(() => {}, undefined, undefined, undefined, prDeFatia);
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

    it("com produção no ar, nova com versão anterior à última antiga reprova", () => {
      const r = detectar(
        (d) => mig(d, "20270101000015_atrasada.sql"),
        duas,
        "ultima 20270101000010\n",
      );
      expect(r.codigo).toBe(1);
      expect(r.saida).toContain("fora de ordem");
      expect(r.out).toBe("");
    });

    it("antes do primeiro deploy, nova no meio: ensaia dela até a última, na ordem das versões", () => {
      const r = detectar(
        (d) => {
          mig(d, "20270101000015_atrasada.sql");
          mig(d, "20270101000030_nova.sql");
        },
        [...duas, "20270101000025_terceira.sql"],
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.out).toBe(
        "ate=20270101000010\nversoes=20270101000015 20270101000020 20270101000025 20270101000030\n",
      );
    });

    it("nova antes de todas as migrações reprova: não há banco de partida", () => {
      const r = detectar((d) => mig(d, "20270101000005_atrasada.sql"));
      expect(r.codigo).toBe(1);
      expect(r.saida).toContain("fora de ordem: vem antes da primeira");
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

    it("sem o marco de produção, migração existente editada só avisa", () => {
      const r = detectar((d) => editar(d, "20270101000010_antiga.sql"));
      expect(r.codigo, r.saida).toBe(0);
      expect(r.saida).toContain("::warning::migração existente mudada");
    });

    it("com o marco, editar ou apagar uma migração já em produção reprova", () => {
      const editada = detectar(
        (d) => editar(d, "20270101000010_antiga.sql"),
        duas,
        "# produção\nultima 20270101000010\n",
      );
      expect(editada.codigo, editada.saida).toBe(1);
      expect(editada.saida).toContain("::error::migração já aplicada em produção");
      const apagada = detectar(
        (d) => rmSync(join(d, "supabase/migrations/20270101000010_antiga.sql")),
        duas,
        "ultima 20270101000010\n",
      );
      expect(apagada.codigo, apagada.saida).toBe(1);
      // mudança de tipo (arquivo para symlink) também conta como mudada
      const tipo = detectar(
        (d) => {
          rmSync(join(d, "supabase/migrations/20270101000010_antiga.sql"));
          symlinkSync(
            "20270101000020_segunda.sql",
            join(d, "supabase/migrations/20270101000010_antiga.sql"),
          );
        },
        duas,
        "ultima 20270101000020\n",
      );
      expect(tipo.codigo, tipo.saida).toBe(1);
      expect(tipo.saida).toContain("::error::migração já aplicada em produção");
      // o marco nascendo no mesmo commit da edição já vale
      const junto = detectar((d) => {
        marco(d, "ultima 20270101000010\n");
        editar(d, "20270101000010_antiga.sql");
      });
      expect(junto.codigo, junto.saida).toBe(1);
    });

    it("com o marco, editar uma migração posterior a ele (ainda fora de produção) só avisa", () => {
      const r = detectar(
        (d) => editar(d, "20270101000020_segunda.sql"),
        duas,
        "ultima 20270101000010\r\n",
      );
      expect(r.codigo, r.saida).toBe(0);
      expect(r.saida).toContain("produção já aplicou até 20270101000010");
      expect(r.saida).toContain("::warning::migração existente mudada");
    });

    it("o marco só anda para a frente: fora do formato, apagado, recuado ou sem a migração reprova", () => {
      for (const texto of ["ultima 2027\n", "ultima 20270101000010\nultima 20270101000020\n", ""]) {
        const r = detectar((d) => marco(d, texto));
        expect(r.codigo, `${JSON.stringify(texto)}: ${r.saida}`).toBe(1);
        expect(r.saida).toContain("fora do formato");
      }
      const apagado = detectar((d) => rmSync(join(d, MARCO)), duas, "ultima 20270101000020\n");
      expect(apagado.codigo, apagado.saida).toBe(1);
      expect(apagado.saida).toContain("apagado");
      const recuado = detectar(
        (d) => marco(d, "ultima 20270101000010\n"),
        duas,
        "ultima 20270101000020\n",
      );
      expect(recuado.codigo, recuado.saida).toBe(1);
      expect(recuado.saida).toContain("recuou");
      const inexistente = detectar((d) => marco(d, "ultima 20270101000099\n"));
      expect(inexistente.codigo, inexistente.saida).toBe(1);
      expect(inexistente.saida).toContain("não existe em supabase/migrations");
      // o principal avançou o marco depois que este ramo divergiu: o ramo tem de ser
      // atualizado, editando migração ou não
      const avancaPrincipal = (o: string) => {
        writeFileSync(join(o, MARCO), "ultima 20270101000020\n");
        git(o, "commit", "-q", "-am", "deploy");
      };
      for (const mudar of [(d: string) => editar(d, "20270101000020_segunda.sql"), () => {}]) {
        const r = detectar(mudar, duas, "ultima 20270101000010\n", avancaPrincipal);
        expect(r.codigo, r.saida).toBe(1);
        expect(r.saida).toContain("está atrás do ramo principal (20270101000020)");
      }
      // andar para a frente, sem editar migração, passa
      const avancou = detectar(
        (d) => marco(d, "ultima 20270101000020\n"),
        duas,
        "ultima 20270101000010\n",
      );
      expect(avancou.codigo, avancou.saida).toBe(0);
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

describe("ensaio da reversão: a coluna que o rollback declara que fica", () => {
  const DECLARA = "-- FICA: public.mensagens.apagada_em timestamp with time zone\n";
  function tirar(dump: string, rollback = DECLARA): { codigo: number; saida: string } {
    const r = raizDeExemplo({ migracoes: [] });
    const arquivo = join(r, "volta.sql");
    writeFileSync(arquivo, rollback);
    const { status, stdout } = spawnSync("sh", [ROTEIRO, "--tirar-o-que-fica", arquivo], {
      input: dump,
      encoding: "utf8",
    });
    return { codigo: status!, saida: stdout };
  }
  const tabela = (nome: string, ...linhas: string[]) =>
    `CREATE TABLE public.${nome} (\n    id uuid NOT NULL,\n${linhas.map((l) => `    ${l}\n`).join("")}    fim integer\n);\n`;
  const COLUNA = "apagada_em timestamp with time zone,";

  it("tira só a linha declarada, na tabela declarada", () => {
    expect(tirar(tabela("mensagens", COLUNA) + tabela("outra", COLUNA))).toEqual({
      codigo: 0,
      saida: tabela("mensagens") + tabela("outra", COLUNA),
    });
  });

  it("a última coluna da tabela sai com a vírgula da linha de cima", () => {
    const dump = (fim: string) =>
      `CREATE TABLE public.mensagens (\n    id uuid NOT NULL${fim}\n);\n`;
    expect(tirar(dump(",\n    apagada_em timestamp with time zone"))).toEqual({
      codigo: 0,
      saida: dump(""),
    });
  });

  it("qualquer outra sobra continua no dump: outra coluna, índice, comentário", () => {
    const sobras =
      "CREATE INDEX i ON public.mensagens USING btree (apagada_em);\nCOMMENT ON COLUMN public.mensagens.apagada_em IS 'x';\n";
    expect(tirar(tabela("mensagens", COLUNA, "outra text,") + sobras).saida).toBe(
      tabela("mensagens", "outra text,") + sobras,
    );
  });

  it("a mesma linha depois do fim da tabela, no corpo de uma função, não sai", () => {
    const funcao = `CREATE FUNCTION f() RETURNS void AS $$\n    ${COLUNA}\n$$;\n`;
    expect(tirar(tabela("mensagens") + funcao)).toEqual({
      codigo: 1,
      saida: tabela("mensagens") + funcao,
    });
  });

  it.each([
    ["outro tipo", tabela("mensagens", "apagada_em text,")],
    ["com valor padrão", tabela("mensagens", "apagada_em timestamp with time zone DEFAULT now(),")],
    ["só em outra tabela", tabela("outra", COLUNA)],
    ["não ficou", tabela("mensagens")],
  ])("declarada e diferente no banco (%s): nada sai, e o código é 1", (_caso, dump) => {
    expect(tirar(dump)).toEqual({ codigo: 1, saida: dump });
  });

  it("sem declaração, nada sai", () => {
    const dump = tabela("mensagens", COLUNA);
    expect(tirar(dump, "-- A coluna apagada_em fica.\nSELECT 1;\n")).toEqual({
      codigo: 0,
      saida: dump,
    });
  });

  it.each([
    "-- FICA public.mensagens.apagada_em text",
    "-- FICA: mensagens.apagada_em text",
    "-- FICA: public.mensagens.apagada_em",
    "-- FICA: public.mensagens.apagada_em text,",
  ])("--conferir reprova a declaração fora do formato: %s", (linha) => {
    const r = raizDeExemplo({
      migracoes: ["20270101000010_a.sql"],
      rollbacks: ["20270101000010-desfaz-a.sql"],
    });
    const arquivo = join(r, "docs/deploy/rollback/20270101000010-desfaz-a.sql");
    writeFileSync(arquivo, `${linha}\nSELECT 1;\n`);
    const torta = rodar(["--conferir", "20270101000010"], r);
    expect(torta.codigo, torta.saida).toBe(1);
    expect(torta.saida).toContain("fora do formato");
    writeFileSync(arquivo, `${DECLARA}SELECT 1;\n`);
    expect(rodar(["--conferir", "20270101000010"], r).codigo).toBe(0);
  });

  it("no repositório, só a volta da 003369 declara, e a versão não está entre as sem rollback", () => {
    const pasta = join(raiz, "docs/deploy/rollback");
    const declaradas = readdirSync(pasta)
      .filter((n) => n.endsWith(".sql"))
      .flatMap((n) =>
        [...readFileSync(join(pasta, n), "utf8").matchAll(/^-- *FICA\b.*$/gm)].map((m) => [
          n.slice(0, 14),
          m[0].trim(),
        ]),
      );
    expect(declaradas).toEqual([
      ["20261124003369", "-- FICA: public.whatsapp_messages.apagada_em timestamp with time zone"],
    ]);
    expect(readFileSync(join(pasta, "sem-rollback-por-desenho.txt"), "utf8")).not.toMatch(
      /^20261124003369/m,
    );
  });
});
