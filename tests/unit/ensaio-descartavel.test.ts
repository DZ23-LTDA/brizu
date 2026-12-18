// O roteiro único do ensaio no banco descartável (scripts/db/ensaio-descartavel.sh):
// o mesmo método para toda sessão. Estes testes leem o roteiro e travam as regras
// que o fazem confiável: imagem local sem baixar nada, banco criado do zero como o
// CI, migrações como o dono postgres, nenhuma lista copiada do test-db-local, nenhuma
// porta no host e o contêiner apagado mesmo quando falha.
import { readFileSync } from "node:fs";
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
    expect(semComentario).toMatch(/NOME="brizu-ensaio-\$\(head -c 6 \/dev\/urandom/);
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
      /BRIZU_DB_CONTAINER="\$NOME" BRIZU_SEM_SH=1 node scripts\/test-db-local\.mjs/,
    );
    // nada de lista de arquivos, de usuário por arquivo, de PGOPTIONS ou de exclusão aqui
    expect(semComentario).not.toMatch(/tests\/sql\/[a-z]/);
    expect(semComentario).not.toMatch(/supabase\/verificacoes\/[a-z]/);
    expect(semComentario).not.toMatch(/PGOPTIONS|verificacao_local|supabase_admin\b.*\.sql/);
    expect(semComentario).not.toMatch(/JA_NO_CI|deploy-rotinas-agendadas/);
  });

  it("o test-db-local pula os .sh no modo descartável, com o motivo, sem contar como falha", () => {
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
});
