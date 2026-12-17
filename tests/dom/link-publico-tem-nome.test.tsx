import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublicBookingLink } from "@/components/shop/public-booking-link";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

describe("campo do link público", () => {
  it("leva o nome do texto visível que a tela indicar, sem rótulo repetido", () => {
    render(
      <>
        <h2 id="titulo">Vitrine da loja</h2>
        <PublicBookingLink slug="minha-loja" rotuladoPor="titulo" />
      </>,
    );
    const campo = screen.getByRole("textbox", { name: "Vitrine da loja" });
    expect((campo as HTMLInputElement).value).toContain("/minha-loja");
    expect(screen.getAllByText("Vitrine da loja")).toHaveLength(1);
  });
});
