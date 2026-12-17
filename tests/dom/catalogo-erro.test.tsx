import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invalidate: vi.fn(),
  report: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate: mocks.invalidate }),
}));
vi.mock("@/lib/infra/lovable-error-reporting", () => ({ reportLovableError: mocks.report }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: mocks.logError, info: vi.fn(), warn: vi.fn() },
}));
vi.mock("@/components/public/public-header", () => ({ PublicHeader: () => null }));
vi.mock("@/components/public/public-footer", () => ({ PublicFooter: () => null }));

import { CatalogErro } from "@/components/catalog/catalogo-erro";

describe("Busca de estabelecimentos: tela de erro", () => {
  beforeEach(() => {
    mocks.invalidate.mockReset();
    mocks.report.mockReset();
    mocks.logError.mockReset();
  });

  it("registra a falha e mostra como tentar de novo", () => {
    render(<CatalogErro error={new Error("catalog_search_failed")} reset={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Não conseguimos carregar a busca agora");
    expect(mocks.report).toHaveBeenCalledWith(expect.any(Error), {
      boundary: "sou_cliente_catalog",
    });
  });

  it("tentar de novo revalida e zera a boundary", async () => {
    mocks.invalidate.mockResolvedValueOnce(undefined);
    const reset = vi.fn();
    render(<CatalogErro error={new Error("x")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(reset).toHaveBeenCalledOnce());
    expect(mocks.invalidate).toHaveBeenCalledOnce();
  });

  it("tentar de novo que falha ainda zera a boundary, sem rejeição solta", async () => {
    mocks.invalidate.mockRejectedValueOnce(new Error("de novo fora"));
    const reset = vi.fn();
    render(<CatalogErro error={new Error("x")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(screen.getByRole("button", { name: "Tentando…" })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Tentar de novo" })).not.toBeDisabled(),
    );
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalledWith("Catalog retry failed", expect.any(Error));
  });
});
