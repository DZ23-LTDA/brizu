/**
 * Regra das lojas (Apple 3.1.1, Google Payments): o app nativo não vende os
 * planos do Brizu. O servidor recusa criar cobrança vinda do app; a página
 * esconde os pontos de compra antes da primeira pintura.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ehPedidoDoApp, MARCA_APP_NATIVO, SCRIPT_MARCA_APP_NATIVO } from "@/lib/app-nativo";
import { recusarCompraDePlanoNoApp } from "@/lib/quest/compra-no-app.server";
import { ApiError } from "@/lib/quest/auth-api.server";

const ler = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const UA_APP = `Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 ${MARCA_APP_NATIVO}`;
const UA_SITE = "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

/** Roda o script inline num documento simulado e diz se ele marcou o <html>. */
function marcou(ua: string, capacitor?: unknown): boolean {
  const atributos: Record<string, string> = {};
  const janela = { Capacitor: capacitor };
  const documento = {
    documentElement: { setAttribute: (n: string, v: string) => (atributos[n] = v) },
  };
  new Function("window", "navigator", "document", SCRIPT_MARCA_APP_NATIVO)(
    janela,
    { userAgent: ua },
    documento,
  );
  return atributos["data-app-nativo"] === "1";
}

describe("app nativo: sem compra de plano", () => {
  it("reconhece o app pelo user agent (e só ele)", () => {
    expect(ehPedidoDoApp(UA_APP)).toBe(true);
    expect(ehPedidoDoApp(UA_SITE)).toBe(false);
    expect(ehPedidoDoApp(null)).toBe(false);
    expect(ehPedidoDoApp(undefined)).toBe(false);
  });

  it("o servidor recusa criar cobrança vinda do app (403) e aceita a do site", () => {
    const pedido = (ua: string) =>
      new Request("https://brizu.com.br/api/x", { headers: { "user-agent": ua } });
    let erro: unknown;
    try {
      recusarCompraDePlanoNoApp(pedido(UA_APP));
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 403, code: "PURCHASE_UNAVAILABLE_IN_APP" });
    expect(() => recusarCompraDePlanoNoApp(pedido(UA_SITE))).not.toThrow();
  });

  it("as portas de cobrança e o portal de pagamento passam pela guarda", () => {
    const portas = [
      ["src", "routes", "api", "shops", "$shopId", "billing", "stripe", "checkout.ts"],
      ["src", "routes", "api", "shops", "$shopId", "billing", "stripe", "portal.ts"],
      ["src", "routes", "api", "shops", "$shopId", "billing", "woovi", "charge.ts"],
    ];
    for (const p of portas) expect(ler(...p)).toContain("recusarCompraDePlanoNoApp(request);");
    for (const f of ["stripe-checkout.functions.ts", "woovi-checkout.functions.ts"]) {
      expect(ler("src", "lib", f)).toContain(
        'ehPedidoDoApp(getRequest().headers.get("user-agent"))',
      );
    }
  });

  it("o script inline marca o documento no app (user agent ou Capacitor) e não no site", () => {
    expect(marcou(UA_APP)).toBe(true);
    expect(marcou(UA_SITE, { isNativePlatform: () => true })).toBe(true);
    expect(marcou(UA_SITE, { isNativePlatform: () => false })).toBe(false);
    expect(marcou(UA_SITE)).toBe(false);
  });

  it("o script entra no <head> e o CSS esconde planos e checkout no app", () => {
    expect(ler("src", "routes", "__root.tsx")).toContain(
      "dangerouslySetInnerHTML={{ __html: SCRIPT_MARCA_APP_NATIVO }}",
    );
    const css = ler("src", "styles.css");
    for (const seletor of [
      'html[data-app-nativo] a[href="/planos"]',
      'html[data-app-nativo] a[href^="/checkout"]',
      "html[data-app-nativo] .so-web",
    ]) {
      expect(css).toContain(seletor);
    }
  });

  it("o shell nativo acrescenta a mesma marca ao user agent", () => {
    expect(ler("capacitor.config.ts")).toContain(`appendUserAgent: "${MARCA_APP_NATIVO}"`);
  });
});
