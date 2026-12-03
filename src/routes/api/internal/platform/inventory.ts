import { timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";

type InventoryRow = {
  id: string;
  name: string;
  vertical: string;
  status: string;
  services: number;
  professionals: number;
};

type InventoryRpcClient = {
  rpc(functionName: string): Promise<{ data: unknown; error: { code?: string } | null }>;
};

function authorized(request: Request): boolean {
  const expected = process.env.DZ23_PLATFORM_INVENTORY_TOKEN?.trim();
  const header = request.headers.get("authorization") ?? "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!expected || !supplied) return false;

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/internal/platform/inventory")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!authorized(request)) return new Response("Unauthorized", { status: 401 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // A migration introduz esta função; os tipos gerados só serão atualizados
        // depois que a migration for aplicada em homologação.
        const { data, error } = await (supabaseAdmin as unknown as InventoryRpcClient).rpc(
          "dz23_platform_inventory",
        );
        if (error) {
          console.error("[platform-inventory] unable to read constrained inventory", error.code);
          return Response.json({ ok: false, error: "inventory_unavailable" }, { status: 503 });
        }

        const parsedRows = Array.isArray(data) ? data.map(toInventoryRow) : null;
        if (!parsedRows || parsedRows.some((row) => row === null)) {
          console.error("[platform-inventory] constrained inventory returned an invalid row");
          return Response.json({ ok: false, error: "inventory_unavailable" }, { status: 503 });
        }
        const shops = parsedRows as InventoryRow[];

        return Response.json({ contractVersion: "2026-11-22", product: "barber", shops });
      },
    },
  },
});

function toInventoryRow(value: unknown): InventoryRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    row.id.length === 0 ||
    typeof row.name !== "string" ||
    row.name.trim().length === 0 ||
    row.vertical !== "barbearia" ||
    typeof row.status !== "string" ||
    row.status.trim().length === 0 ||
    !isCount(row.services) ||
    !isCount(row.professionals)
  ) {
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    vertical: row.vertical,
    status: row.status,
    services: row.services,
    professionals: row.professionals,
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
