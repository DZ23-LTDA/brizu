import { lerAmbiente, modoTesteSemBanco } from "@/lib/config/ambiente.server";

type DependencyCheck = {
  ok: boolean;
  latencyMs: number;
  detail?: string;
};

const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
} as const;

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_HEADERS,
  });
}

function isOpaquePublishableKey(value: string): boolean {
  return value.startsWith("sb_publishable_");
}

function isSecretKey(value: string): boolean {
  return value.startsWith("sb_secret_");
}

export async function checkSupabaseReadiness(): Promise<DependencyCheck> {
  // Readiness validates the server runtime, not build-time values embedded in
  // the browser bundle. Server functions, authenticated API routes and the
  // rate limiter need all three credentials to be available to the process.
  const url = lerAmbiente("SUPABASE_URL")?.trim();
  const key = lerAmbiente("SUPABASE_PUBLISHABLE_KEY")?.trim();
  const serviceRoleKey = (
    lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY")
  )?.trim();

  if (!url || !key || !serviceRoleKey) {
    // Do not enumerate missing variables in the public response and never
    // echo credential values. Operators can inspect the container config.
    return { ok: false, latencyMs: 0, detail: "missing-required-runtime-config" };
  }
  if (isSecretKey(key)) return { ok: false, latencyMs: 0, detail: "invalid-key-type" };

  const started = Date.now();
  const headers: Record<string, string> = { apikey: key };
  if (!isOpaquePublishableKey(key)) headers["Authorization"] = `Bearer ${key}`;

  const baseUrl = url.replace(/\/$/, "");
  // PostgREST's root OpenAPI endpoint is service-role-only on Supabase Cloud.
  // Probe a public view with zero rows so readiness reflects usable anon access.
  const endpoints = ["/auth/v1/health", "/rest/v1/marketplace_shops?select=*&limit=0"];
  const checks = await Promise.all(
    endpoints.map(async (endpoint) => {
      try {
        const response = await fetch(`${baseUrl}${endpoint}`, {
          headers,
          signal: AbortSignal.timeout(5000),
          redirect: "error",
          cache: "no-store",
        });
        await response.body?.cancel();
        return { ok: response.ok, detail: `${endpoint}:${response.status}` };
      } catch {
        return { ok: false, detail: `${endpoint}:unreachable` };
      }
    }),
  );
  const failed = checks.find((check) => !check.ok);

  return {
    ok: failed === undefined,
    latencyMs: Date.now() - started,
    detail: failed?.detail ?? checks.map((check) => check.detail).join(","),
  };
}

export function createLivenessResponse(): Response {
  return jsonResponse(
    {
      status: "ok",
      timestamp: new Date().toISOString(),
      checks: { app: { ok: true } },
    },
    200,
  );
}

export async function createReadinessResponse(): Promise<Response> {
  const supabase = await checkSupabaseReadiness();
  return jsonResponse(
    {
      status: supabase.ok ? "ok" : "degraded",
      // build de produção subido SEM banco pela válvula de teste (A4): à vista de
      // quem olha o /health, para nunca passar por produção
      ...(modoTesteSemBanco() && { modo: "teste-sem-banco-nunca-em-producao" }),
      timestamp: new Date().toISOString(),
      checks: {
        app: { ok: true },
        supabase: {
          ok: supabase.ok,
          latency_ms: supabase.latencyMs,
          ...(supabase.detail && { detail: supabase.detail }),
        },
      },
    },
    supabase.ok ? 200 : 503,
  );
}
