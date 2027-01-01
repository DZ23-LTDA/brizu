// O roteiro único do ensaio no banco descartável (scripts/db/ensaio-descartavel.sh):
// o mesmo método para toda sessão. Estes testes leem o roteiro e travam as regras
// que o fazem confiável: imagem local sem baixar nada, banco criado do zero como o
// CI, migrações como o dono postgres, nenhuma lista copiada do test-db-local, nenhuma
// porta no host e o contêiner apagado mesmo quando falha.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { semMarcaDoCi } from "../../scripts/db/alvo-do-banco.mjs";
import { SH_PERMITIDOS } from "../../scripts/db/roteiros-sh.mjs";

const raiz = join(__dirname, "..", "..");
const ROTEIRO = "scripts/db/ensaio-descartavel.sh";
const roteiro = readFileSync(join(raiz, ROTEIRO), "utf8");
const semComentario = roteiro
  .split(/\r?\n/)
  .filter((l) => !/^\s*#/.test(l))
  .join("\n");
const acao = readFileSync(
  join(raiz, ".github/actions/banco-descartavel-pronto/action.yml"),
  "utf8",
);
const testDbLocal = readFileSync(join(raiz, "scripts/test-db-local.mjs"), "utf8");

describe("ensaio no banco descartável", () => {
  it("nunca baixa imagem: confere que ela existe e sobe com --pull=never", () => {
    expect(semComentario).toMatch(/docker image inspect "\$IMAGEM"/);
    expect(semComentario).toMatch(/docker run [^\n]*--pull=never/);
    expect(semComentario).not.toMatch(/docker (pull|compose|build)\b/);
  });

  it("a imagem é a do banco do PC (ou a escolhida), nunca uma fixa no roteiro", () => {
    expect(semComentario).toMatch(/ENSAIO_IMAGEM/);
    expect(semComentario).toMatch(
      /docker inspect brizu-supabase-db --format '\{\{\.Config\.Image\}\}'/,
    );
    expect(semComentario).not.toMatch(/supabase\/postgres:\d/);
  });

  it("sobe sem rede, sem porta e com nome sorteado; só apaga o contêiner que criou", () => {
    expect(semComentario).toMatch(/docker run -d --name "\$NOME" --pull=never --network none/);
    // sem a checagem de saúde da imagem (um docker exec a cada 2 s por ensaio aberto)
    expect(semComentario).toMatch(/docker run -d --name "\$NOME" [^\n]*--no-healthcheck/);
    expect(semComentario).toMatch(/docker run -d --name "\$NOME" [^\n]*--init /);
    expect(semComentario).toMatch(/NOME="brizu-ensaio-\$\{ENSAIO_SESSAO:\+\$ENSAIO_SESSAO-\}/);
    expect(semComentario).toMatch(/head -c 6 \/dev\/urandom/);
    expect(semComentario).toMatch(/CRIADO=1/);
    expect(semComentario).toMatch(/if \[ "\$CRIADO" = "1" \]/);
    // a senha vai pelo ambiente, nunca pelo argv do docker run
    expect(semComentario).toMatch(/POSTGRES_PASSWORD="\$SENHA" docker run/);
    expect(semComentario).not.toMatch(/-e POSTGRES_PASSWORD="/);
    // o que falha mostra o fim do log sem a senha
    expect(semComentario).toMatch(/sed "s\/\$SENHA\/\*\*\*\/g;s\/\$SEGREDO_JWT\/\*\*\*\/g"/);
  });

  it("não dispara as rotinas agendadas, desde antes das migrações, e confere que desligou", () => {
    const desliga = semComentario.indexOf("ALTER SYSTEM SET cron.launch_active_jobs = off");
    expect(desliga).toBeGreaterThan(-1);
    const migracoes = semComentario.indexOf("ls supabase/migrations/*.sql 2>");
    expect(migracoes).toBeGreaterThan(-1);
    expect(desliga).toBeLessThan(migracoes);
    expect(semComentario).toMatch(/SHOW cron\.launch_active_jobs'\)" = "off"/);
    // as rotinas continuam cadastradas: nada de apagar nem desativar o que as provas conferem
    expect(semComentario).not.toMatch(/cron\.(unschedule|alter_job)|cron\.job\b.*(delete|update)/i);
  });

  it("não publica porta no host (o acesso é só por docker exec)", () => {
    expect(semComentario).not.toMatch(/(^|\s)(-p|--publish|-P|--publish-all)(\s|=)/m);
    expect(semComentario).not.toMatch(/0\.0\.0\.0/);
  });

  it("apaga o contêiner e a pasta temporária ao sair, inclusive quando algo falha", () => {
    expect(semComentario).toMatch(/trap limpar EXIT/);
    expect(semComentario).toMatch(/trap 'exit 130' HUP INT TERM/);
    expect(semComentario).toMatch(/docker rm -f -v "\$NOME"/);
    // a pasta temporária: vazia antes, mktemp depois, e só ela é apagada
    expect(semComentario).toMatch(/^TMP=""$/m);
    expect(semComentario).toMatch(/TMP=\$\(mktemp -d\)/);
    expect(semComentario).toMatch(/rm -rf "\$TMP"/);
    expect(semComentario).not.toMatch(/rm -rf "?\$\{?(TEMP|TMPDIR|HOME)/);
  });

  it("monta o banco como o CI: segredos no Vault, todas as migrações como postgres, marcas e semente", () => {
    for (const trecho of [
      "vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'CRON_SECRET')",
      "vault.create_secret('http://host.docker.internal:3100', 'BARBER_HOOK_BASE_URL')",
      "CREATE TABLE IF NOT EXISTS private.ambiente_local",
      "ALTER DATABASE postgres SET app.ambiente = 'local'",
    ]) {
      expect(acao, "a ação do CI").toContain(trecho);
      expect(roteiro, "o roteiro").toContain(trecho);
    }
    expect(semComentario).toMatch(
      /psql_pg\(\) \{ docker exec -i "\$NOME" psql -U postgres -d postgres/,
    );
    expect(semComentario).toMatch(/LC_ALL=C sort/);
    expect(semComentario).toContain("scripts/ci/semear-banco-descartavel.sql");
    // para no primeiro erro e confere a contagem, como o CI
    expect(semComentario).toMatch(/ON_ERROR_STOP=1/);
    expect(semComentario).toMatch(/\[ "\$N" -eq "\$TOTAL" \]/);
  });

  it("aplica as migrações num docker exec só, com um psql por arquivo e a contagem vinda de dentro", () => {
    const i = semComentario.indexOf('tar -cf - -T "$TMP/migracoes.txt" | docker exec -i "$NOME"');
    expect(i).toBeGreaterThan(0);
    const bloco = semComentario.slice(i, semComentario.indexOf('[ "$N" -eq "$TOTAL" ]'));
    expect(bloco.match(/docker exec/g)).toHaveLength(1);
    expect(bloco).toMatch(
      /while IFS= read -r f; do\n\s+psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < "\$f"/,
    );
    expect(bloco).toMatch(/LC_ALL=C sort/);
    // a falha de um arquivo encerra com o nome dele; a contagem não é presumida no host
    expect(bloco).toMatch(/FALHA: a migração \$f não aplicou"[\s\S]*?exit 2/);
    expect(bloco).toContain('echo "aplicadas=$n"');
    expect(bloco).toMatch(/N=\$\(sed -n [^\n]*aplicadas=[^\n]*"\$TMP\/saida\.txt"\)\nN=\$\{N:-0\}/);
  });

  it("reaproveita o test-db-local: aponta para o contêiner e não copia lista nem usuário", () => {
    expect(semComentario).toMatch(
      /BRIZU_DB_CONTAINER="\$NOME" BRIZU_ALVO_DESCARTAVEL=1 BRIZU_ENSAIO_TOKEN="\$TOKEN" BRIZU_SEM_SH="\$SEM_SH" node scripts\/test-db-local\.mjs/,
    );
    // nada de lista de arquivos, de usuário por arquivo, de PGOPTIONS ou de exclusão aqui
    expect(semComentario).not.toMatch(/tests\/sql\/[a-z]/);
    expect(semComentario).not.toMatch(/supabase\/verificacoes\/[a-z]/);
    expect(semComentario).not.toMatch(/PGOPTIONS|verificacao_local|supabase_admin\b.*\.sql/);
    expect(semComentario).not.toMatch(/JA_NO_CI|deploy-rotinas-agendadas/);
  });

  it("os .sh rodam no descartável: o nome do contêiner é configurável e o padrão não muda", () => {
    // o ensaio roda os .sh; só ENSAIO_SEM_SH=1 (emergência) os pula
    expect(semComentario).toMatch(/ENSAIO_SEM_SH/);
    expect(semComentario).not.toMatch(/BRIZU_SEM_SH=1 node/);
    // test-db-local repassa o alvo guardado aos .sh, numa variável só
    expect(testDbLocal).toMatch(/const CONTAINER = alvoDoBanco\(\);/);
    expect(testDbLocal).toMatch(/BRIZU_DB_CONTAINER: CONTAINER/);
    expect(testDbLocal).not.toMatch(/SUPABASE_DB_CONTAINER: CONTAINER/);
    expect(testDbLocal).not.toMatch(/CONTAINER_DOS_SH/);
    // cada .sh de tests/sql usa a variável, com o mesmo padrão de antes
    const shs = readdirSync(join(raiz, "tests/sql")).filter((f) => f.endsWith(".sh"));
    expect(shs.length).toBeGreaterThan(20);
    // a biblioteca dos .sh (trinco e vida da prova) também fala com o contêiner
    const arquivos = [...shs, ...readdirSync(join(raiz, "tests/sql/lib")).map((f) => `lib/${f}`)];
    expect(arquivos.some((f) => f.endsWith("limpeza-comum.inc"))).toBe(true);
    // o segurador da trava serve às duas famílias (os e2e herdam SUPABASE_DB_CONTAINER
    // do GITHUB_ENV): aceita uma ou outra e recusa as duas diferentes
    const trava = "scripts/db/segurar-trava-do-banco.sh";
    const fonteTrava = readFileSync(join(raiz, trava), "utf8");
    expect(fonteTrava).toMatch(
      /^DB=\$\{BRIZU_DB_CONTAINER:-\$\{SUPABASE_DB_CONTAINER:-brizu-supabase-db\}\}$/m,
    );
    expect(fonteTrava).toMatch(/apontam para contêineres diferentes/);
    // cada .sh de tests/sql que fala com o banco passa pela guarda do descartável;
    // a prova da própria guarda não fala com banco nenhum (usa um docker falso)
    const provaDaGuarda = "alvo-do-banco-recusas.sh";
    for (const f of shs.filter((s) => s !== provaDaGuarda)) {
      const t = readFileSync(join(raiz, "tests/sql", f), "utf8");
      // o caminho da guarda: pelo $0 (sem cd antes), pela raiz já calculada, ou
      // relativo à raiz depois do cd para ela
      expect(t, f).toMatch(
        /^\. ("\$\(dirname "\$0"\)\/\.\.\/\.\.\/scripts|"\$RAIZ\/scripts|scripts)\/db\/alvo-do-banco\.sh"?$/m,
      );
      expect(t, f).toMatch(
        /^(CT|DB)=\$\(alvo_do_banco\) \|\| exit 2\nexigir_descartavel "\$(CT|DB)"( com-token)?$/m,
      );
      expect(t, f).not.toMatch(/SUPABASE_DB_CONTAINER/);
    }
    const todos = [
      ...arquivos.filter((f) => f !== provaDaGuarda).map((f) => join("tests/sql", f)),
      trava,
    ];
    for (const f of todos) {
      const t = readFileSync(join(raiz, f), "utf8")
        .split(/\r?\n/)
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
      // quem cita o nome do contêiner usa a variável; a biblioteca pode só usá-la
      if (/brizu-supabase-db/.test(t)) expect(t, f).toMatch(/\$\{BRIZU_DB_CONTAINER:-/);
      const resto = t
        .replaceAll("${BRIZU_DB_CONTAINER:-${SUPABASE_DB_CONTAINER:-brizu-supabase-db}}", "")
        .replaceAll("${BRIZU_DB_CONTAINER:-brizu-supabase-db}", "")
        .replaceAll("${SUPABASE_DB_CONTAINER:-brizu-supabase-db}", "");
      expect(resto, f).not.toMatch(/brizu-supabase-db/);
    }
  });

  it("nenhum roteiro de scripts/db escreve brizu-supabase-db fixo fora do padrão da variável", () => {
    // exceções, cada uma com o motivo:
    // - ensaio-descartavel.sh: LÊ a imagem do banco local (docker inspect, só leitura) para
    //   criar o descartável; nunca grava no banco compartilhado
    const excecoes = new Set(["ensaio-descartavel.sh"]);
    const roteiros = readdirSync(join(raiz, "scripts/db")).filter((f) => f.endsWith(".sh"));
    expect(roteiros.length).toBeGreaterThan(1);
    for (const f of roteiros.filter((r) => !excecoes.has(r))) {
      const t = readFileSync(join(raiz, "scripts/db", f), "utf8")
        .split(/\r?\n/)
        .filter((l) => !/^\s*#/.test(l))
        .join("\n")
        .replaceAll("${BRIZU_DB_CONTAINER:-${SUPABASE_DB_CONTAINER:-brizu-supabase-db}}", "")
        .replaceAll("${BRIZU_DB_CONTAINER:-brizu-supabase-db}", "");
      expect(t, f).not.toMatch(/brizu-supabase-db/);
    }
  });

  it("BRIZU_SEM_SH segue como saída de emergência no test-db-local, com o motivo e sem contar como falha", () => {
    expect(testDbLocal).toMatch(/BRIZU_SEM_SH === "1"/);
    const i = testDbLocal.indexOf('arquivo.endsWith(".sh") && SEM_SH');
    expect(i).toBeGreaterThan(0);
    const trecho = testDbLocal.slice(i, i + 500);
    expect(trecho).toMatch(/PULA \$\{arquivo\}/);
    expect(trecho).toMatch(/continue;/);
    expect(trecho).not.toMatch(/resultados\.push/);
  });

  it("não está no SH_PERMITIDOS: é quem sobe o banco, não um roteiro que o test-db-local roda", () => {
    expect(SH_PERMITIDOS.has(ROTEIRO)).toBe(false);
    expect([...SH_PERMITIDOS.keys()].every((k) => k.startsWith("tests/sql/"))).toBe(true);
  });

  it("a senha do banco é sorteada e não aparece em argumento nem em log", () => {
    expect(semComentario).toMatch(/SENHA=\$\(head -c 24 \/dev\/urandom/);
    expect(semComentario).toMatch(/unset SENHA/);
    // nenhum echo imprime a senha (o sed do fim do log só a MASCARA)
    expect(semComentario).not.toMatch(/echo\s+"[^"]*\$(SENHA|SEGREDO_JWT)/);
  });

  it("test-db-local só roda os .sh com alvo autorizado como descartável (GitHub Actions, ou roteiro com contêiner sorteado)", () => {
    const runner = readFileSync(join(raiz, "scripts/test-db-local.mjs"), "utf8");
    // no CI, também a marca desta execução no próprio banco
    expect(runner).toMatch(
      /NO_CI_DO_GITHUB =\s+process\.env\.GITHUB_ACTIONS === "true" && process\.env\.RUNNER_ENVIRONMENT === "github-hosted"/,
    );
    // sem a marca, reprova (saída 2), não pula os .sh em silêncio
    expect(runner).toMatch(
      /if \(NO_CI_DO_GITHUB\) \{\s+const falta = semMarcaDoCi\(CONTAINER\);\s+if \(falta\) \{[\s\S]{0,240}process\.exit\(2\);/,
    );
    expect(runner).toMatch(/BRIZU_ALVO_DESCARTAVEL === "1"/);
    expect(runner).toMatch(/NOME_SORTEADO\.test\(CONTAINER\)/);
    expect(runner).toMatch(/rotuloDoEnsaio\(\) === process\.env\.BRIZU_ENSAIO_TOKEN/);
    expect(runner).toMatch(/\{\{index \.Config\.Labels "brizu\.ensaio"\}\}/);
    expect(semComentario).toMatch(/--label "brizu\.ensaio=\$TOKEN"/);
    expect(runner).toMatch(
      /NOME_SORTEADO = \/\^brizu-ensaio-\(\[a-z0-9\]\{1,16\}-\)\?\[0-9a-f\]\{12\}\$\//,
    );
    expect(runner).toMatch(/arquivo\.endsWith\("\.sh"\) && !ALVO_DESCARTAVEL/);
  });

  it("no CI, as provas de remoção conferem no banco a marca desta execução, não só as variáveis do runner", () => {
    // a action sorteia a marca (id e tentativa da execução e 16 bytes aleatórios),
    // grava no banco e a passa aos passos seguintes do job
    expect(acao).toMatch(
      /MARCA="\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}-\$\(openssl rand -hex 16\)"/,
    );
    expect(acao).toContain("ALTER DATABASE postgres SET app.ci_execucao = '$MARCA'");
    expect(acao).toContain('echo "BRIZU_CI_EXECUCAO=$MARCA" >> "$GITHUB_ENV"');
    // a guarda comum (o .sh e o .mjs) confere, no caminho do CI, a marca no próprio
    // banco, a tentativa só com dígitos e o formato desta execução
    const guardaSh = readFileSync(join(raiz, "scripts/db/alvo-do-banco.sh"), "utf8");
    const guardaMjs = readFileSync(join(raiz, "scripts/db/alvo-do-banco.mjs"), "utf8");
    for (const [nome, guarda] of [
      ["alvo-do-banco.sh", guardaSh],
      ["alvo-do-banco.mjs", guardaMjs],
    ]) {
      expect(guarda, nome).toContain("('app.ci_execucao=' || :'marca') = ANY (s.setconfig)");
      expect(guarda, nome).toContain("o banco não tem a marca desta execução do CI");
      expect(guarda, nome).toContain("CI sem GITHUB_RUN_ATTEMPT numérico");
    }
    expect(guardaSh).toMatch(
      /"\$\{GITHUB_ACTIONS:-\}" = "true" \] && \[ "\$\{RUNNER_ENVIRONMENT:-\}" = "github-hosted" \]; then\n\s+_exigir_marca_do_ci "\$1"/,
    );
    expect(guardaSh).toContain('-v marca="$BRIZU_CI_EXECUCAO"');
    expect(guardaSh).toMatch(/"\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}-\[0-9a-f\]\{32\}"/);
    expect(guardaMjs).toMatch(
      /const falta = semMarcaDoCi\(container, env\);\n\s+if \(falta\) motivo\(falta\);/,
    );
    // a marca é gravada em toda parte "banco" da action, também com "ate" (o job de
    // reversão), antes da semente (que só roda sem "ate")
    const passos = acao.split(/\n(?= {4}- name: )/);
    const marcaPasso = passos.find((p) => p.includes("app.ci_execucao = '$MARCA'")) ?? "";
    expect(marcaPasso).toMatch(/^\s+if: inputs\.parte == 'banco'\s*$/m);
    expect(acao.indexOf("app.ci_execucao = '$MARCA'")).toBeLessThan(
      acao.indexOf("name: Seed the minimal data"),
    );
    // cada chamador da guarda no CI roda, no seu job, depois da parte "banco" (a marca);
    // o banco-local (self-hosted) não entra no caminho do CI
    const ci = readFileSync(join(raiz, ".github/workflows/ci.yml"), "utf8");
    const jobs = ci.split(/\n(?= {2}[a-z0-9-]+:\n)/);
    const chamadores = [
      "npm run test:db-contracts",
      "npm run test:db-local",
      "sh scripts/cutover/conferir-acl-gerado.sh",
      "sh scripts/db/ensaio-reversao.sh brizu-supabase-db",
    ];
    const vistos = new Set<string>();
    for (const job of jobs) {
      const nome = job.trim().split(":")[0];
      for (const c of chamadores) {
        if (!job.includes(c)) continue;
        vistos.add(c);
        if (/runs-on: \[self-hosted/.test(job)) continue;
        expect(job.indexOf("parte: banco"), `${nome}: ${c}`).toBeGreaterThan(-1);
        expect(job.indexOf("parte: banco"), `${nome}: ${c}`).toBeLessThan(job.indexOf(c));
      }
    }
    expect([...vistos].sort()).toEqual([...chamadores].sort());
    // as provas de remoção usam a guarda comum, com o token obrigatório, sem cópia própria
    for (const prova of [
      "tests/sql/remover-homologacao-capturas.sh",
      "tests/sql/remover-homologacao-experiencia.sh",
    ]) {
      const sh = readFileSync(join(raiz, prova), "utf8");
      expect(sh, prova).toMatch(/^exigir_descartavel "\$CT" com-token$/m);
      expect(sh, prova).not.toContain("pg_db_role_setting");
    }
  });
});

describe("SMS sem código (GOTRUE_SMS_AUTOCONFIRM=true)", () => {
  // compose, .env.example, roteiros, workflows e documentos: tudo que o repositório tem, menos o que não é dele
  const FORA = new Set(["node_modules", ".git", "dist", ".output", ".vinxi", ".tanstack"]);
  const arquivos = (pasta: string): string[] =>
    readdirSync(join(raiz, pasta), { withFileTypes: true }).flatMap((e) => {
      const caminho = pasta ? `${pasta}/${e.name}` : e.name;
      if (e.isDirectory()) return FORA.has(e.name) ? [] : arquivos(caminho);
      // .env de verdade não é do repositório e não se abre aqui
      if (!e.isFile() || (e.name.startsWith(".env") && e.name !== ".env.example")) return [];
      return /\.(sh|mjs|cjs|js|ts|tsx|json|ya?ml|toml|md|sql|example|conf)$|^Dockerfile/.test(
        e.name,
      )
        ? [caminho]
        : [];
    });

  it("só o contêiner descartável liga; o outro arquivo apenas confere o ambiente local", () => {
    const todos = arquivos("");
    expect(todos).toContain(".env.example");
    const ligam = todos.filter((f) => {
      if (f === "tests/unit/ensaio-descartavel.test.ts") return false;
      const conteudo = readFileSync(join(raiz, f));
      // o nome exato primeiro, nos bytes: a expressão sobre o repositório inteiro é o que demora
      return (
        conteudo.includes("GOTRUE_SMS_AUTOCONFIRM") &&
        /GOTRUE_SMS_AUTOCONFIRM["']?\s*[=:]\s*["']?(true|1|t|yes)\b/i.test(conteudo.toString())
      );
    });
    expect(ligam.sort()).toEqual([ROTEIRO, "scripts/verificar-cadastro-gotrue.mjs"]);
    const conferencia = readFileSync(join(raiz, "scripts/verificar-cadastro-gotrue.mjs"), "utf8");
    expect(conferencia.match(/GOTRUE_SMS_AUTOCONFIRM=true/g)).toHaveLength(1);
    expect(conferencia).toContain('!env.includes("GOTRUE_SMS_AUTOCONFIRM=true")');
  });

  it("no roteiro, a linha está só no Auth da prova, que usa a rede do contêiner do ensaio", () => {
    expect(semComentario.match(/GOTRUE_SMS_AUTOCONFIRM/g)).toHaveLength(1);
    const inicio = semComentario.lastIndexOf(
      "docker run",
      semComentario.indexOf("GOTRUE_SMS_AUTOCONFIRM"),
    );
    expect(semComentario.slice(inicio).split("\n")[0]).toContain('--network "container:$NOME"');
  });
});

describe("semMarcaDoCi (a marca desta execução do CI, na guarda em Node)", () => {
  const marca = "123-2-0123456789abcdef0123456789abcdef";
  const env = {
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
    RUNNER_TEMP: raiz,
    BRIZU_CI_EXECUCAO: marca,
  };
  // o banco falso responde ao SELECT: "true" só quando recebe a marca que tem
  const banco = (temNoBanco: string | null) => {
    const chamadas: string[][] = [];
    const docker = (args: string[], entrada: string) => {
      chamadas.push(args);
      expect(entrada).toContain("pg_catalog.pg_db_role_setting");
      expect(entrada).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/i);
      const pedida = args.find((a) => a.startsWith("marca="));
      return {
        status: 0,
        stdout: temNoBanco && pedida === `marca=${temNoBanco}` ? "true\n" : "false\n",
      };
    };
    return { chamadas, docker };
  };

  it("aceita só com as variáveis desta execução e a mesma marca no banco", () => {
    const b = banco(marca);
    expect(semMarcaDoCi("brizu-supabase-db", env, b.docker)).toBeNull();
    expect(b.chamadas).toHaveLength(1);
    expect(b.chamadas[0].slice(0, 4)).toEqual(["exec", "-i", "brizu-supabase-db", "psql"]);
  });

  it("recusa a marca ausente ou outra no banco, depois de um SELECT só", () => {
    for (const temNoBanco of [null, "123-2-ffffffffffffffffffffffffffffffff"]) {
      const b = banco(temNoBanco);
      expect(semMarcaDoCi("brizu-supabase-db", env, b.docker)).toBe(
        "o banco não tem a marca desta execução do CI",
      );
      expect(b.chamadas).toHaveLength(1);
    }
    const falhou = () => ({ status: 1, stdout: "true\n" });
    expect(semMarcaDoCi("brizu-supabase-db", env, falhou)).toBe(
      "o banco não tem a marca desta execução do CI",
    );
  });

  it("recusa sem tocar o banco quando as variáveis não são desta execução", () => {
    const casos: [Record<string, string | undefined>, string][] = [
      [{ BRIZU_CI_EXECUCAO: undefined }, "BRIZU_CI_EXECUCAO não é a marca desta execução"],
      [
        { BRIZU_CI_EXECUCAO: "999-2-0123456789abcdef0123456789abcdef" },
        "BRIZU_CI_EXECUCAO não é a marca desta execução",
      ],
      [
        { BRIZU_CI_EXECUCAO: "123-1-0123456789abcdef0123456789abcdef" },
        "BRIZU_CI_EXECUCAO não é a marca desta execução",
      ],
      [{ GITHUB_RUN_ATTEMPT: ".*" }, "CI sem GITHUB_RUN_ATTEMPT numérico"],
      [{ GITHUB_RUN_ATTEMPT: "2\n.*" }, "CI sem GITHUB_RUN_ATTEMPT numérico"],
      [{ BRIZU_CI_EXECUCAO: `lixo\n${marca}` }, "BRIZU_CI_EXECUCAO não é a marca desta execução"],
      [{ GITHUB_RUN_ID: "[0-9]*" }, "CI sem GITHUB_RUN_ID numérico"],
      [{ RUNNER_TEMP: join(raiz, "nao-existe") }, "CI sem RUNNER_TEMP"],
      // um arquivo não serve: tem de ser pasta, como no .sh ([ -d ])
      [{ RUNNER_TEMP: join(raiz, "package.json") }, "CI sem RUNNER_TEMP"],
      // um caminho que passa por um arquivo (ENOTDIR): recusa, sem quebrar
      [{ RUNNER_TEMP: join(raiz, "package.json", "x") }, "CI sem RUNNER_TEMP"],
    ];
    for (const [troca, motivo] of casos) {
      const b = banco(marca);
      expect(semMarcaDoCi("brizu-supabase-db", { ...env, ...troca }, b.docker)).toBe(motivo);
      expect(b.chamadas).toHaveLength(0);
    }
  });
});
