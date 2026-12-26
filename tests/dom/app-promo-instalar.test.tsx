import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  estado: "manual" as "instalado" | "pronto" | "ios" | "manual",
  instalar: vi.fn(async () => true),
}));

vi.mock("@/lib/infra/pwa-install", () => ({
  usePwaInstall: () => mocks.estado,
  instalarApp: mocks.instalar,
}));

import { AppPromoSection } from "@/components/marketing/app-promo-section";

const botao = () => screen.getByRole("button", { name: /instalar o app agora/i });

describe("AppPromoSection: instalar o app pelo navegador", () => {
  beforeEach(() => {
    mocks.instalar.mockClear();
  });

  it("com instalação nativa disponível, um toque chama o diálogo do navegador", () => {
    mocks.estado = "pronto";
    render(<AppPromoSection logo={null} />);
    fireEvent.click(botao());
    expect(mocks.instalar).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Compartilhar/)).toBeNull();
  });

  it("no iPhone mostra o passo a passo do Safari, sem fingir instalar", () => {
    mocks.estado = "ios";
    render(<AppPromoSection logo={null} />);
    expect(botao()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(botao());
    expect(mocks.instalar).not.toHaveBeenCalled();
    expect(botao()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Adicionar à Tela de Início")).toBeInTheDocument();
  });

  it("em navegador sem diálogo nativo explica o caminho pelo menu", () => {
    mocks.estado = "manual";
    render(<AppPromoSection logo={null} />);
    fireEvent.click(botao());
    expect(mocks.instalar).not.toHaveBeenCalled();
    expect(screen.getByText("Instalar app")).toBeInTheDocument();
  });

  it("já instalado não oferece instalar de novo", () => {
    mocks.estado = "instalado";
    render(<AppPromoSection logo={null} />);
    expect(screen.queryByRole("button", { name: /instalar o app agora/i })).toBeNull();
    expect(screen.getByText(/já está usando o app Brizu/)).toBeInTheDocument();
  });
});
