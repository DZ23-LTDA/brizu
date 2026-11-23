import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

/**
 * Valor gravado que o banco não aceita é a falha mais cara deste código: o
 * supabase-js NÃO lança nesses casos, devolve `{error}` — e onde o erro não é
 * lido, a operação "dá certo" sem ter gravado nada.
 *
 * Já aconteceu quatro vezes neste produto:
 *   - barber_no_show_events.charge_status 'not_charged'/'succeeded'/'skipped'
 *     (CHECK quer registered|paid|waived) — a falta NUNCA era registrada, e a
 *     guarda de "já cobrado" comparava com um valor que ninguém escrevia,
 *     abrindo risco de cobrar a mesma falta duas vezes
 *   - ai_usage_logs.status      'blocked'       (CHECK quer ok|error)
 *   - shops.whatsapp_status     'pending'       (CHECK quer connecting)
 *
 * Este é o retrato dos CHECKs em produção, conferido em 2026-08-27 direto do
 * `pg_constraint`. Ao mudar um CHECK no banco, atualize aqui também — a
 * divergência é justamente o que o teste existe para pegar.
 */
const CHECKS: Record<string, Record<string, string[]>> = {
  comanda_items: { kind: ["service", "product", "other"] },
  comandas: {
    status: ["open", "closed", "canceled"],
    payment_method: ["cash", "pix", "credit", "debit", "other"],
  },
  appointment_reminders: { channel: ["whatsapp", "email", "sms", "push"] },
  customer_payments: {
    method: ["CARD", "PIX", "LOCAL"],
    provider: ["STRIPE", "WOOVI", "LOCAL"],
    status: [
      "PENDING",
      "PROCESSING",
      "PAID",
      "FAILED",
      "EXPIRED",
      "CANCELLED",
      "REFUNDED",
      "PARTIALLY_REFUNDED",
      "CHARGEBACK",
    ],
  },
  loyalty_transactions: {
    kind: ["adjust", "earn_cashback", "earn_points", "redeem_cashback", "redeem_points"],
  },
  barber_no_show_events: {
    charge_status: ["failed", "paid", "pending", "registered", "waived"],
  },
  blog_posts: { status: ["draft", "published", "archived", "scheduled", "failed"] },
  ai_usage_logs: { status: ["ok", "error"] },
  // vocabulário PRÓPRIO, e diferente do ai_usage_logs de propósito: aqui
  // 'success' é válido. Um mapa por tabela é o que evita "corrigir" o certo.
  sofia_audit_log: { status: ["success", "error", "pending", "approved", "denied"] },
  sofia_actions: { status: ["pending", "executing", "succeeded", "failed", "canceled"] },
  sofia_messages: { role: ["user", "assistant", "system", "tool"] },
  whatsapp_conversations: { status: ["archived", "closed", "open", "pending"] },
  sofia_action_review_log: {
    new_status: ["recommended", "dismissed", "completed", "expired"],
    previous_status: ["recommended", "dismissed", "completed", "expired"],
  },
  shops: { whatsapp_status: ["connected", "connecting", "disconnected"] },
  finance_entries: { kind: ["income", "expense"] },
  tenant_payment_accounts: {
    policy_type: ["NONE", "FULL", "DEPOSIT"],
    stripe_status: [
      "NOT_CONNECTED",
      "ONBOARDING_PENDING",
      "REQUIREMENTS_DUE",
      "UNDER_REVIEW",
      "ACTIVE",
      "DISABLED",
      "REJECTED",
    ],
    woovi_status: ["NOT_CONFIGURED", "CREATING", "PENDING", "ACTIVE", "ERROR", "DISABLED"],
  },
  whatsapp_campaign_recipients: {
    status: ["pending", "processing", "sent", "delivered", "read", "failed", "skipped"],
  },
  whatsapp_campaigns: {
    status: ["draft", "queued", "sending", "completed", "failed", "canceled"],
  },
  whatsapp_messages: {
    status: ["queued", "sent", "delivered", "read", "failed"],
    direction: ["inbound", "outbound"],
  },
  payment_provider_events: { processing_status: ["received", "processed", "skipped", "failed"] },
};

function arquivosTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(process.cwd(), dir))) {
    const rel = join(dir, entry);
    const full = resolve(process.cwd(), rel);
    if (statSync(full).isDirectory()) out.push(...arquivosTs(rel));
    else if (/\.tsx?$/.test(rel) && !/\.test\.tsx?$/.test(rel)) out.push(rel);
  }
  return out;
}

describe("DB_ENUM_MISMATCH=0 — todo valor gravado existe na CHECK do banco", () => {
  it("nenhuma escrita usa valor fora do vocabulário da coluna", () => {
    const infratores: string[] = [];
    for (const arquivo of arquivosTs("src")) {
      const txt = read(arquivo);
      for (const m of txt.matchAll(/\.from\(\s*["`](\w+)["`]/g)) {
        const tabela = m[1];
        const colunas = tabela ? CHECKS[tabela] : undefined;
        if (!tabela || !colunas) continue;
        // A janela termina no PRÓXIMO .from(): sem esse limite, um literal de
        // outra tabela logo abaixo era atribuído a esta e virava falso positivo.
        const inicio = m.index ?? 0;
        const proximo = txt.indexOf(".from(", inicio + 6);
        const fim = proximo === -1 ? inicio + 1400 : Math.min(proximo, inicio + 1400);
        const depois = txt.slice(inicio, fim);
        const escrita = /\.(insert|update|upsert)\(/.exec(depois);
        if (!escrita) continue;
        const corpo = depois.slice(escrita.index, depois.indexOf("})", escrita.index) + 2);
        for (const [coluna, permitidos] of Object.entries(colunas) as [string, string[]][]) {
          const re = new RegExp(`\\b${coluna}:\\s*([^,\\n]+)`, "g");
          for (const vm of corpo.matchAll(re)) {
            // Tira os operandos de comparação (`x === "outbound" ? ...`), que
            // não são valores gravados. O que sobra são os RESULTADOS — todos
            // os ramos de um ternário precisam ser válidos, não só o primeiro.
            const expr = (vm[1] ?? "").replace(/[=!]==?\s*["'][^"']*["']/g, "");
            for (const lit of expr.matchAll(/["']([\w:.-]+)["']/g)) {
              const valor = lit[1];
              if (valor && !permitidos.includes(valor)) {
                infratores.push(
                  `${arquivo}: ${tabela}.${coluna} := '${valor}' (aceitos: ${permitidos.join("|")})`,
                );
              }
            }
          }
        }
      }
    }
    expect(infratores, `valores fora da CHECK:\n  ${infratores.join("\n  ")}`).toEqual([]);
  });
});

describe("WHATSAPP_RECONCILIATION — bidirecional e no vocabulário do banco", () => {
  /**
   * A reconciliação só REBAIXAVA (connected -> disconnected). Se o webhook se
   * perdesse no sentido contrário, a loja ficava marcada como desconectada para
   * sempre, mesmo com a instância viva no provedor. Medido em produção: duas
   * instâncias em `connecting` na Evolution e `disconnected` no banco.
   */
  const ACEITOS = ["connected", "connecting", "disconnected"];
  const src = read("src/lib/quest/whatsapp.server.ts");
  const fence = read("src/lib/evolution-status-fence.server.ts");
  const migration = read(
    "supabase/migrations/20261009230000_evolution_instance_operation_lease.sql",
  );

  it("sobe e desce o estado, não só desce", () => {
    expect(src).toMatch(/base\.state === "CONNECTED"\s*\n?\s*\?\s*"connected"/);
    expect(src).toMatch(/"connecting"/);
    expect(src).toMatch(/applyEvolutionStatusSnapshot\(shopId,\s*snapshot,\s*persisted\)/);
  });

  it("grava o vocabulário do BANCO, não o interno da tela", () => {
    // CONNECTED/QR_PENDING são estados da interface; a CHECK não os aceita.
    const escritos = [...migration.matchAll(/whatsapp_status\s*=\s*'([\w]+)'/g)].map((m) => m[1]);
    for (const v of escritos) expect(ACEITOS, `whatsapp_status '${v}'`).toContain(v);
  });

  it("a gravação da reconciliação não falha em silêncio", () => {
    expect(fence).toContain("evolution_status_apply_failed");
    expect(src).toContain('base.state = "ERROR"');
  });
});
