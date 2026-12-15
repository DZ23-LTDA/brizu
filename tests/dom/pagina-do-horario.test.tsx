import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Página /horario#t=…: estados, motivos e ações só depois de um toque. */
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: object) => o }));
const chamar = vi.fn();
vi.mock("@/lib/link-do-horario", async (original) => ({
  ...(await original<typeof import("@/lib/link-do-horario")>()),
  chamarLink: (...a: unknown[]) => chamar(...a),
}));

const { PaginaDoHorario } = await import("@/routes/horario");

const TOKEN = "tokentokentokentokentokentokentoken";
const horario = {
  loja: "Barbearia Dom",
  slug: "dom",
  telefone: "61999990000",
  endereco: "Rua 1",
  bairro: null,
  cidade: "Brasília",
  uf: "DF",
  fuso: "America/Sao_Paulo",
  servico: "Corte",
  profissional: "Mateo",
  inicio: "2099-01-02T16:00:00Z",
  fim: "2099-01-02T16:30:00Z",
  confirmado: false,
  pode_confirmar: true,
  nao_cancela: null,
};
const abrir = async (extra: object = {}, hash = `#t=${TOKEN}`) => {
  window.history.replaceState(null, "", `/horario${hash}`);
  chamar.mockResolvedValueOnce({ situacao: "ok", horario: { ...horario, ...extra } });
  render(<PaginaDoHorario />);
  await act(async () => new Promise((ok) => setTimeout(ok, 0)));
};
const tocar = async (nome: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }));
  });
};

describe("página do horário", () => {
  beforeEach(() => {
    chamar.mockReset();
  });
  afterEach(cleanup);

  it("abrir só lê: mostra o horário, sem agir", async () => {
    await abrir();
    expect(chamar.mock.calls).toEqual([["ver", TOKEN]]);
    expect(screen.getByRole("heading").textContent).toContain("02 de janeiro");
    expect(screen.getByText("Corte com Mateo")).toBeTruthy();
    expect(screen.getByText("Rua 1, Brasília, DF")).toBeTruthy();
    const conversa = screen.getByRole("link", { name: "Falar com a empresa" });
    expect(conversa.getAttribute("href")).toContain("https://wa.me/5561999990000?text=");
  });

  it("toque repetido enquanto o pedido não volta não vira segundo pedido", async () => {
    await abrir();
    chamar.mockReturnValue(new Promise(() => {}));
    const botao = screen.getByRole("button", { name: "Vou comparecer" });
    await act(async () => {
      botao.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      botao.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(chamar).toHaveBeenCalledTimes(2); // o "ver" e um só "confirmar"
  });

  it("motivo que esta versão da página não conhece: ainda explica o que fazer", async () => {
    await abrir({ nao_cancela: "motivo_novo" });
    expect(screen.getByText(/fale com a empresa\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
  });

  it("cancelar pede confirmação antes", async () => {
    await abrir();
    await tocar("Cancelar horário");
    expect(chamar).toHaveBeenCalledTimes(1);
    chamar.mockResolvedValueOnce({ situacao: "cancelado" });
    await tocar("Cancelar horário");
    expect(chamar.mock.calls[1]).toEqual(["cancelar", TOKEN]);
    expect(screen.getByRole("heading", { name: "Horário cancelado" })).toBeTruthy();
  });

  it.each([
    ["janela", /cobra taxa/],
    ["pago_online", /pago pela internet/],
    ["iniciado", /já começou/],
    ["loja_indisponivel", /^Para cancelar este horário, fale com a empresa/],
  ])("%s: explica o motivo, sem botão de cancelar", async (motivo, texto) => {
    await abrir({ nao_cancela: motivo });
    expect(screen.getByText(texto)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
    expect(screen.getByRole("link", { name: "Falar com a empresa" })).toBeTruthy();
  });

  it("a regra mudou depois de aberto: mostra o motivo novo", async () => {
    await abrir();
    await tocar("Cancelar horário");
    chamar
      .mockResolvedValueOnce({ situacao: "recusado", motivo: "janela" })
      .mockResolvedValueOnce({ situacao: "ok", horario: { ...horario, nao_cancela: "janela" } });
    await tocar("Cancelar horário");
    expect(screen.getByText(/cobra taxa/)).toBeTruthy();
  });

  it("confirmar presença", async () => {
    await abrir();
    chamar.mockResolvedValueOnce({
      situacao: "ok",
      horario: { ...horario, confirmado: true, pode_confirmar: false },
    });
    await tocar("Vou comparecer");
    expect(chamar.mock.calls[1]).toEqual(["confirmar", TOKEN]);
    expect(screen.getByText("Presença confirmada. Até lá!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Vou comparecer" })).toBeNull();
  });

  it("loja com telefone fixo: oferece ligar, sem WhatsApp quebrado", async () => {
    await abrir({ telefone: "6133330000", nao_cancela: "janela" });
    expect(screen.queryByRole("link", { name: "Falar com a empresa" })).toBeNull();
    expect(screen.getByRole("link", { name: "Ligar para a empresa" }).getAttribute("href")).toBe(
      "tel:+556133330000",
    );
  });

  it.each(["", "#t=curto"])("endereço %j: link não vale, sem chamar o servidor", async (hash) => {
    window.history.replaceState(null, "", `/horario${hash}`);
    render(<PaginaDoHorario />);
    expect(await screen.findByRole("heading", { name: "Este link não vale mais" })).toBeTruthy();
    expect(chamar).not.toHaveBeenCalled();
  });

  it("falha de rede: oferece tentar de novo", async () => {
    window.history.replaceState(null, "", `/horario#t=${TOKEN}`);
    chamar.mockRejectedValueOnce(new Error("rede"));
    render(<PaginaDoHorario />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    chamar.mockResolvedValueOnce({ situacao: "ok", horario });
    await tocar("Tentar de novo");
    expect(screen.getByText("Corte com Mateo")).toBeTruthy();
  });
});
