/**
 * O pré-voo do deploy (docs/deploy/pre-voo-migracoes.sql) compara uma lista
 * fixa de versões com o histórico do banco. Este teste garante que a lista não
 * fica para trás: toda migração do repositório a partir de 20261124001400 tem
 * de estar nela, e nada fora do repositório pode estar. Garante também que o
 * passo 1 marca como "fica pendente" o mesmo Pix que a 001400 mantém, e que o
 * passo 8 conta pela regra da forma canônica do REPOSITÓRIO: ele roda antes das
 * migrações, então copia (em SQL puro, sem regex solta) os corpos da última
 * migração que define a canônica; mudar a canônica sem o passo 8 quebra aqui.
 * As contagens contra as funções do banco ficam em tests/sql/pre-voo-passo-8.sh.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const preVoo = readFileSync(join(raiz, "docs", "deploy", "pre-voo-migracoes.sql"), "utf8");
const pastaMigracoes = join(raiz, "supabase", "migrations");

describe("pré-voo do deploy", () => {
  it("lista exatamente as migrações do repositório a partir de 001400", () => {
    const doRepositorio = readdirSync(pastaMigracoes)
      .map((f) => f.split("_")[0]!)
      .filter((v) => /^\d{14}$/.test(v) && v >= "20261124001400")
      .sort();

    const bloco = /esperadas\(versao\) as \(\s*values([\s\S]*?)\),\s*tem_historico/.exec(
      preVoo,
    )?.[1];
    expect(bloco, "lista 'esperadas' não encontrada no pré-voo").toBeTruthy();
    const noPreVoo = [...bloco!.matchAll(/'(\d{14})'/g)].map((m) => m[1]!).sort();

    expect(noPreVoo).toEqual(doRepositorio);
  });

  describe("passo 8: a forma canônica do repositório", () => {
    const semComentario = (sql: string) =>
      sql
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    // o corpo da função na ÚLTIMA migração que a define (ordem dos arquivos)
    const corpoDaUltima = (funcao: string) => {
      const marca = `CREATE OR REPLACE FUNCTION private.${funcao}(_fone text)`;
      const arquivo = readdirSync(pastaMigracoes)
        .filter((f) => /^\d{14}_.*\.sql$/.test(f))
        .sort()
        .filter((f) => readFileSync(join(pastaMigracoes, f), "utf8").includes(marca))
        .pop();
      expect(arquivo, `nenhuma migração define ${funcao}`).toBeTruthy();
      const sql = readFileSync(join(pastaMigracoes, arquivo!), "utf8");
      const depois = sql.slice(sql.lastIndexOf(marca));
      const corpo = /AS \$\$([\s\S]*?)\$\$;/.exec(depois)?.[1];
      expect(corpo, `corpo de ${funcao} não encontrado em ${arquivo}`).toBeTruthy();
      return semComentario(corpo!);
    };
    // do cabeçalho "-- 8)" até o cabeçalho do passo seguinte, qualquer número
    const passo8 = semComentario(/^-- 8\) [\s\S]*?(?=^-- \d+[a-z]*\) )/m.exec(preVoo)?.[0] ?? "");
    const canonica = corpoDaUltima("brizu_cadastro_fone_nacional").replaceAll("_fone", "c.phone");
    const valido = corpoDaUltima("brizu_fone_nacional_valido")
      .replaceAll("private.brizu_cadastro_fone_nacional(_fone)", "n.nac")
      .replaceAll("_fone", "c.phone");
    const estrangeiro = /NOT \((.*)\)$/.exec(valido)?.[1] ?? "";

    it("o passo existe e as cópias foram achadas", () => {
      expect(passo8).toContain("from public.clients c");
      expect(estrangeiro).toContain("LIKE '+%'");
    });

    it("copia literalmente o corpo da canônica e o do telefone válido", () => {
      expect(passo8).toContain(canonica);
      expect(passo8).toContain(valido);
      expect(passo8).toContain(`SELECT ${estrangeiro} ) as e(estrangeiro)`);
    });

    it("não tem regex solta fora das cópias", () => {
      const resto = passo8.replace(valido, "").replace(canonica, "").replace(estrangeiro, "");
      expect(resto).not.toMatch(/regexp_replace|substr\(| !?~ '/);
    });
  });

  it("marca como 'fica pendente' o mesmo Pix que a 001400 mantém (o mais novo)", () => {
    const arquivo = readdirSync(pastaMigracoes).find((f) => f.startsWith("20261124001400_"))!;
    const migracao = readFileSync(join(pastaMigracoes, arquivo), "utf8");
    const criterio = /PARTITION BY shop_id ORDER BY created_at DESC, id DESC/i;
    expect(migracao).toMatch(criterio);
    expect(migracao).toMatch(/WHERE c\.id = o\.id AND o\.n > 1/);
    expect(preVoo).toMatch(
      /partition by p\.shop_id order by p\.created_at desc, p\.id desc\) = 1\s+as fica_pendente/i,
    );
  });

  it("passo 31b: o portão que reprova usa o MESMO predicado em minutos da migração 3035 e termina com RAISE EXCEPTION", () => {
    const portao = /DO \$portao31b\$([\s\S]*?)\$portao31b\$;/.exec(preVoo)?.[1] ?? "";
    expect(portao).toContain("RAISE EXCEPTION 'REPROVADO (passo 31b)");
    expect(portao).toContain("RAISE NOTICE 'APROVADO (passo 31b)");
    const migracao = readFileSync(
      join(pastaMigracoes, "20261124003035_brizu_duracao_zero_no_motor.sql"),
      "utf8",
    );
    const minutos = (sql: string, tabela: string) =>
      sql.includes(
        `floor(extract(epoch FROM ${tabela}.closes_at) / 60) = floor(extract(epoch FROM ${tabela}.opens_at) / 60)`,
      ) && sql.includes(`floor(extract(epoch FROM ${tabela}.closes_at) / 60) <> 0`);
    expect(minutos(portao, "bh")).toBe(true);
    expect(minutos(migracao, "h")).toBe(true);
  });

  it("a própria 3035 PARA se houver linha de duração zero, com o mesmo predicado em minutos do passo 31b", () => {
    const migracao = readFileSync(
      join(pastaMigracoes, "20261124003035_brizu_duracao_zero_no_motor.sql"),
      "utf8",
    );
    const guarda = /DO \$guarda\$([\s\S]*?)\$guarda\$;/.exec(migracao)?.[1] ?? "";
    expect(guarda).toContain("RAISE EXCEPTION 'business_hours:");
    expect(guarda).toContain(
      "floor(extract(epoch FROM bh.closes_at) / 60) = floor(extract(epoch FROM bh.opens_at) / 60)",
    );
    expect(guarda).toContain("floor(extract(epoch FROM bh.closes_at) / 60) <> 0");
  });

  it("passo 34: reprova se um job do pg_cron mencionar função removida pela 3050, pela 3070 ou pela 3090 e é só leitura", () => {
    const portao = /DO \$portao34\$([\s\S]*?)\$portao34\$;/.exec(preVoo)?.[1] ?? "";
    expect(portao).toContain("RAISE EXCEPTION 'REPROVADO (passo 34)");
    expect(portao).toContain("RAISE NOTICE 'APROVADO (passo 34)");
    expect(portao).toContain("to_regclass('cron.job')");
    // read_beauty_onboarding_schedule também cobre a _v2 (substring)
    for (const nome of [
      "sync_beauty_onboarding_schedule",
      "read_beauty_onboarding_schedule",
      "read_beauty_onboarding_services",
      "read_beauty_onboarding_team",
      "sync_beauty_onboarding_services",
      "sync_beauty_onboarding_team",
    ]) {
      expect(portao).toContain(nome);
    }
    expect(portao).not.toMatch(/\b(delete|update|insert|drop)\b/i);
  });

  it("a 3070 também PARA se um job do pg_cron mencionar uma das três funções", () => {
    const migracao = readFileSync(
      join(pastaMigracoes, "20261124003070_brizu_remove_onboarding_sem_chamador.sql"),
      "utf8",
    );
    expect(migracao).toContain("to_regclass('cron.job')");
    expect(migracao).toContain("cron.job");
    expect(migracao).toContain("job(s) do pg_cron ainda as mencionam");
  });

  it("a 3090 também PARA se um job do pg_cron mencionar uma das três leituras, sem diferenciar maiúsculas", () => {
    const migracao = readFileSync(
      join(pastaMigracoes, "20261124003090_brizu_remove_leituras_onboarding_sem_chamador.sql"),
      "utf8",
    );
    expect(migracao).toContain("to_regclass('cron.job')");
    expect(migracao).toContain("job(s) do pg_cron ainda as mencionam");
    expect(migracao.match(/~\* '\(read_beauty_onboarding_schedule\|/g)).toHaveLength(2);
    // as três saem da busca pelo OID da assinatura exata, não pelo nome
    expect(migracao).toContain("'public.read_beauty_onboarding_team(uuid)'::regprocedure");
    expect(migracao).not.toMatch(/p\.proname\s+NOT IN/);
  });

  it("o portão da fila de eventos (passo 95) reprova exatamente as linhas que o item 1.95 marca", () => {
    const limpo = (t: string) => t.replace(/\s+/g, " ");
    const doPortao = limpo(preVoo.split("$portao95$")[1] ?? "");
    const roteiro = readFileSync("docs/deploy/roteiro-de-deploy.md", "utf8");
    const item = limpo(roteiro.split("### 1.95 ")[1]?.split("\n---")[0] ?? "");
    const presas =
      "WHERE status = 'PROCESSING' AND delivery_started_at IS NULL AND event_type <> 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'";
    expect(doPortao).toContain(presas);
    expect(item).toContain(presas);
    expect(doPortao).toContain("RAISE EXCEPTION 'REPROVADO (passo 95)");
    expect(doPortao).not.toMatch(/\b(delete|update|insert|drop)\b(?! do item)/i);
    // a etapa que sobe o servidor cobra o portão
    expect(roteiro.split("## Etapa 5 ")[1]?.slice(0, 400)).toContain("passo 95");
  });

  it("o passo 288b procura tudo o que a 003731 e a 003732 retiram, sem escrever nada", () => {
    const migracoes = readdirSync(pastaMigracoes)
      .filter((f) => /^2026112400373[12]_/.test(f))
      .map((f) => readFileSync(join(pastaMigracoes, f), "utf8"))
      .join("\n");
    const passo = preVoo.split("\n-- 288b) ")[1]?.replace(/--.*$/gm, "") ?? "";
    const nomes = /'\\m\(([a-z0-9_|]+)\)\\M'/.exec(passo)?.[1]?.split("|") ?? [];
    const funcoes = [...migracoes.matchAll(/^DROP FUNCTION (\w+)\.(\w+)(\(.*\));/gm)];
    const relacoes = [...migracoes.matchAll(/^DROP (?:VIEW|TABLE) public\.(\w+);/gm)];
    const gatilhos = [...migracoes.matchAll(/^DROP TRIGGER (\w+) ON ([\w.]+);/gm)];
    const colunas = [...migracoes.matchAll(/DROP COLUMN (\w+);/g)];

    expect([funcoes.length, relacoes.length, gatilhos.length, colunas.length]).toEqual([
      21, 7, 17, 1,
    ]);
    // nada é apagado por forma que as quatro buscas acima não enxergam
    expect(migracoes.match(/^(DROP|ALTER TABLE .* DROP) /gm)).toHaveLength(46);
    for (const [, esquema, nome, args] of funcoes) {
      expect(passo).toContain(`'${esquema}.${nome}${args}'`);
      expect(nomes).toContain(nome);
    }
    for (const [, nome] of [...relacoes, ...colunas]) expect(nomes).toContain(nome);
    for (const [, nome, tabela] of gatilhos) expect(passo).toContain(`('${tabela}', '${nome}')`);
    expect(passo).toContain("pg_proc");
    expect(passo).toContain("pg_policies");
    expect(passo).toContain("pg_trigger");
    expect(passo).not.toMatch(/\b(insert into|update |delete from|drop |alter |create )/i);
  });
});
