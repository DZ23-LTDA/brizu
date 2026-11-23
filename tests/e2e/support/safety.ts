const PRODUCTION_APP_HOST = "dz23barber.com.br";
const PRODUCTION_SUPABASE_REF = "ldenvqayxdgxkiawcgqu";
const QA_SUPABASE_REF = "qordupvhbwygjayqtwpw";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function parsedUrl(raw: string, label: string): URL {
  try {
    return new URL(raw);
  } catch {
    throw new Error(`[e2e-safety] ${label} must be an absolute URL`);
  }
}

function isProductionAppHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return normalized === PRODUCTION_APP_HOST || normalized.endsWith(`.${PRODUCTION_APP_HOST}`);
}

export function requireE2EEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`[e2e-safety] ${name} is required`);
  return value;
}

/**
 * Every journey that authenticates or writes must opt into a known disposable
 * target. A loopback app is not automatically safe: it can still be configured
 * with production Supabase credentials, so the backend identity is mandatory.
 */
export function assertMutableE2ETarget(journey: string): void {
  const port = process.env.E2E_PORT ?? "8080";
  const appUrl = parsedUrl(process.env.E2E_BASE_URL ?? `http://localhost:${port}`, "E2E_BASE_URL");
  if (isProductionAppHost(appUrl.hostname)) {
    throw new Error(`[e2e-safety] ${journey} refuses the production Barber host`);
  }

  const target = requireE2EEnv("E2E_MUTATION_TARGET");
  const projectRef = requireE2EEnv("E2E_SUPABASE_PROJECT_REF");
  const configuredSupabaseUrl = requireE2EEnv("E2E_SUPABASE_URL");

  if (projectRef === PRODUCTION_SUPABASE_REF) {
    throw new Error(`[e2e-safety] ${journey} refuses the production Supabase project`);
  }

  if (configuredSupabaseUrl?.includes(PRODUCTION_SUPABASE_REF)) {
    throw new Error(`[e2e-safety] ${journey} detected the production Supabase URL`);
  }

  if (target === "qa") {
    if (projectRef !== QA_SUPABASE_REF) {
      throw new Error(`[e2e-safety] ${journey} requires the approved Barber QA project`);
    }
    if (!configuredSupabaseUrl.includes(QA_SUPABASE_REF)) {
      throw new Error(`[e2e-safety] ${journey} received a Supabase URL outside Barber QA`);
    }
    return;
  }

  if (target === "local") {
    if (!LOOPBACK_HOSTS.has(appUrl.hostname)) {
      throw new Error(`[e2e-safety] ${journey} local mode requires a loopback app URL`);
    }
    if (projectRef !== "local") {
      throw new Error(`[e2e-safety] ${journey} local mode requires project ref 'local'`);
    }
    const supabaseUrl = parsedUrl(configuredSupabaseUrl, "E2E_SUPABASE_URL");
    if (!LOOPBACK_HOSTS.has(supabaseUrl.hostname)) {
      throw new Error(`[e2e-safety] ${journey} local mode requires loopback Supabase`);
    }
    return;
  }

  throw new Error(`[e2e-safety] ${journey} requires E2E_MUTATION_TARGET=qa or local`);
}
