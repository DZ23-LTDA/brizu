import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MarketplaceLoading } from "@/components/marketplace/marketplace-states";

afterEach(cleanup);

describe("carregamento da vitrine", () => {
  it("reserva a capa 16:9 do cartão real e anuncia uma vez só", () => {
    render(<MarketplaceLoading count={3} />);
    const cartoes = screen.getAllByTestId("esqueleto-de-estabelecimento");
    expect(cartoes).toHaveLength(3);
    expect(cartoes[0].firstElementChild).toHaveClass("aspect-[16/9]");
    expect(cartoes[0]).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Carregando estabelecimentos…")).toBeInTheDocument();
  });
});
