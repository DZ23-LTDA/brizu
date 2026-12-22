// O roteiro único do ensaio no banco descartável (scripts/db/ensaio-descartavel.sh):
// o mesmo método para toda sessão. Estes testes leem o roteiro e travam as regras
// que o fazem confiável: imagem local sem baixar nada, banco criado do zero como o
// CI, migrações como o dono postgres, nenhuma lista copiada do test-db-local, nenhuma
// porta no host e o contêiner apagado mesmo quando falha.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

  it("não publica porta no host (o acesso é só por docker exec)", () => {
    expect(semComentario).not.toMatch(/(^|\s)(-p|--publish|-P|--publish-all)(\s|=)/m);
    expect(semComentario).not.toMatch(/0\.0\.0\.0/);
  });

  it("apaga o contêiner e a pasta temporária ao sair, inclusive quando algo falha", () => {
    expect(semComentario).toMatch(/trap limpar EXIT/);
    expect(semComentario).toMatch(/trap 'exit 130' INT TERM/);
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
        /^(CT|DB)=\$\(alvo_do_banco\) \|\| exit 2\nexigir_descartavel "\$(CT|DB)"$/m,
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
    expect(runner).toMatch(
      /process\.env\.GITHUB_ACTIONS === "true" && process\.env\.RUNNER_ENVIRONMENT === "github-hosted"/,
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
    for (const prova of [
      "tests/sql/remover-homologacao-capturas.sh",
      "tests/sql/remover-homologacao-experiencia.sh",
    ]) {
      const sh = readFileSync(join(raiz, prova), "utf8");
      expect(sh, prova).toContain("('app.ci_execucao=' || :'marca') = ANY (s.setconfig)");
      expect(sh, prova).toContain('-v marca="$BRIZU_CI_EXECUCAO"');
      expect(sh, prova).toContain(
        `echo "\${GITHUB_RUN_ATTEMPT:-}" | grep -Eq '^[0-9]+$' || return 1`,
      );
      expect(sh, prova).toMatch(/\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT:-x\}-\[0-9a-f\]\{32\}/);
    }
  });
});
