import { describe, expect, it } from "vitest";
import {
  BACKEND_ENDPOINTS_REQUIRED,
  META_STATES,
  EVOLUTION_STATES,
  googleCalendarApi,
  whatsappApi,
  billingApi,
} from "@/lib/contracts";

describe("contratos de backend (Lovable → Quest)", () => {
  it("declara ao menos um endpoint por integração", () => {
    expect(BACKEND_ENDPOINTS_REQUIRED.length).toBeGreaterThan(0);
    const paths = BACKEND_ENDPOINTS_REQUIRED.map((e) => e.pathProposed);
    expect(paths.some((p) => p.includes("google"))).toBe(true);
    expect(paths.some((p) => p.includes("whatsapp"))).toBe(true);
    expect(paths.some((p) => p.includes("billing"))).toBe(true);
  });

  it("cada endpoint tem método, auth e descrição preenchidos", () => {
    for (const spec of BACKEND_ENDPOINTS_REQUIRED) {
      expect(spec.method, spec.pathProposed).toBeTruthy();
      expect(spec.pathProposed.startsWith("/"), spec.pathProposed).toBe(true);
      expect(typeof spec.authRequired, spec.pathProposed).toBe("boolean");
      expect(spec.responseType.length, spec.pathProposed).toBeGreaterThan(0);
      expect(spec.errorStates.length, spec.pathProposed).toBeGreaterThan(0);
    }
  });

  it("não repete a mesma combinação método + path", () => {
    const keys = BACKEND_ENDPOINTS_REQUIRED.map((e) => `${e.method} ${e.pathProposed}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("expõe todos os estados de UI exigidos", () => {
    expect(META_STATES).toContain("TOKEN_EXPIRED");
    expect(META_STATES).toContain("NOT_CONFIGURED");
    expect(EVOLUTION_STATES).toContain("QR_PENDING");
    expect(EVOLUTION_STATES).toContain("DISCONNECTED");
  });

  // O Google Calendar saiu desta lista: o cliente passou a chamar as rotas reais
  // (/api/professionals/:id/google-calendar/*), que já existiam e estavam
  // implementadas. Um teste que EXIGE BACKEND_NOT_IMPLEMENTED trava a
  // implementação: quem ligasse o backend de verdade quebraria a suíte.
  it("clients ainda sem servidor respondem BACKEND_NOT_IMPLEMENTED", async () => {
    const results = await Promise.all([
      whatsappApi.getHubStatus("shop-1"),
      billingApi.getSubscription("shop-1"),
    ]);
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("BACKEND_NOT_IMPLEMENTED");
    }
  });

  it("googleCalendarApi NÃO devolve BACKEND_NOT_IMPLEMENTED — está ligado nas rotas reais", async () => {
    const result = await googleCalendarApi.getStatus("prof-1");
    // Sem sessão (ambiente de teste) o correto é UNAUTHORIZED, nunca sucesso
    // fabricado nem "backend não implementado".
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).not.toBe("BACKEND_NOT_IMPLEMENTED");
  });
});
