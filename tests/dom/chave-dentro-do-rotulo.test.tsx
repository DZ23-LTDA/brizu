// Plataforma > lojas: a chave "mostrar na vitrine" fica dentro de um <label> que dá a área de
// toque de 44 px. Tocar no rótulo ou na própria chave tem de alternar uma única vez.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Switch } from "@/components/ui/switch";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

describe("chave dentro do rótulo de toque", () => {
  it("o toque no rótulo e o toque na chave alternam uma vez cada", () => {
    const mudou = vi.fn();
    render(
      <label data-testid="area">
        <Switch aria-label="Mostrar na vitrine" checked={false} onCheckedChange={mudou} />
      </label>,
    );

    fireEvent.click(screen.getByTestId("area"));
    expect(mudou).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("switch", { name: "Mostrar na vitrine" }));
    expect(mudou).toHaveBeenCalledTimes(2);
  });
});
