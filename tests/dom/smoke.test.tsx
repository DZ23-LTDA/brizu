import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * Smoke do project "dom" — valida que:
 *  1. jsdom está ativo.
 *  2. Testing Library + jest-dom matchers funcionam.
 */
function Hello({ name }: { name: string }) {
  return <h1>Olá, {name}</h1>;
}

describe("smoke:dom", () => {
  it("renderiza um componente React simples", () => {
    render(<Hello name="DZ23" />);
    expect(screen.getByRole("heading", { name: /olá, dz23/i })).toBeInTheDocument();
  });
});
