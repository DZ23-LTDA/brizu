import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

function arquivosTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(process.cwd(), dir))) {
    const rel = join(dir, entry);
    if (statSync(resolve(process.cwd(), rel)).isDirectory()) out.push(...arquivosTs(rel));
    else if (/\.tsx?$/.test(rel) && !/\.test\.tsx?$/.test(rel) && !/types\.ts$/.test(rel)) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Tabelas onde uma escrita perdida vira dinheiro que não bate, agendamento
 * fantasma ou evento de provedor que morre. O supabase-js NÃO lança nesses
 * casos: devolve `{error}`. Onde ninguém lê, a operação "dá certo" sem ter
 * gravado — foi assim que fechar comanda em dinheiro falhou por semanas.
 */
const RISCO = [
  "comandas",
  "comanda_items",
  "finance_entries",
  "customer_payments",
  "tenant_payment_accounts",
  "payment_refunds",
  "coupon_redemptions",
  "coupons",
  "idempotency_keys",
  "payment_provider_events",
  "stripe_subscriptions",
  "pix_charges",
  "loyalty_transactions",
];

describe("IGNORED_DB_WRITE_ERRORS=0 em tabelas de risco", () => {
  it("toda escrita nessas tabelas inspeciona o erro", () => {
    const infratores: string[] = [];
    for (const arquivo of arquivosTs("src")) {
      const linhas = read(arquivo).split("\n");
      linhas.forEach((linha, i) => {
        const m = /\.from\(\s*["`](\w+)["`]/.exec(linha);
        if (!m || !RISCO.includes(m[1] ?? "")) return;
        // sobe até o início da statement e para no PRÓXIMO .from(): sem esse
        // limite, um `.select()` seguido de um insert virava falso positivo.
        let ini = i;
        while (ini > 0 && !/\b(await|const|return)\b/.test(linhas[ini] ?? "")) ini -= 1;
        let fim = i + 22;
        for (let k = i + 1; k < Math.min(linhas.length, i + 22); k += 1) {
          if (/\.from\(\s*["`]/.test(linhas[k] ?? "")) {
            fim = k;
            break;
          }
        }
        const stmt = linhas.slice(ini, fim).join("\n");
        if (!/\.(insert|update|upsert|delete)\(/.test(stmt)) return;
        if (!/\berror\b/.test(stmt)) infratores.push(`${arquivo}:${ini + 1} -> ${m[1]}`);
      });
    }
    expect(infratores, `escritas sem checagem:\n  ${infratores.join("\n  ")}`).toEqual([]);
  });
});

describe("COMANDA_ATOMICITY — cupom não pode ser consumido sem a comanda fechar", () => {
  /**
   * O fluxo eram quatro idas ao banco sem transação, e o resgate do cupom era a
   * PRIMEIRA. Qualquer falha depois deixava o cupom gasto numa comanda aberta —
   * medido de verdade: 4 comandas abertas, 2 resgates consumidos.
   * Agora é uma chamada só, `dz23_close_comanda`, que desfaz tudo junto.
   */
  const src = read("src/routes/_authenticated/admin/comandas.tsx");

  it("o fechamento passa por uma transação única no servidor", () => {
    expect(src).toMatch(/rpc\(\s*\n?\s*"dz23_close_comanda"/);
  });

  it("o NAVEGADOR não escreve mais o fechamento nem o desconto à mão", () => {
    const fechar = src.slice(src.indexOf("async function closeComanda"));
    expect(fechar).not.toMatch(/rpc\(\s*\n?\s*"dz23_redeem_coupon"/);
    expect(fechar).not.toMatch(/status: "closed"/);
    expect(fechar).not.toMatch(/discount_cents,/);
  });

  it("o desconto exibido vem do servidor, não do que o navegador mandou", () => {
    expect(src).toMatch(/res\.discount_cents/);
    expect(src).toMatch(/fmt\(res\.total_cents\)/);
  });
});
