import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectInstance,
  createInstance,
  deleteInstance,
  EvolutionApiError,
  EVOLUTION_MUTATION_TIMEOUT_MS,
  isEvolutionInstanceMissing,
  logoutInstance,
  setWebhook,
} from "@/lib/atendimento/evolution.server";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Evolution API errors", () => {
  it("distingue instância ausente de indisponibilidade do provider", () => {
    expect(
      isEvolutionInstanceMissing(
        new EvolutionApiError(404, "/instance/connectionState/missing", "not found"),
      ),
    ).toBe(true);
    expect(
      isEvolutionInstanceMissing(
        new EvolutionApiError(503, "/instance/connectionState/missing", "unavailable"),
      ),
    ).toBe(false);
    expect(
      isEvolutionInstanceMissing(
        new EvolutionApiError(404, "/webhook/find/missing", "webhook not found"),
      ),
    ).toBe(false);
    expect(isEvolutionInstanceMissing(new Error("network failure"))).toBe(false);
  });

  it("aborta todas as mutações antes de um lease poder expirar", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EVOLUTION_API_URL", "https://evolution.invalid");
    vi.stubEnv("EVOLUTION_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("timed out", "AbortError"));
          });
        });
      }),
    );

    const mutations = [
      () => connectInstance("shop"),
      () => createInstance("shop"),
      () => deleteInstance("shop"),
      () => logoutInstance("shop"),
      () => setWebhook("shop", "https://barber.example/webhook", { Authorization: "Bearer x" }),
    ];

    expect(EVOLUTION_MUTATION_TIMEOUT_MS).toBeLessThan(20_000);
    for (const mutate of mutations) {
      const assertion = expect(mutate()).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(EVOLUTION_MUTATION_TIMEOUT_MS);
      await assertion;
    }
  });
});
