import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { renderTemplate } from "../../src/lib/email/templates";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolutePath);
    return /\.tsx?$/.test(entry.name) ? [absolutePath] : [];
  });
}

/**
 * Regressões de segurança encontradas na auditoria pré-merge do frontend.
 * Cada teste falha se o defeito voltar.
 */
describe("Regressões de segurança — DZ23 Barber", () => {
  it("P0-WA-META — updateMetaCredentials confere o dono antes de usar service role", () => {
    const src = read("src/lib/whatsapp-hub.functions.ts");
    const fn = src.slice(src.indexOf("export const updateMetaCredentials"));
    expect(fn).toMatch(/is_shop_primary_owner/);
    // A checagem precisa vir ANTES de o cliente admin ser sequer carregado.
    // (comparado contra o `import()`, não contra a menção em comentário)
    expect(fn.indexOf("is_shop_primary_owner")).toBeLessThan(
      fn.indexOf('await import("@/integrations/supabase/client.server")'),
    );
  });

  it("P1-PASSKEY — o desafio é localizado pelo valor assinado, nunca pelo mais recente", () => {
    const src = read("src/lib/passkeys.functions.ts");
    expect(src).not.toMatch(/\.eq\("kind", "authenticate"\)\s*\n\s*\.order\("created_at"/);
    expect(src).toMatch(/challengeFromClientData/);
    // Validade conferida e uso único.
    expect(src).toMatch(/\.gt\("expires_at"/);
    expect(src).toMatch(/\.from\("passkey_challenges"\)\s*\n?\s*\.delete\(\)/);
  });

  it("P1-FIN-RBAC — todo handler financeiro confere o dono no servidor", () => {
    const src = read("src/lib/finance.functions.ts");
    const handlers = src.split(".handler(async ({ data, context }) => {").slice(1);
    expect(handlers.length).toBeGreaterThanOrEqual(6);
    for (const h of handlers) {
      expect(h.slice(0, 900)).toMatch(/assertShopOwner\(context,/);
    }
  });

  it("P0-PRIMARY-OWNER — dinheiro, credenciais e acessos exigem o proprietário real", () => {
    for (const file of [
      "src/lib/stripe-checkout.functions.ts",
      "src/lib/ledger.functions.ts",
      "src/lib/finance.functions.ts",
      "src/lib/shop-access.functions.ts",
      "src/lib/whatsapp-hub.functions.ts",
      "src/lib/quest/auth-api.server.ts",
    ]) {
      expect(read(file), file).toMatch(/is_shop_primary_owner/);
    }
    expect(read("src/lib/evolution.functions.ts")).toMatch(
      /requireOwner \? "is_shop_primary_owner" : "is_shop_manager"/,
    );
  });

  it("P0-DB-AUTHZ — a migração separa dono principal de owner/admin compatível", () => {
    const migration = read("supabase/migrations/20261124000000_brizu_schema_inicial.sql");
    expect(migration).toMatch(/is_shop_primary_owner/);
    expect(migration).toMatch(/REVOKE ALL ON FUNCTION public\.shop_ready_for_bookings/);
    expect(migration).toMatch(/private\.shop_is_bookable/);
    expect(migration).toMatch(/shops_sensitive_update_guard/);
  });

  it("P0-ONBOARDING-IDOR — completeOnboarding valida o tenant antes do RPC admin", () => {
    const src = read("src/lib/onboarding.functions.ts");
    const fn = src.slice(src.indexOf("export const completeOnboarding"));
    expect(fn).toMatch(/is_shop_member/);
    expect(fn.indexOf("is_shop_member")).toBeLessThan(
      fn.indexOf('await import("@/integrations/supabase/client.server")'),
    );
    expect(fn).toMatch(/if \(isMember !== true\) throw new Error\("forbidden"\)/);
  });

  it("P1-CSRF — a proteção de CSRF está registrada explicitamente", () => {
    // Criar src/start.ts cancela a instalação automática do TanStack Start.
    const src = read("src/start.ts");
    expect(src).toMatch(/createCsrfMiddleware/);
    expect(src).toMatch(/requestMiddleware:\s*\[[^\]]*csrfMiddleware/);
  });

  it("P1-EMAIL-ADMIN — a checagem de admin usa has_role, não uma tabela inexistente", () => {
    const src = read("src/lib/email/email.functions.ts");
    expect(src).not.toMatch(/from\("platform_admins"\)/);
    // a guarda central (has_role + segundo fator, REQ-TOTP-05) com o contexto inteiro
    expect(src).toMatch(/isSuperAdmin\(context\)/);
  });

  it("SEC-EMAIL-HTML — templates escapam valores e recusam link fora da DZ23", () => {
    const injected = renderTemplate("booking-confirmation", {
      name: '<img src=x onerror="alert(1)">',
      shopName: '<a href="https://phish.tld">Confirme aqui</a>',
      when: "amanhã",
    });
    expect(injected.html).not.toContain("<img");
    expect(injected.html).not.toContain('<a href="https://phish.tld"');
    expect(injected.html).toContain("&lt;");

    const externalLink = renderTemplate("welcome", { link: "https://phish.tld/x" });
    expect(externalLink.html).not.toContain("phish.tld");

    const jsLink = renderTemplate("password-reset", { link: "javascript:alert(1)" });
    expect(jsLink.html).not.toContain("javascript:");

    const ok = renderTemplate("welcome", { link: "https://www.brizu.com.br/painel" });
    expect(ok.html).toContain("https://www.brizu.com.br/painel");
  });

  it("SEC-GCAL-ORIGIN — a allow-list de origem não contém a origem recebida", () => {
    const src = read("src/lib/google-calendar.functions.ts");
    const fn = src.slice(src.indexOf("export const getGoogleAuthUrl"));
    const list = fn.slice(fn.indexOf("ALLOWED_ORIGINS"), fn.indexOf("let origin"));
    expect(list).not.toMatch(/data\.origin/);
    expect(fn).toMatch(/ALLOWED_ORIGINS\.has\(origin\)/);
  });

  it("SEC-GCAL-WEBHOOK — o push do Google é autenticado por token de canal", () => {
    const hook = read("src/routes/api/public/hooks/google-calendar-webhook.ts");
    expect(hook).toMatch(/x-goog-channel-token/);
    expect(hook).toMatch(/timingSafeEqual/);
    expect(hook).toMatch(/checkRateLimit/);
    // E o `watch` precisa enviar o token, senão a verificação nunca casa.
    expect(read("src/lib/google-calendar.server.ts")).toMatch(/channelTokenFor\(channelId\)/);
  });

  it("SEC-RATE-LIMIT — envio de WhatsApp e begin de passkey têm freio", () => {
    expect(read("src/lib/whatsapp-inbox.functions.ts")).toMatch(/wa:send:user:/);
    expect(read("src/lib/whatsapp-media.functions.ts")).toMatch(/wa:media:user:/);
    expect(read("src/lib/passkeys.functions.ts")).toMatch(/passkey:begin:/);
  });

  it("NO_FAKE_PAYMENT_SUCCESS — a tela de retorno consulta o estado real", () => {
    const src = read("src/routes/_authenticated/app/pagamento.sucesso.tsx");
    // TEC-11: aprovação só pela sessão conferida no servidor, nunca pelo
    // estado do plano da loja (que pode já estar ativo ou em teste)
    expect(src).toMatch(/confirmarCheckoutDoPlano/);
    expect(src).not.toMatch(/plan_status/);
    expect(src).toMatch(/aprovado \? \(/);
    // O endereço antigo só redireciona para ela; não tem tela própria.
    const antigo = read("src/routes/checkout.return.tsx");
    expect(antigo).toMatch(/throw redirect\(\{ to: "\/app\/pagamento\/sucesso"/);
    expect(antigo).not.toMatch(/component:/);
    // E o success_url do Stripe aponta para a tela que confere o estado.
    expect(read("src/lib/billing/checkout-do-plano.server.ts")).toMatch(
      /success_url: `\$\{siteOrigin\}\/app\/pagamento\/sucesso[`?]/,
    );
  });

  it("NO_SUPPRESSIONS — nenhum eslint-disable ou ts-ignore no src (fora do gerado)", () => {
    const offenders = sourceFiles(resolve(process.cwd(), "src"))
      .filter((file) => !file.endsWith("routeTree.gen.ts"))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .map((line, index) => ({ file, line, lineNumber: index + 1 })),
      )
      .filter(({ line }) => /eslint-disable|@ts-ignore|@ts-nocheck/.test(line))
      .map(({ file, lineNumber }) => `${file}:${lineNumber}`);
    expect(offenders).toEqual([]);
  });
});
