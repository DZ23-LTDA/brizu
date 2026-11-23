import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd());
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("WhatsApp human operations", () => {
  const migration = read("supabase/migrations/20261009190100_barber_whatsapp_outbox_handoff.sql");
  const inbox = read("src/lib/whatsapp-inbox.functions.ts");
  const handler = read("src/lib/realtime/channel-handlers.server.ts");
  const consumer = read("src/lib/realtime/outbox-consumer.server.ts");

  it("persists a queued reply and its outbox event atomically and idempotently", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_reply");
    expect(migration).toMatch(/INSERT INTO public\.whatsapp_messages[\s\S]*?'queued'/);
    expect(migration).toMatch(/INSERT INTO public\.domain_events[\s\S]*?WHATSAPP_REPLY_REQUESTED/);
    expect(migration).toMatch(/INSERT INTO public\.outbox_events[\s\S]*?'whatsapp'/);
    expect(migration).toContain("ON CONFLICT (id) DO NOTHING");
    expect(inbox).toMatch(/supabase\.rpc\(\s*"enqueue_whatsapp_reply"/);
    expect(inbox).not.toContain('import("./whatsapp-hub.server")');
  });

  it("requires the current staff member to own the human conversation before sending", () => {
    expect(migration).toContain("public.is_shop_staff(_conversation.shop_id, _uid)");
    expect(migration).toContain("_conversation.pipeline_status <> 'human_active'");
    expect(migration).toContain("_conversation.assigned_to IS DISTINCT FROM _uid");
  });

  it("serializes handoff and refuses to steal a conversation from another attendant", () => {
    expect(migration.match(/FOR UPDATE;/g)?.length).toBeGreaterThanOrEqual(3);
    expect(migration).toContain("conversation already assigned");
    expect(migration).toContain("conversation is assigned to another user");
  });

  it("only marks sent after a provider receipt and exposes terminal failure", () => {
    expect(handler).toContain('event.event_type === "WHATSAPP_REPLY_REQUESTED"');
    expect(handler).toContain('status: "sent", external_id: result.id');
    expect(handler).toContain("whatsapp_reply_receipt_persistence_failed");
    expect(consumer).toContain('status: "failed", error');
    expect(consumer).toContain('row.event_type !== "WHATSAPP_REPLY_REQUESTED"');
  });

  it("never returns Meta secret_refs or legacy verify_token to the browser", () => {
    const hub = read("src/lib/whatsapp-hub.functions.ts");
    expect(hub).toContain('.select("provider, kind, enabled, config")');
    expect(hub).not.toContain('.select("*")');
    expect(hub).toContain('jsonString(existing?.config, "verify_token")');
    expect(hub).toContain("only the shop owner can switch WhatsApp providers");
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider");
    expect(migration).toMatch(
      /UPDATE public\.shops[\s\S]*?INSERT INTO public\.whatsapp_audit_logs/,
    );
    expect(migration).toContain("p.secret_refs ->> 'access_token'");
  });

  it("uses assignment ownership for Mine and Queue filters and links human alerts directly", () => {
    const page = read("src/routes/_authenticated/admin/atendimento.tsx");
    const alerts = read("src/components/human-alert-center.tsx");
    expect(page).toContain("c.assigned_to === user.id");
    expect(page).toContain("!c.assigned_to");
    expect(page).toContain(
      "validateSearch: z.object({ conversation: z.string().uuid().optional() })",
    );
    expect(alerts).toContain("search={{ conversation: p.id }}");
  });

  it("allows staff to inspect Evolution status but keeps provider mutations owner-only", () => {
    const evolution = read("src/lib/evolution.functions.ts");
    const statusBlock = evolution.slice(
      evolution.indexOf("export const evolutionStatus"),
      evolution.indexOf("export const evolutionConnect"),
    );
    const historyBlock = evolution.slice(evolution.indexOf("export const evolutionSyncHistory"));
    expect(statusBlock).toContain("resolveEvolutionShopAccess(context.userId, data.shopId, false)");
    expect(historyBlock).toContain(
      "resolveEvolutionShopAccess(context.userId, data.shopId, true, true)",
    );
    expect(historyBlock).not.toContain("data.instance");
  });

  it("does not display a stale connected status when the Evolution probe is down", () => {
    const hub = read("src/lib/whatsapp-hub.functions.ts");
    const statusBlock = hub.slice(
      hub.indexOf("export const getWhatsAppStatus"),
      hub.indexOf("export const switchWhatsAppProvider"),
    );
    expect(statusBlock).toContain('import("@/lib/quest/whatsapp.server")');
    expect(statusBlock).toContain('live.state === "CONNECTED"');
    expect(statusBlock).toContain('liveStatus = "disconnected"');
    expect(statusBlock).toContain("status: liveStatus ?? shop.whatsapp_status");
  });

  it("routes UI and HTTP disconnect through the same fenced hub operation", () => {
    const evolution = read("src/lib/evolution.functions.ts");
    const logoutBlock = evolution.slice(
      evolution.indexOf("export const evolutionLogout"),
      evolution.indexOf("type EvoContact"),
    );
    const disconnectRoute = read("src/routes/api/shops/$shopId/whatsapp/evolution/disconnect.ts");
    expect(logoutBlock).toContain('import("@/lib/quest/whatsapp.server")');
    expect(logoutBlock).toContain("disconnectEvolution(data.shopId, context.userId)");
    expect(logoutBlock).not.toContain("logoutInstance");
    expect(disconnectRoute).toContain("hub.disconnectEvolution(params.shopId, ctx.userId)");
    expect(disconnectRoute).toContain("status: 409");
  });

  it("never accepts whatsapp status from the browser", () => {
    const evolution = read("src/lib/evolution.functions.ts");
    const platform = read("src/lib/platform-ops.functions.ts");
    const platformPage = read("src/routes/_authenticated/platform.whatsapp.tsx");
    expect(evolution).not.toContain("evolutionSyncShop");
    const resetBlock = platform.slice(
      platform.indexOf("export const platformWhatsAppResetStatus"),
      platform.indexOf("const PLAN_PRICES_CENTS"),
    );
    expect(resetBlock).not.toContain("data.status");
    expect(resetBlock).toContain("getEvolutionStatus(data.shop_id)");
    expect(platformPage).not.toContain('status: "connected"');
    expect(platformPage).not.toContain('status: "disconnected"');
  });

  it("provider switching no longer writes Evolution status outside the fence", () => {
    const fenceMigration = read(
      "supabase/migrations/20261009230000_evolution_instance_operation_lease.sql",
    );
    const switchBlock = fenceMigration.slice(
      fenceMigration.lastIndexOf("CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider"),
    );
    expect(switchBlock).toContain("SET active_whatsapp_provider = _provider");
    expect(switchBlock).not.toContain("whatsapp_status");
  });

  it("observes stale connection webhooks without writing shop status", () => {
    const webhook = read("src/routes/api/public/evolution-webhook/$instanceId.ts");
    const connectionBlock = webhook.slice(
      webhook.indexOf("function processConnectionUpdate"),
      webhook.indexOf("async function processMessagesUpdate"),
    );
    expect(connectionBlock).toContain("connection.update observado");
    expect(connectionBlock).not.toContain('.from("shops")');
    expect(connectionBlock).not.toContain("whatsapp_status");
  });

  it("does not pre-gate realtime delivery on cached whatsapp_status", () => {
    expect(handler).not.toContain('.select("whatsapp_status")');
    expect(handler).toContain("O transporte consulta o provider vivo");
  });
});
