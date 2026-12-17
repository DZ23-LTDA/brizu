import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const evolutionFunctions = readFileSync("src/lib/atendimento/evolution.functions.ts", "utf8");
const evolutionConnector = readFileSync("src/components/admin/EvolutionConnector.tsx", "utf8");
const dashboard = readFileSync("src/routes/_authenticated/admin/index.tsx", "utf8");
const dashboardHealth = readFileSync("src/lib/plataforma/dashboard-health.functions.ts", "utf8");
const googleCalendarApi = readFileSync("src/lib/quest/google-calendar-api.server.ts", "utf8");

describe("Evolution first-connect tenant boundary", () => {
  it("requires an explicit shop and checks shop management or ownership", () => {
    expect(evolutionFunctions).toContain("shopId: z.string().uuid()");
    expect(evolutionFunctions).toContain(
      'requireOwner ? "is_shop_primary_owner" : "is_shop_manager"',
    );
    expect(evolutionConnector).toContain("data: { shopId }");
    expect(evolutionConnector).not.toContain("data: { shopId, instance:");
  });

  it("never accepts an instance name from the browser for provider operations", () => {
    expect(evolutionFunctions).toContain("const ShopSchema = z");
    expect(evolutionFunctions).toContain(".strict();");
    expect(evolutionFunctions).not.toContain("const InstanceSchema");
    expect(evolutionFunctions).toContain("const instanceName = access.instanceName!");
    expect(evolutionConnector).not.toContain('id="instance"');
  });
});

describe("Google Calendar OAuth callback", () => {
  it("uses the registered callback route consistently", () => {
    expect(googleCalendarApi).toContain("`${origin}/auth/callback/google-calendar`");
    expect(googleCalendarApi).not.toContain("`${origin}/api/public/google-calendar/callback`");
  });
});

describe("Dashboard integration health", () => {
  it("does not present hard-coded provider success", () => {
    expect(dashboard).not.toContain('detail="Evolution operacional"');
    expect(dashboard).not.toContain('detail="Sincronização OK"');
    expect(dashboard).not.toContain('detail="Stripe/Woovi ativos"');
    expect(dashboard).not.toContain("+12%");
    expect(dashboard).not.toContain("A taxa de no-show caiu 2%");
    expect(dashboard).not.toContain("Novos Clientes");
    expect(dashboard).toContain("getDashboardIntegrationHealth");
  });

  it("checks live Evolution and real Google connection rows", () => {
    expect(dashboardHealth).toContain("getConnectionState(instance)");
    expect(dashboardHealth).toContain('from("professional_calendar_tokens")');
    expect(dashboardHealth).toContain('eq("kind", "payments")');
  });
});
