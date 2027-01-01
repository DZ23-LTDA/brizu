import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

/* 20261124003515: registro sem autor não some da tela nem ganha um autor inventado. */
const m = vi.hoisted(() => ({ componente: null as null | (() => ReactNode) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    m.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/platform-ops.functions", () => ({
  platformSecurityOverview: async () => ({
    totals: { events: 2, sensitive: 2, banned: 0 },
    suspicious_ips: [],
    banned_users: [],
    sensitive: [
      { id: "1", action: "user.banned", created_at: "2026-12-01T12:00:00Z", actor_id: "abcdefgh1" },
      { id: "2", action: "shop.change_owner", created_at: "2026-12-01T12:00:00Z", actor_id: null },
    ],
  }),
}));
await import("@/routes/_authenticated/platform.security");

it("diz quem fez quando sabe, e 'Sem autor identificado' quando não sabe", async () => {
  const Tela = m.componente!;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Tela />
    </QueryClientProvider>,
  );
  expect((await screen.findByText("Conta bloqueada")).parentElement).toHaveTextContent("abcdefgh");
  expect(screen.getByText("Dono do estabelecimento trocado").parentElement).toHaveTextContent(
    "Sem autor identificado",
  );
});
