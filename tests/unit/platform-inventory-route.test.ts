import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Context = { request: Request };
const state = vi.hoisted(() => ({
  get: async (_context: Context): Promise<Response> => {
    throw new Error("Route not registered");
  },
  rpc: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { server: { handlers: { GET: typeof state.get } } }) => {
    state.get = options.server.handlers.GET;
    return options;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: state.rpc } }));

await import("@/routes/api/internal/platform/inventory");

function request(token?: string): Request {
  return new Request("https://barber.test/api/internal/platform/inventory", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

describe("Barber platform inventory route", () => {
  const token = "platform-inventory-test-token-longer-than-32-characters";

  beforeEach(() => {
    vi.stubEnv("DZ23_PLATFORM_INVENTORY_TOKEN", token);
    state.rpc.mockReset();
    state.rpc.mockResolvedValue({
      data: [
        {
          id: "shop-1",
          name: "Barbearia QA",
          vertical: "barbearia",
          status: "active",
          services: 2,
          professionals: 1,
        },
      ],
      error: null,
    });
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "wrong-service-token"])(
    "rejects absent or invalid service bearer before querying Supabase",
    async (supplied) => {
      expect((await state.get({ request: request(supplied) })).status).toBe(401);
      expect(state.rpc).not.toHaveBeenCalled();
    },
  );

  it("returns only the constrained inventory projection to the authorized Core service", async () => {
    const response = await state.get({ request: request(token) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("dz23_platform_inventory");
    expect(body).toEqual({
      contractVersion: "2026-11-22",
      product: "barber",
      shops: [
        {
          id: "shop-1",
          name: "Barbearia QA",
          vertical: "barbearia",
          status: "active",
          services: 2,
          professionals: 1,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("phone");
    expect(JSON.stringify(body)).not.toContain("owner_id");
  });

  it.each([
    { id: "shop-1", name: "missing fields" },
    {
      id: "shop-1",
      name: "Barbearia QA",
      vertical: "barbearia",
      status: "active",
      services: undefined,
      professionals: 1,
    },
    {
      id: "shop-1",
      name: "Barbearia QA",
      vertical: "salao",
      status: "active",
      services: 2,
      professionals: 1,
    },
    {
      id: "shop-1",
      name: "Barbearia QA",
      vertical: "barbearia",
      status: "active",
      services: -1,
      professionals: 1,
    },
  ])(
    "fails closed instead of fabricating an inventory row from invalid RPC data",
    async (invalidRow) => {
      state.rpc.mockResolvedValue({ data: [invalidRow], error: null });

      expect((await state.get({ request: request(token) })).status).toBe(503);
    },
  );
});
