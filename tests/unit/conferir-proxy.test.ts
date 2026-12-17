import { describe, expect, it } from "vitest";

import { problemasDoProxy } from "../../scripts/deploy/conferir-proxy.mjs";

describe("conferência do proxy no deploy", () => {
  it("sem cabeçalho configurado (só Traefik) passa", () => {
    expect(problemasDoProxy({})).toEqual([]);
    expect(problemasDoProxy({ TRUSTED_IP_HEADER: "  " })).toEqual([]);
  });

  it.each([undefined, "", "sim", "true"])(
    "cabeçalho preenchido com a restrição %j bloqueia",
    (restricao) => {
      const env = {
        TRUSTED_IP_HEADER: "cf-connecting-ip",
        TRUSTED_IP_ORIGEM_RESTRITA: restricao,
      };
      expect(problemasDoProxy(env)).toHaveLength(1);
    },
  );

  it("cabeçalho com a restrição descrita passa", () => {
    expect(
      problemasDoProxy({
        TRUSTED_IP_HEADER: "cf-connecting-ip",
        TRUSTED_IP_ORIGEM_RESTRITA: "firewall só aceita as faixas da Cloudflare",
      }),
    ).toEqual([]);
  });
});
