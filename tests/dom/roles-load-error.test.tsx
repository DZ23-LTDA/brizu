import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RolesLoadError } from "@/components/rbac/roles-load-error";

describe("falha ao carregar papéis", () => {
  it("mantém a sessão explícita e oferece nova tentativa", () => {
    const retry = vi.fn();
    render(<RolesLoadError onRetry={retry} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Sua sessão continua ativa");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
