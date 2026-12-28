import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Arquivos já migrados para `lerAmbiente` (M10-A, A4 em diante): não podem
 * voltar a ler `process.env` direto. A lista cresce a cada fatia (A5 a A8); na
 * A9 ela vira a regra de lint que proíbe `process.env` fora de `src/lib/config`.
 */
const MIGRADOS = [
  // A4
  "src/server.ts",
  // A5: Supabase e infraestrutura do servidor
  "src/integrations/supabase/client.server.ts",
  "src/lib/infra/health.server.ts",
  "src/lib/conteudo/blog-views.server.ts",
  "src/lib/infra/marketplace-analytics.server.ts",
  "src/lib/conta/auth-api.server.ts",
  "src/lib/infra/rate-limit.server.ts",
  "src/lib/conta/codigo-de-exclusao.server.ts",
  "src/lib/conta/codigo-do-whatsapp.server.ts",
  // A5b: arquivos que rodam nos dois lados (leem por lerAmbientePublico).
  // src/lib/mobile/store-links.ts fica de fora: é de origem compartilhada com o
  // outro repositório; a igualdade não é conferida aqui, então a mudança nos dois
  // é feita à mão (A9).
  "src/integrations/supabase/client.ts",
  "src/integrations/supabase/auth-middleware.ts",
  "src/lib/infra/public-url.ts",
  "src/routes/__root.tsx",
  "src/routes/[.]well-known/indexnow[.]txt.ts",
  // A6: cobrança (Stripe, Woovi, taxa da plataforma)
  "src/lib/financeiro/stripe.server.ts",
  "src/lib/financeiro/payments.server.ts",
  "src/lib/financeiro/cobranca-cliente.server.ts",
  "src/lib/financeiro/billing.server.ts",
  "src/lib/plataforma/platform-centers.functions.ts",
  "src/routes/api/public/diag/billing.ts",
  "src/routes/api/public/hooks/billing-reconcile.ts",
  "src/routes/api/public/hooks/cobranca-cliente-varredura.ts",
  "src/routes/api/public/hooks/stripe-connect-webhook.ts",
  "src/routes/api/public/hooks/woovi-webhook.ts",
  // A7: IA e Sofia
  "src/lib/sofia/ai/ai-router.server.ts",
  "src/lib/conteudo/blog.server.ts",
  "src/lib/sofia/sofia-action-recommendation-persistence.server.ts",
  "src/lib/sofia/sofia-briefing-builder.server.ts",
  "src/lib/sofia/sofia-central-adapter.server.ts",
  "src/lib/sofia/sofia-concierge-health.server.ts",
  "src/lib/sofia/sofia-concierge-readiness.server.ts",
  "src/lib/sofia/sofia-concierge-status.functions.ts",
  "src/lib/sofia/sofia-content.server.ts",
  "src/lib/sofia/sofia-customer-profile-pipeline.server.ts",
  "src/lib/sofia/sofia-decision-hints.server.ts",
  "src/lib/sofia/sofia-manager-alerts.functions.ts",
  "src/lib/sofia/sofia-manager.functions.ts",
  "src/lib/sofia/sofia-opportunity-dashboard.functions.ts",
  "src/lib/sofia/sofia-opportunity-persistence.server.ts",
  "src/lib/sofia/sofia-prompt-assembler.server.ts",
  "src/lib/sofia/sofia-prompt-guidance.server.ts",
  "src/lib/sofia/sofia-relationship-dashboard.functions.ts",
  "src/lib/sofia/sofia-relationship-hint-persistence.server.ts",
  "src/lib/sofia/sofia-relationship-hints.server.ts",
  "src/lib/sofia/sofia-relationship-persistence.server.ts",
  "src/lib/sofia/sofia-return-prediction-persistence.server.ts",
  "src/lib/sofia/sofia-sales-health.server.ts",
  "src/lib/sofia/sofia-sales-hint-persistence.server.ts",
  "src/lib/sofia/sofia-sales-hints.server.ts",
  "src/lib/sofia/sofia-sales-readiness.server.ts",
  "src/lib/sofia/sofia-sales-status.functions.ts",
  "src/lib/sofia/sofia-shop-health.functions.ts",
  "src/lib/sofia/sofia-trace.server.ts",
  "src/lib/sofia/sofia-turn-cache.server.ts",
  "src/lib/atendimento/stt.server.ts",
  "src/lib/atendimento/tts.server.ts",
  "src/routes/api/internal/sofia/reply.ts",
  "src/routes/api/public/hooks/blog-cron.ts",
  "src/routes/api/public/hooks/sofia-auto-insights.ts",
  "src/routes/api/public/hooks/sofia-content.ts",
  "src/routes/api/public/hooks/sofia-outbox.ts",
  "src/routes/api/public/hooks/sofia-return-drift-alerts.ts",
  "src/routes/api/public/hooks/sofia-return-drift-backtest.ts",
  "src/routes/api/sofia/chat.ts",
  // A8: Google, push, e-mail, captcha e rotinas
  "src/lib/agenda-v2.functions.ts",
  "src/lib/email/send.server.ts",
  "src/lib/google/google-calendar-channel-token.server.ts",
  "src/lib/google/google-calendar.functions.ts",
  "src/lib/google/google-calendar.server.ts",
  "src/lib/conta/passkeys.functions.ts",
  "src/lib/infra/push.server.ts",
  "src/lib/quest/google-calendar-api.server.ts",
  "src/lib/quest/token-agendamento.server.ts",
  "src/lib/clientes/review-notifications.functions.ts",
  "src/lib/conta/turnstile.functions.ts",
  "src/lib/conta/turnstile.server.ts",
  "src/routes/api/cron/outbox-process.ts",
  "src/routes/api/internal/platform/inventory.ts",
  "src/routes/api/public/hooks/barber-reminders.ts",
  "src/routes/api/public/hooks/faltas-conferencia.ts",
  "src/routes/api/public/hooks/faxina-fotos.ts",
  "src/routes/api/public/hooks/google-agenda-renovar.ts",
  "src/routes/api/public/hooks/limpeza-fotos-perfil.ts",
  "src/routes/api/public/hooks/platform-cleanup.ts",
  "src/routes/api/public/hooks/review-requests.ts",
  "src/routes/api/public/loja-imagem/$slug.ts",
  // A9: WhatsApp e marketplace
  "src/lib/atendimento/evolution.server.ts",
  "src/lib/marketplace/indicacao.functions.ts",
  "src/lib/marketplace/remocao.functions.ts",
  "src/routes/api/public/diag/evolution-webhook.ts",
  "src/routes/api/public/hooks/evolution-compensacoes.ts",
  "src/routes/api/public/hooks/whatsapp-inbound.ts",
  "src/routes/api/public/hooks/whatsapp-media-retention.ts",
  "src/routes/api/public/meta-webhook.ts",
  "src/routes/api/shops/$shopId/whatsapp/evolution/index.ts",
  "src/routes/api/whatsapp/booking.ts",
  // depois da F26-5
  "src/lib/sofia/sofia-barber.server.ts",
];

/**
 * Leitura direta do ambiente do processo (o `NODE_ENV` do runtime é a exceção;
 * com colchetes o bundler não o fixa no valor do build).
 */
const LEITURA_DIRETA =
  /\bprocess\s*(?:\.\s*env|\[\s*["'`]env["'`]\s*\])(?!\.NODE_ENV\b|\[\s*["'`]NODE_ENV["'`]\s*\])/;

const RAIZ = resolve(__dirname, "..", "..");

describe("arquivos migrados leem o ambiente só por lerAmbiente", () => {
  it.each(MIGRADOS)("%s", (arquivo) => {
    const linhas = readFileSync(resolve(RAIZ, arquivo), "utf8")
      .split("\n")
      .map((linha, i) => ({ linha, n: i + 1 }))
      .filter(({ linha }) => LEITURA_DIRETA.test(linha) && !/^\s*(\/\/|\*)/.test(linha));
    expect(linhas.map(({ n, linha }) => `${n}: ${linha.trim()}`)).toEqual([]);
  });

  it("o detector pega a leitura direta e deixa passar o NODE_ENV", () => {
    expect(LEITURA_DIRETA.test("const x = process.env.SUPABASE_URL;")).toBe(true);
    expect(LEITURA_DIRETA.test('const x = process.env["X"];')).toBe(true);
    expect(LEITURA_DIRETA.test("const { X } = process.env;")).toBe(true);
    expect(LEITURA_DIRETA.test('const x = process["env"].X;')).toBe(true);
    expect(LEITURA_DIRETA.test("const x = globalThis.process.env.X;")).toBe(true);
    expect(LEITURA_DIRETA.test('if (process.env.NODE_ENV === "production")')).toBe(false);
    expect(LEITURA_DIRETA.test('if (process.env["NODE_ENV"] === "development")')).toBe(false);
  });
});
