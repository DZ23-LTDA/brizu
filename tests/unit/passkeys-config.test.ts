import { describe, expect, it } from "vitest";

import { configuracaoPasskey } from "@/lib/conta/passkeys-config";

describe("passkeys: origem e RP ID (revisão do Codex)", () => {
  it("sem variáveis usa o endereço principal do Brizu", () => {
    expect(configuracaoPasskey({})).toEqual({
      origem: "https://brizu.com.br",
      rpId: "brizu.com.br",
    });
  });

  it("www vira o endereço principal (o servidor redireciona o www)", () => {
    expect(configuracaoPasskey({ PUBLIC_SITE_URL: "https://www.brizu.com.br/" })).toEqual({
      origem: "https://brizu.com.br",
      rpId: "brizu.com.br",
    });
  });

  it("porta fica na origem e sai do RP ID", () => {
    expect(configuracaoPasskey({ WEBAUTHN_ORIGIN: "https://brizu.com.br:8443/x" })).toEqual({
      origem: "https://brizu.com.br:8443",
      rpId: "brizu.com.br",
    });
  });

  it("desenvolvimento local", () => {
    expect(configuracaoPasskey({ PUBLIC_SITE_URL: "http://localhost:3100" })).toEqual({
      origem: "http://localhost:3100",
      rpId: "localhost",
    });
  });

  it("RP ID explícito só vale se for host puro e compatível com a origem", () => {
    const base = { WEBAUTHN_ORIGIN: "https://app.brizu.com.br" };
    expect(configuracaoPasskey({ ...base, WEBAUTHN_RP_ID: "brizu.com.br" }).rpId).toBe(
      "brizu.com.br",
    );
    expect(configuracaoPasskey({ ...base, WEBAUTHN_RP_ID: "https://brizu.com.br" }).rpId).toBe(
      "app.brizu.com.br",
    );
    expect(configuracaoPasskey({ ...base, WEBAUTHN_RP_ID: "brizu.com.br:443" }).rpId).toBe(
      "app.brizu.com.br",
    );
    expect(configuracaoPasskey({ ...base, WEBAUTHN_RP_ID: "outro.com" }).rpId).toBe(
      "app.brizu.com.br",
    );
  });

  it("origem inválida ou com esquema estranho cai no endereço principal", () => {
    expect(configuracaoPasskey({ WEBAUTHN_ORIGIN: "javascript:alert(1)" }).origem).toBe(
      "https://brizu.com.br",
    );
    expect(configuracaoPasskey({ WEBAUTHN_ORIGIN: "não é url" }).origem).toBe(
      "https://brizu.com.br",
    );
  });

  it("WEBAUTHN_ORIGIN inválido cai no PUBLIC_SITE_URL válido, não no padrão", () => {
    expect(
      configuracaoPasskey({
        WEBAUTHN_ORIGIN: "javascript:x",
        PUBLIC_SITE_URL: "http://localhost:3100",
      }),
    ).toEqual({ origem: "http://localhost:3100", rpId: "localhost" });
  });

  it("WEBAUTHN_ORIGIN válido tem precedência sobre PUBLIC_SITE_URL", () => {
    expect(
      configuracaoPasskey({
        WEBAUTHN_ORIGIN: "https://brizu.com.br",
        PUBLIC_SITE_URL: "http://localhost:3100",
      }).origem,
    ).toBe("https://brizu.com.br");
  });

  it("www com porta vira o endereço principal mantendo a porta", () => {
    expect(configuracaoPasskey({ WEBAUTHN_ORIGIN: "https://www.brizu.com.br:8443" })).toEqual({
      origem: "https://brizu.com.br:8443",
      rpId: "brizu.com.br",
    });
  });

  it("RP ID explícito localhost com origem local e porta", () => {
    expect(
      configuracaoPasskey({
        PUBLIC_SITE_URL: "http://localhost:3100",
        WEBAUTHN_RP_ID: "localhost",
      }),
    ).toEqual({ origem: "http://localhost:3100", rpId: "localhost" });
  });
});
