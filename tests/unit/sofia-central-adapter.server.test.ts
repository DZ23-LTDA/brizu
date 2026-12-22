import { afterEach, describe, expect, it, vi } from "vitest";

import {
  centralDaSofiaLigada,
  dispatchBarberEvolutionEventToSofiaCentral,
} from "@/lib/sofia/sofia-central-adapter.server";

const adapterToken = "barber-adapter-token-6af4d2b8c3e1097f5a2d4e6b";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Sofia central adapter", () => {
  it("keeps the existing local Sofia path when central dispatch is disabled", async () => {
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_ENABLED", "false");
    const fetcher = vi.fn<typeof fetch>();

    await expect(
      dispatchBarberEvolutionEventToSofiaCentral({ instance: "barber-1" }, fetcher),
    ).resolves.toEqual({ mode: "disabled" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends only a normalized provider payload using the Barber adapter identity", async () => {
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_ENABLED", "true");
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_URL", "https://core.dz23.test/internal/");
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_TOKEN", adapterToken);
    const fetcher = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
    const payload = {
      event: "messages.upsert",
      instance: "barber-1",
      data: { key: { id: "message-1" } },
    };

    await expect(
      dispatchBarberEvolutionEventToSofiaCentral(payload, fetcher, "sofia-outbox:outbox-1"),
    ).resolves.toEqual({ mode: "accepted", statusCode: 202 });
    expect(fetcher).toHaveBeenCalledWith(
      "https://core.dz23.test/api/internal/sofia/adapter/evolution",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-internal-service-name": "dz23-barber-adapter",
          "x-internal-service-token": adapterToken,
          "x-idempotency-key": "sofia-outbox:outbox-1",
        }),
        body: JSON.stringify({ payload }),
      }),
    );
  });

  it("fails closed when central dispatch was explicitly enabled but cannot be configured", async () => {
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_ENABLED", "true");
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_URL", "");
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_TOKEN", "");

    await expect(
      dispatchBarberEvolutionEventToSofiaCentral({ instance: "barber-1" }),
    ).resolves.toEqual({ mode: "failed", code: "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID" });
  });

  it("R50 lote 4b: centralDaSofiaLigada só com SOFIA_CENTRAL_ADAPTER_ENABLED = true", () => {
    for (const [valor, ligada] of [
      ["true", true],
      [" TRUE ", true],
      ["false", false],
      ["1", false],
      ["", false],
    ] as const) {
      vi.stubEnv("SOFIA_CENTRAL_ADAPTER_ENABLED", valor);
      expect(centralDaSofiaLigada()).toBe(ligada);
    }
  });
});
