import { lerAmbiente } from "@/lib/config/ambiente.server";

const centralEvolutionAdapterPath = "/api/internal/sofia/adapter/evolution";
const centralAdapterTimeoutMs = 8_000;

export type SofiaCentralAdapterDispatchResult =
  | { mode: "disabled" }
  | { mode: "accepted"; statusCode: number }
  | {
      mode: "failed";
      code:
        | "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID"
        | "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE"
        | "SOFIA_CENTRAL_ADAPTER_REJECTED";
      statusCode?: number;
    };

/** A ponte para a Sofia central está ligada (SOFIA_CENTRAL_ADAPTER_ENABLED = true)? */
export function centralDaSofiaLigada(): boolean {
  return lerAmbiente("SOFIA_CENTRAL_ADAPTER_ENABLED")?.trim().toLowerCase() === "true";
}

export async function dispatchBarberEvolutionEventToSofiaCentral(
  payload: Record<string, unknown>,
  fetcher: typeof fetch = fetch,
  idempotencyKey?: string,
): Promise<SofiaCentralAdapterDispatchResult> {
  if (!centralDaSofiaLigada()) {
    return { mode: "disabled" };
  }

  const baseUrl = lerAmbiente("SOFIA_CENTRAL_ADAPTER_URL")?.trim();
  const token = lerAmbiente("SOFIA_CENTRAL_ADAPTER_TOKEN")?.trim();
  if (!baseUrl || !token) {
    return { mode: "failed", code: "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID" };
  }

  let endpoint: string;
  try {
    endpoint = new URL(centralEvolutionAdapterPath, baseUrl).toString();
  } catch {
    return { mode: "failed", code: "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID" };
  }

  try {
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-service-name": "dz23-barber-adapter",
        "x-internal-service-token": token,
        ...(idempotencyKey ? { "x-idempotency-key": idempotencyKey } : {}),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(centralAdapterTimeoutMs),
    });
    if (!response.ok) {
      return {
        mode: "failed",
        code: "SOFIA_CENTRAL_ADAPTER_REJECTED",
        statusCode: response.status,
      };
    }

    return { mode: "accepted", statusCode: response.status };
  } catch {
    // Não chamamos a Sofia local após uma falha de transporte: o núcleo pode
    // ter aceitado o evento e a repetição criaria uma resposta duplicada.
    return { mode: "failed", code: "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE" };
  }
}
