import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  // mock único em modo estrito, sem tabelas: qualquer acesso ao banco falharia
  return { supabaseAdmin: makeSupabaseMock({}, { gravar: true }) };
});

import { logger } from "@/lib/infra/logger";
import { getClientIp } from "@/lib/infra/rate-limit.server";

const req = (headers: Record<string, string>) => new Request("http://x/", { headers });

describe("getClientIp: o cliente não escolhe o próprio balde", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("em produção, endereço ausente vira erro no registro, no máximo um por minuto e sem dado de quem pediu", () => {
    const erro = vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.stubEnv("TRUSTED_IP_HEADER", "X-Real-IP");
    getClientIp(req({ "x-forwarded-for": "6.6.6.6" }));
    expect(erro).not.toHaveBeenCalled();

    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers();
    getClientIp(req({ "x-real-ip": "198.51.100.4" }));
    expect(erro).not.toHaveBeenCalled();
    getClientIp(req({ "x-forwarded-for": "6.6.6.6" }));
    vi.advanceTimersByTime(59_999);
    expect(getClientIp(req({ "x-real-ip": " , 9.9.9.9" }))).toBe("unknown");
    expect(erro).toHaveBeenCalledTimes(1);
    expect(erro.mock.calls[0]).toEqual([
      "endereco_do_cliente_ausente",
      "confira o proxy e TRUSTED_IP_HEADER",
    ]);
    vi.advanceTimersByTime(1);
    getClientIp(req({}));
    expect(erro).toHaveBeenCalledTimes(2);
  });

  it("sem header confiável, usa o ÚLTIMO salto do XFF (o que o proxy grava)", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    // Cliente forja os primeiros saltos; o proxy acrescenta o IP real no fim.
    expect(getClientIp(req({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 203.0.113.7" }))).toBe(
      "203.0.113.7",
    );
    expect(getClientIp(req({ "x-forwarded-for": "9.9.9.9, 203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("com header confiável configurado, usa só ele", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "X-Real-IP");
    expect(getClientIp(req({ "x-real-ip": "198.51.100.4", "x-forwarded-for": "6.6.6.6" }))).toBe(
      "198.51.100.4",
    );
  });

  it("header confiável configurado mas ausente: desconhecido, sem cair para o XFF", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "X-Real-IP");
    expect(getClientIp(req({ "x-forwarded-for": "6.6.6.6" }))).toBe("unknown");
  });

  it("sem nenhum header: desconhecido", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    expect(getClientIp(req({}))).toBe("unknown");
  });
});
