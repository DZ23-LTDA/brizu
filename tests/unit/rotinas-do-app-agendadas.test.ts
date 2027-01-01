/**
 * R45: as rotinas do app agendadas pela migração 20261124002850.
 *
 * Amarra quatro lugares que precisam andar juntos:
 *  - a migração (nome, horário e rota de cada rotina);
 *  - a trava do deploy (supabase/verificacoes/deploy-rotinas-agendadas.sql),
 *    com o MD5 do comando; o passo 10 das pré-checagens é conferido contra a
 *    trava em tests/unit/pre-checagens-deploy.test.ts;
 *  - o teste de banco tests/sql/rotinas-do-app.sql, que agenda de verdade e
 *    confere o MD5 do comando gravado;
 *  - as rotas: todas exigem o CRON_SECRET no cabeçalho x-cron-secret, o que a
 *    rotina manda. blog-cron e platform-cleanup não leem mais segredo próprio.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const ler = (...p: string[]) => readFileSync(join(raiz, ...p), "utf8");

const migracao = ler("supabase", "migrations", "20261124002850_brizu_rotinas_do_app_agendadas.sql");
const trava = ler("supabase", "verificacoes", "deploy-rotinas-agendadas.sql");
const testeSql = ler("tests", "sql", "rotinas-do-app.sql");

const rotinas = [
  ...migracao.matchAll(
    /private\.brizu_agendar_rotina_do_app\('([a-z0-9-]+)', '([^']+)', '([a-z0-9-]+)'\)/g,
  ),
].map((m) => ({ nome: m[1], agenda: m[2], rota: m[3] }));

const md5Em = (sql: string, nome: string, agenda: string) =>
  new RegExp(`\\('${nome}', '${agenda.replace(/[*]/g, "\\*")}', '([0-9a-f]{32})'\\)`).exec(
    sql,
  )?.[1];

describe("rotinas do app (R45)", () => {
  it("agenda as nove rotas, cada uma uma vez", () => {
    expect(rotinas.map((r) => r.rota).sort()).toEqual(
      [
        "barber-reminders",
        "blog-cron",
        "platform-cleanup",
        "review-requests",
        "sofia-auto-insights",
        "sofia-content",
        "sofia-outbox",
        "sofia-return-drift-alerts",
        "sofia-return-drift-backtest",
      ].sort(),
    );
    expect(new Set(rotinas.map((r) => r.nome)).size).toBe(rotinas.length);
  });

  it("a fila das respostas da Sofia roda a cada minuto", () => {
    expect(rotinas.find((r) => r.rota === "sofia-outbox")?.agenda).toBe("* * * * *");
  });

  it("a trava e o teste de banco têm o MESMO MD5 de cada rotina", () => {
    for (const r of rotinas) {
      const naTrava = md5Em(trava, r.nome, r.agenda);
      expect(naTrava, `${r.nome} fora da trava`).toBeTruthy();
      expect(md5Em(testeSql, r.nome, r.agenda), `${r.nome} no teste de banco`).toBe(naTrava);
    }
  });

  it("cada rota exige o CRON_SECRET no cabeçalho x-cron-secret", () => {
    for (const r of rotinas) {
      const rota = ler("src", "routes", "api", "public", "hooks", `${r.rota}.ts`);
      expect(rota, r.rota).toMatch(
        /conferirSegredoDoPedido\(\s*request,\s*"x-cron-secret",\s*lerAmbiente\("CRON_SECRET"\)/,
      );
    }
  });

  it("os segredos próprios do blog e da faxina saíram do app", () => {
    for (const arquivo of [
      ["src", "lib", "config", "ambiente.server.ts"],
      ["src", "routes", "api", "public", "hooks", "blog-cron.ts"],
      ["src", "routes", "api", "public", "hooks", "platform-cleanup.ts"],
      [".env.example"],
    ]) {
      expect(ler(...arquivo)).not.toMatch(/BLOG_CRON_SECRET|PLATFORM_CLEANUP_SECRET/);
    }
    expect(existsSync(join(raiz, "docs", "deploy", "platform_cleanup_job.sql"))).toBe(false);
  });

  it("a retenção do bucket de mídia continua fora (decisão de LGPD pendente)", () => {
    expect(migracao).not.toMatch(/whatsapp-media-retention/);
  });
});
