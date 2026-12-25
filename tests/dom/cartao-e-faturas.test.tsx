import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CartaoEFaturas } from "@/components/assinatura/cartao-e-faturas";

afterEach(cleanup);

const base = {
  cobranca: undefined,
  acesso: "FULL",
  falhou: false,
  tentando: false,
  onTentarDeNovo: vi.fn(),
  abrindo: false,
  onAbrir: vi.fn(),
};

describe("Cartão e faturas", () => {
  it("pagando: o botão tem nome claro e abre; abrindo, trava", () => {
    const onAbrir = vi.fn();
    const cobranca = {
      situacao: "com_cadastro",
      assinatura: "active",
      cancelaNoFim: false,
    } as const;
    const { rerender } = render(<CartaoEFaturas {...base} cobranca={cobranca} onAbrir={onAbrir} />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir cartão e faturas" }));
    expect(onAbrir).toHaveBeenCalledTimes(1);
    rerender(<CartaoEFaturas {...base} cobranca={cobranca} onAbrir={onAbrir} abrindo />);
    expect(screen.getByRole("button")).toHaveProperty("disabled", true);
  });

  it("plano liberado pela equipe: explica e não mostra botão", () => {
    render(<CartaoEFaturas {...base} cobranca={{ situacao: "sem_cadastro", origem: "manual" }} />);
    expect(screen.getByText(/liberado pela equipe do Brizu/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("leitura que falha: avisa e deixa tentar de novo, sem dizer que não há cartão", () => {
    const onTentarDeNovo = vi.fn();
    render(<CartaoEFaturas {...base} falhou onTentarDeNovo={onTentarDeNovo} />);
    expect(screen.getByRole("alert").textContent).not.toMatch(/não há cartão/i);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(onTentarDeNovo).toHaveBeenCalledTimes(1);
  });

  it("carregando: anuncia e não mostra botão", () => {
    render(<CartaoEFaturas {...base} />);
    expect(screen.getByRole("status", { name: "Carregando cartão e faturas" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
