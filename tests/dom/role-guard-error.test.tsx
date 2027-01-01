import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), retry: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  Link: () => null,
  Outlet: () => null,
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/hooks/use-role", () => ({
  rolePath: () => "/app",
  useRoles: () => ({
    primary: null,
    roles: [],
    loading: false,
    error: new Error("offline"),
    retry: mocks.retry,
  }),
}));

import { RoleGuardLayout } from "@/components/rbac/role-guard-layout";

describe("RoleGuardLayout", () => {
  it("mostra recuperação sem redirecionar uma sessão cuja leitura de papéis falhou", () => {
    render(<RoleGuardLayout allow={["owner"]} title="Admin" nav={[]} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Sua sessão continua ativa");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
