import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Coluna que o código pede num `.select()` e o banco não tem derruba a consulta
 * inteira com 400 (42703) — e quase sempre em silêncio, porque o resultado cai
 * num `?? []` e vira lista vazia.
 *
 * Já custou caro neste produto (2026-08-29):
 *  - marketplace_shops.description: a página pública /agendar/$slug do Beleza
 *    exibia "Agendamento Indisponível" para TODOS os salões. Nenhum cliente
 *    conseguia agendar.
 *  - appointments.price_cents / clients.last_visit_at /
 *    barber_no_show_events.charge_amount_cents: as três consultas que montam o
 *    contexto da Sofia falhavam, e a IA aconselhava o dono sobre uma barbearia
 *    de zeros — 0 agendamentos, 0 receita, 100% de comparecimento.
 *  - appointments.client_name / start_at: a busca global nunca achou um
 *    agendamento.
 *  - professionals.role / commission_rate: a ferramenta da Sofia sempre
 *    respondia 0 profissionais.
 *  - whatsapp_message_logs.status: o painel da plataforma mostrava 0 falhas de
 *    WhatsApp para toda loja, sempre.
 *
 * `db-columns.json` é o retrato do information_schema em produção. Ao alterar o
 * schema, atualize o retrato junto com a migration.
 */
const SCHEMA: Record<string, string[]> = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "db-columns.json"), "utf8"),
);

function arquivosFonte(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) arquivosFonte(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\./.test(entry) && entry !== "types.ts")
      out.push(full);
  }
  return out;
}

const FROM = /\.from\(\s*"([a-z0-9_]+)"/g;
const SEL = /\.select\(\s*"([^"]*)"/;

function colunasPedidas(spec: string): string[] {
  // embed do PostgREST — clients(name,phone) — não é coluna desta tabela.
  const semEmbed = spec.replace(/[a-z0-9_]+\s*\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "");
  return semEmbed
    .split(",")
    .map((t) => (t.trim().split("->")[0] ?? "").trim())
    .filter(
      (t) => t && t !== "*" && !t.includes(":") && !t.includes("!") && /^[a-z0-9_]+$/.test(t),
    );
}

describe("toda coluna pedida em .select() existe no banco", () => {
  const ausentes: string[] = [];
  let conferidas = 0;

  for (const file of arquivosFonte(resolve(process.cwd(), "src"))) {
    const linhas = readFileSync(file, "utf8").split("\n");
    linhas.forEach((linha, i) => {
      FROM.lastIndex = 0;
      const m = FROM.exec(linha);
      if (!m) return;
      const tabela = m[1] ?? "";
      const doBanco = SCHEMA[tabela];
      if (!doBanco) return;
      let janela = linhas.slice(i, i + 12).join("\n");
      // a janela termina no PRÓXIMO .from(: sem isso o select de outra tabela
      // seria atribuído a esta.
      const depois = janela.indexOf(m[0]) + m[0].length;
      FROM.lastIndex = depois;
      const prox = FROM.exec(janela);
      if (prox) janela = janela.slice(0, prox.index);
      const sm = SEL.exec(janela);
      if (!sm) return;
      for (const col of colunasPedidas(sm[1] ?? "")) {
        conferidas++;
        if (!doBanco.includes(col)) {
          ausentes.push(`${tabela}.${col} <- ${file.split("/src/")[1] ?? file}:${i + 1}`);
        }
      }
    });
  }

  it("conferiu colunas de verdade (senão o teste é vazio)", () => {
    expect(conferidas).toBeGreaterThan(100);
  });

  it("nenhuma coluna pedida está ausente do banco", () => {
    expect([...new Set(ausentes)].sort()).toEqual([]);
  });
});
