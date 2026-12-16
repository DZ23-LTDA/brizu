// Mascote do botão de suporte: imagem parada por padrão; o aceno em vídeo só onde há suporte e
// ninguém pediu menos movimento ou economia de dados. Esc fecha o balão.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: { matches: never[] }) => unknown }) =>
    select({ matches: [] }),
}));

const { FloatingWhatsApp } = await import("@/components/public/FloatingWhatsApp");
const { MascoteSofia } = await import("@/components/public/MascoteSofia");

let menosMovimento = false;
beforeEach(() => {
  menosMovimento = false;
  window.matchMedia = ((q: string) => ({
    matches: q.includes("reduced-motion") && menosMovimento,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const video = (c: HTMLElement) => c.querySelector("video");

describe("mascote Sofia", () => {
  it("acena uma vez e volta para a imagem parada", () => {
    const { container } = render(<MascoteSofia />);
    expect(video(container)?.getAttribute("src")).toBe("/sofia/acenando.webm");

    fireEvent.ended(video(container)!);
    expect(video(container)).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/sofia/parada.webp");
  });

  it("com menos movimento pedido, nem baixa o vídeo", () => {
    menosMovimento = true;
    const { container } = render(<MascoteSofia />);
    expect(video(container)).toBeNull();
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("navegador sem suporte ao vídeo fica com a imagem", () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    const { container } = render(<MascoteSofia />);
    expect(video(container)).toBeNull();
  });

  it("Esc fecha o balão e o botão continua", () => {
    vi.useFakeTimers();
    render(<FloatingWhatsApp />);
    act(() => vi.advanceTimersByTime(3000));
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("Sofia · Suporte Online")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("Sofia · Suporte Online")).toBeNull();
    expect(screen.getByRole("link", { name: "Falar com a Sofia no WhatsApp" })).toBeTruthy();
  });
});
