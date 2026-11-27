/**
 * Pedido de atendente humano: o toast é só da HumanAlertCenter. A
 * NotificationCenter, montada ao lado no painel, lista o pedido no sino mas não
 * dispara outro toast (bug 5 do diagnóstico de desemaranho).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn() } }));

vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ active: { shopId: "s1" } }),
}));
vi.mock("@/hooks/use-current-shop", () => ({
  useCurrentShop: () => ({ shop: { id: "s1" } }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const pedido = {
    id: "c1",
    phone: "5561999990000",
    contact_name: "Maria",
    last_message_preview: "quero falar com alguém",
    human_requested_at: new Date().toISOString(),
    priority: "normal",
  };
  const consulta: Record<string, unknown> = {};
  for (const k of ["select", "eq", "neq", "gt", "gte", "lte", "in", "order"]) {
    consulta[k] = () => consulta;
  }
  consulta.limit = async () => ({ data: [pedido], error: null });
  consulta.maybeSingle = async () => ({ data: null, error: null });
  consulta.then = (ok: (v: unknown) => unknown) => ok({ count: 0, data: [], error: null });
  return {
    supabase: {
      from: () => consulta,
      auth: { getUser: async () => ({ data: { user: null } }) },
    },
  };
});

import { NotificationCenter } from "@/components/notification-center";

describe("NotificationCenter", () => {
  it("mostra o pedido no sino sem disparar toast", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NotificationCenter />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Notificações \(\d+\)/ })).toBeTruthy(),
    );
    expect(m.toast.warning).not.toHaveBeenCalled();
  });
});
