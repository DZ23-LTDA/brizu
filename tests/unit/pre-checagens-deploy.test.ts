/**
 * As pré-checagens do deploy (scripts/deploy/pre-checagens.sql) rodam na
 * produção antes das migrações e não podem gravar nada. Este teste garante:
 *  - que o arquivo é só leitura (nenhuma palavra de DDL/DML fora de
 *    comentário) e roda numa transação READ ONLY aberta na primeira instrução
 *    e desfeita na última, sem marcar a sessão (PLANO-BRIZU R17.1);
 *  - que a lista de rotinas pg_cron (nome, horário e MD5 do comando) é a MESMA
 *    da trava supabase/verificacoes/deploy-rotinas-agendadas.sql, para as duas
 *    não divergirem quando uma rotina mudar;
 *  - que o passo do R2 marca como "fica pendente" o mesmo Pix que a 001400
 *    mantém (o mesmo critério do pre-voo-migracoes.sql);
 *  - que o roteiro de deploy cita o arquivo.
 * A execução de verdade (sem erro, sem escrita, transação que recusa escrita,
 * sessão livre depois) é
 * provada no banco migrado por tests/sql/pre-checagens-somente-leitura.sh, que
 * roda na suíte de banco (npm run test:db-local).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const ler = (...p: string[]) => readFileSync(join(raiz, ...p), "utf8");
const preChecagens = ler("scripts", "deploy", "pre-checagens.sql");
const trava = ler("supabase", "verificacoes", "deploy-rotinas-agendadas.sql");
const roteiro = ler("docs", "deploy", "roteiro-de-deploy.md");

const semComentarios = (sql: string) => sql.replace(/--.*$/gm, "");

const rotinas = (sql: string) =>
  [...sql.matchAll(/\('([a-z0-9-]+)', '([^']+)', '([0-9a-f]{32})'\)/g)]
    .map((m) => `${m[1]} | ${m[2]} | ${m[3]}`)
    .sort();

describe("pré-checagens do deploy", () => {
  it("é só leitura: nenhuma palavra de DDL/DML fora de comentário", () => {
    const proibidas =
      /\b(insert|update|delete|truncate|create|alter|drop|grant|revoke|merge|copy|call|do|vacuum|refresh|comment|lock|begin|commit|rollback|reindex|cluster|security|set|reset|discard)\b/gi;
    const codigo = semComentarios(preChecagens)
      // as duas únicas instruções que não são SELECT/WITH: abrem e desfazem a
      // transação somente leitura
      .replace("BEGIN TRANSACTION READ ONLY;", "")
      .replace(/ROLLBACK;\s*$/, "")
      // a lista das rotinas é só texto comparado: o nome de uma delas pode ter "do"
      .replace(/\('[a-z0-9-]+', '[^']+', '[0-9a-f]{32}'\)/g, "");
    expect([...codigo.matchAll(proibidas)].map((m) => m[0])).toEqual([]);
  });

  it("roda numa transação READ ONLY desfeita no fim, sem marcar a sessão (R17.1)", () => {
    const instrucoes = semComentarios(preChecagens)
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    expect(instrucoes[0]).toBe("BEGIN TRANSACTION READ ONLY");
    expect(instrucoes.at(-1)).toBe("ROLLBACK");
    // o penúltimo resultado prova que nada foi gravado
    expect(instrucoes.at(-2)).toBe("select txid_current_if_assigned() is null as nada_gravado");
    expect(preChecagens).not.toMatch(/SESSION CHARACTERISTICS/i);
  });

  it("confere as mesmas rotinas pg_cron que a trava do deploy (nome, horário e MD5)", () => {
    const naTrava = rotinas(trava);
    expect(naTrava.length).toBeGreaterThanOrEqual(10);
    expect(rotinas(preChecagens)).toEqual(naTrava);
  });

  it("confere a chave que cifra os tokens sem mostrar o valor", () => {
    const inicio = preChecagens.indexOf("-- 9b)");
    const fim = preChecagens.indexOf("-- 10)");
    expect(inicio).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(inicio);
    const passo = preChecagens.slice(inicio, fim);
    expect(passo).toContain("d.name = 'QUEST_TOKEN_ENCRYPTION_KEY'");
    expect(passo).toContain("as valores_cifrados");
    expect(passo).toContain("count(distinct d.decrypted_secret) as distintas");
    // o valor entra só nas comparações da situação: nunca é coluna da resposta
    expect(passo).not.toMatch(/^\s*c\.valor\s*(,|as\b)/m);
    expect(passo).not.toMatch(/select\s+c\.valor/i);
  });

  it("valida os segredos do Vault com as mesmas regras da trava", () => {
    // as três regras de BARBER_HOOK_BASE_URL e as duas de CRON_SECRET, com o
    // valor da trava (v_base_url / v_cron_secret) trocado pelo da pré-checagem
    const regras = [
      /v_base_url !~ ('\^https:[^']+')/,
      /(OR coalesce\(substring\(v_base_url FROM '[^']+'\)::int BETWEEN 1 AND 65535, true\) IS NOT TRUE)/,
      /(OR length\(substring\(v_base_url FROM '[^']+'\)\) > 253)/,
      /(v_cron_secret <> btrim\(v_cron_secret, E'[^']+'\) OR v_cron_secret ~ '\\s')/,
      /(length\(v_cron_secret\) < 32)/,
    ];
    for (const regra of regras) {
      const trecho = regra.exec(trava)?.[1];
      expect(trecho, `regra ${regra} não encontrada na trava`).toBeTruthy();
      const naPreChecagem = trecho!
        .replaceAll("v_base_url", "s.valor")
        .replaceAll("v_cron_secret", "s.valor");
      expect(preChecagens).toContain(naPreChecagem);
    }
  });

  it("marca como 'fica pendente' o mesmo Pix que a 001400 mantém", () => {
    // o critério da migração (fica o mais novo) e o da pré-checagem são o mesmo
    const pasta = join(raiz, "supabase", "migrations");
    const arquivo = readdirSync(pasta).find((f) => f.startsWith("20261124001400_"))!;
    const migracao = readFileSync(join(pasta, arquivo), "utf8");
    expect(migracao).toMatch(/PARTITION BY shop_id ORDER BY created_at DESC, id DESC/i);
    expect(migracao).toMatch(/WHERE c\.id = o\.id AND o\.n > 1/);
    expect(preChecagens).toMatch(
      /partition by p\.shop_id order by p\.created_at desc, p\.id desc\) = 1\s+as fica_pendente/i,
    );
  });

  it("conta o dado da Woovi com o mesmo critério da 001600", () => {
    const pasta = join(raiz, "supabase", "migrations");
    const arquivo = readdirSync(pasta).find((f) => f.startsWith("20261124001600_"))!;
    const migracao = readFileSync(join(pasta, arquivo), "utf8");
    // na migração, as quatro colunas e o status (nulo conta como dado)
    for (const col of ["woovi_subaccount_id", "woovi_pix_key_encrypted", "woovi_pix_key_last4"]) {
      expect(migracao).toMatch(new RegExp(`${col} IS NOT NULL`, "i"));
      expect(preChecagens).toContain(`to_jsonb(t) ->> '${col}' is not null`);
    }
    expect(migracao).toMatch(/woovi_status IS DISTINCT FROM 'NOT_CONFIGURED'/);
    expect(preChecagens).toContain(
      "to_jsonb(t) ->> 'woovi_status' is distinct from 'NOT_CONFIGURED'",
    );
  });

  it("é citado no roteiro de deploy", () => {
    expect(roteiro).toContain("scripts/deploy/pre-checagens.sql");
    expect(roteiro).toContain("docs/deploy/pre-voo-migracoes.sql");
    expect(roteiro).toContain("supabase/verificacoes/deploy-rotinas-agendadas.sql");
  });
});
