import { describe, expect, it } from "vitest";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { classifyAuthError } from "../support/backend-reachability";

/**
 * A regra que este arquivo protege:
 *
 *   backend inacessível  → o teste de integração PARA, documentado
 *   credencial recusada  → o teste de integração FALHA
 *
 * Sem isso, uma SERVICE_ROLE_KEY inválida no CI ficaria verde para sempre,
 * escondida atrás de "rede indisponível".
 */
describe("classifyAuthError", () => {
  it("NETWORK_UNAVAILABLE — falha de transporte não é defeito do produto", () => {
    // Exatamente o erro observado quando o GoTrue está fora de alcance.
    const retryable = new AuthRetryableFetchError("fetch failed", 0);
    const v = classifyAuthError(retryable);
    expect(v.reachable).toBe(false);
    expect(v.kind).toBe("transport");

    for (const message of [
      "fetch failed",
      "network request timed out",
      "connect ECONNREFUSED 127.0.0.1:54321",
      "read ECONNRESET",
      "getaddrinfo ENOTFOUND db.supabase.co",
      "socket hang up",
    ]) {
      const err = new AuthApiError(message, 0, undefined);
      expect(classifyAuthError(err).reachable, message).toBe(false);
    }
  });

  it("AUTHENTICATION_FAILURE — credencial recusada FAZ o teste falhar", () => {
    for (const status of [400, 401, 403]) {
      const err = new AuthApiError("Invalid API key", status, undefined);
      const v = classifyAuthError(err);
      expect(v.reachable, `status ${status}`).toBe(true);
      expect(v.kind, `status ${status}`).toBe("auth_failure");
    }

    for (const message of [
      "Invalid API key",
      "invalid credentials",
      "invalid service role key",
      "signature verification failed",
      "Unauthorized",
    ]) {
      const err = new AuthApiError(message, 401, undefined);
      expect(classifyAuthError(err).kind, message).toBe("auth_failure");
    }
  });

  it("SERVER_ERROR — 5xx é infraestrutura, não credencial", () => {
    const err = new AuthApiError("Internal Server Error", 500, undefined);
    const v = classifyAuthError(err);
    expect(v.reachable).toBe(false);
    expect(v.kind).toBe("server_error");
  });

  it("OUTRAS respostas do servidor não são classificadas como indisponibilidade", () => {
    // 409/422 são respostas legítimas: o servidor está de pé.
    const err = new AuthApiError("User already registered", 422, "email_exists");
    const v = classifyAuthError(err);
    expect(v.reachable).toBe(true);
    expect(v.kind).toBe("other");
  });
});
