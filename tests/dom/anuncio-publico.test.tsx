import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnuncioPublico } from "@/components/anuncio-publico";
import { PularParaConteudo } from "@/components/pular-para-conteudo";

/* 1.217: páginas públicas anunciam a troca de tela e têm como pular o cabeçalho. */
const rota = vi.hoisted(() => ({ caminho: "/sou-cliente" }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: rota.caminho } }),
}));

afterEach(() => vi.useRealTimers());

describe("anúncio de troca de tela", () => {
  it("cala na primeira página, anuncia o título da seguinte e deixa o /admin com o dele", () => {
    vi.useFakeTimers();
    rota.caminho = "/sou-cliente";
    const { rerender } = render(<AnuncioPublico />);
    const ir = (caminho: string, titulo: string) => {
      rota.caminho = caminho;
      document.title = titulo;
      rerender(<AnuncioPublico />);
      act(() => void vi.advanceTimersByTime(400));
      return screen.getByRole("status").textContent;
    };
    expect(screen.getByRole("status").textContent).toBe("");
    expect(ir("/loja", "Loja Um")).toBe("Tela: Loja Um");
    expect(ir("/admin/hoje", "Hoje")).toBe("Tela: Loja Um");
    expect(ir("/sou-cliente", "Buscar")).toBe("Tela: Buscar");
  });
});

describe("pular para o conteúdo sem id no main", () => {
  it("leva o foco ao <main> da página", () => {
    render(
      <>
        <PularParaConteudo />
        <main>página</main>
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Pular para o conteúdo" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });
});
