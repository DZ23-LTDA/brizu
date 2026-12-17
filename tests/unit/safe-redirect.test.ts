import { describe, expect, it } from "vitest";
import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";

/**
 * SEC-004 — regressão de open redirect.
 * A checagem original era `startsWith("/") && !startsWith("//")`, que deixava
 * passar `/\evil.com`: o navegador normaliza `\` para `/` e o usuário
 * recém-autenticado era ejetado para um domínio externo.
 */
describe("sanitizeInternalRedirect", () => {
  it("aceita caminhos internos", () => {
    expect(sanitizeInternalRedirect("/admin")).toBe("/admin");
    expect(sanitizeInternalRedirect("/admin/agenda?dia=hoje#topo")).toBe(
      "/admin/agenda?dia=hoje#topo",
    );
    expect(sanitizeInternalRedirect("/app")).toBe("/app");
  });

  it("rejeita protocol-relative e a variante com barra invertida", () => {
    expect(sanitizeInternalRedirect("//evil.com")).toBeNull();
    expect(sanitizeInternalRedirect("/\\evil.com")).toBeNull();
    expect(sanitizeInternalRedirect("/\\/evil.com")).toBeNull();
    expect(sanitizeInternalRedirect("/admin\\@evil.com")).toBeNull();
  });

  it("rejeita variantes percent-encoded", () => {
    expect(sanitizeInternalRedirect("/%2F%2Fevil.com")).toBeNull();
    expect(sanitizeInternalRedirect("/%5Cevil.com")).toBeNull();
    expect(sanitizeInternalRedirect("%2F%2Fevil.com")).toBeNull();
  });

  it("rejeita URLs absolutas e esquemas perigosos", () => {
    expect(sanitizeInternalRedirect("https://evil.com")).toBeNull();
    expect(sanitizeInternalRedirect("http://evil.com")).toBeNull();
    expect(sanitizeInternalRedirect("javascript:alert(1)")).toBeNull();
    expect(sanitizeInternalRedirect("data:text/html,<script>")).toBeNull();
  });

  it("rejeita caracteres de controle e valores vazios", () => {
    expect(sanitizeInternalRedirect("/a\nb")).toBeNull();
    expect(sanitizeInternalRedirect("/a\rb")).toBeNull();
    expect(sanitizeInternalRedirect("")).toBeNull();
    expect(sanitizeInternalRedirect(null)).toBeNull();
    expect(sanitizeInternalRedirect(undefined)).toBeNull();
    expect(sanitizeInternalRedirect(`/${"a".repeat(4000)}`)).toBeNull();
  });
});
