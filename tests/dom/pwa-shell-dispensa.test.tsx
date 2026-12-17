import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: "/admin/hoje" } }),
}));
vi.mock("@/lib/infra/pwa-register", () => ({ registerPwa: vi.fn() }));
vi.mock("@/lib/infra/pwa-install", () => ({
  usePwaInstall: () => "pronto",
  instalarApp: vi.fn(),
  iniciarCapturaInstalacao: vi.fn(),
  estaInstalado: () => false,
  ehIos: () => false,
}));

import { PwaShell } from "@/components/pwa/PwaShell";

describe("PwaShell: fechar o banner de instalação", () => {
  beforeEach(() => sessionStorage.clear());

  it("depois de fechado, não volta ao remontar na mesma sessão", () => {
    const { unmount } = render(<PwaShell />);
    expect(screen.getByText("Instalar painel de gestão")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByText("Instalar painel de gestão")).toBeNull();

    unmount();
    render(<PwaShell />);
    expect(screen.queryByText("Instalar painel de gestão")).toBeNull();
  });
});
