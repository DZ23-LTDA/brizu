import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/* R64: IP fora do formato não entra na auditoria, e a auditoria não se perde por causa dele. */
const estado = vi.hoisted(() => ({ xff: "", admin: null as unknown }));

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://exemplo.invalid", {
      headers: { "x-forwarded-for": estado.xff, "user-agent": "navegador-de-teste" },
    }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

const { logPlatformAudit } = await import("@/lib/plataforma/platform-audit.server");

async function gravado(xff: string) {
  estado.xff = xff;
  const banco = makeSupabaseMock({ platform_audit_log: [] }, { gravar: true });
  estado.admin = banco;
  expect(await logPlatformAudit({ action: "user.banned", actor_id: "admin-1" })).toBe(true);
  return banco.chamadas[0].dados as { ip_address: string | null; user_agent: string };
}

beforeEach(() => {
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  vi.restoreAllMocks();
});

describe("IP gravado na auditoria da plataforma", () => {
  it.each(["203.0.113.7", "2001:db8::7", "::ffff:203.0.113.7"])("%s é gravado", async (ip) => {
    expect(await gravado(`198.51.100.77, ${ip}`)).toMatchObject({ ip_address: ip });
  });

  it.each(["<script>x</script>", "999.1.1.1", "203.0.113.7:443", "nao-e-ip"])(
    "ATAQUE: %s vira nulo, a auditoria é gravada e o log não leva o conteúdo",
    async (falso) => {
      const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await gravado(`198.51.100.77, ${falso}`)).toMatchObject({
        ip_address: null,
        user_agent: "navegador-de-teste",
      });
      expect(aviso).toHaveBeenCalledTimes(1);
      expect(String(aviso.mock.calls[0])).toContain("IP fora do formato");
      expect(String(aviso.mock.calls[0])).not.toContain(falso);
    },
  );
});
