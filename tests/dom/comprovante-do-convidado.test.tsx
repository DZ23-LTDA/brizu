// @vitest-environment jsdom
// Comprovante para quem pagou SEM conta, na tela do pagamento: o mesmo comprovante da conta, lido pelo
// token de posse. Falha do token (vencido) tem texto claro; a leitura nunca vira "sem comprovante".
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ pedir: vi.fn() }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  pedirComprovanteDoConvidado: (t: string) => api.pedir(t),
}));

const { ComprovanteDoConvidado } = await import("@/components/app/comprovante-do-convidado");
const { AVISO_DO_COMPROVANTE } = await import("@/lib/cliente/comprovante");

const bom = {
  numero: "A1B2C3D4",
  pago_em: "2026-12-25T15:00:00Z",
  valor_centavos: 3000,
  tipo: "sinal",
  estornado_centavos: 0,
  estado: "pago",
  metodo: "PIX",
  moeda: "BRL",
  estabelecimento: "Estúdio Lua",
  servico: "Corte",
  horario: "2026-12-30T17:00:00Z",
  fuso: "America/Sao_Paulo",
};

beforeEach(() => {
  api.pedir.mockReset();
});
afterEach(cleanup);

async function abrir() {
  render(<ComprovanteDoConvidado token="tok-1" />);
  fireEvent.click(screen.getByRole("button", { name: "Comprovante do pagamento" }));
}

describe("ComprovanteDoConvidado", () => {
  it("nada é lido antes do toque; depois mostra o comprovante com a frase única", async () => {
    api.pedir.mockResolvedValue({ comprovantes: [bom] });
    render(<ComprovanteDoConvidado token="tok-1" />);
    expect(api.pedir).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Comprovante do pagamento" }));
    await screen.findByText("A1B2C3D4");
    expect(api.pedir).toHaveBeenCalledWith("tok-1");
    expect(screen.getByText("Estúdio Lua")).toBeTruthy();
    expect(screen.getByText("R$ 30,00")).toBeTruthy();
    expect(screen.getByText(AVISO_DO_COMPROVANTE)).toBeTruthy();
    expect(screen.getByRole("button", { name: /imprimir ou salvar em pdf/i })).toBeTruthy();
  });

  it("razão social e CNPJ aparecem quando vêm", async () => {
    api.pedir.mockResolvedValue({
      comprovantes: [{ ...bom, razao_social: "Lua Estética LTDA", cnpj: "11222333000181" }],
    });
    await abrir();
    await screen.findByText("Lua Estética LTDA");
    expect(screen.getByText("11.222.333/0001-81")).toBeTruthy();
  });

  it("o horário sai no fuso do estabelecimento", async () => {
    // 17:00 UTC = 13:00 em Manaus (UTC-4)
    api.pedir.mockResolvedValue({ comprovantes: [{ ...bom, fuso: "America/Manaus" }] });
    await abrir();
    await screen.findByText("A1B2C3D4");
    expect(screen.getByText(/30\/12\/2026 às 13:00/)).toBeTruthy();
  });

  it("token vencido: texto claro sobre o prazo do navegador", async () => {
    api.pedir.mockRejectedValue(new Error("TOKEN_INVALIDO"));
    await abrir();
    await screen.findByText(/O prazo para ver o comprovante por este navegador acabou/);
  });

  it("falha comum: aviso e tentar de novo lê outra vez", async () => {
    api.pedir
      .mockRejectedValueOnce(new Error("HTTP_503"))
      .mockResolvedValueOnce({ comprovantes: [bom] });
    await abrir();
    await screen.findByText("Não foi possível carregar o comprovante agora.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("A1B2C3D4");
    expect(api.pedir).toHaveBeenCalledTimes(2);
  });

  it("forma inesperada é falha (tentar de novo), nunca 'sem comprovante'", async () => {
    api.pedir.mockResolvedValue({ lixo: 1 });
    await abrir();
    await screen.findByText("Não foi possível carregar o comprovante agora.");
    expect(screen.queryByText(/Não encontramos/)).toBeNull();
  });

  it("resposta atrasada do token anterior não pinta o novo", async () => {
    let atrasada: (v: unknown) => void = () => {};
    api.pedir
      .mockReturnValueOnce(new Promise((r) => (atrasada = r)))
      .mockResolvedValueOnce({ comprovantes: [{ ...bom, numero: "ZZZZ9999" }] });
    const { rerender } = render(<ComprovanteDoConvidado token="tok-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Comprovante do pagamento" }));
    rerender(<ComprovanteDoConvidado token="tok-2" />);
    await screen.findByText("ZZZZ9999");
    await act(async () => atrasada({ comprovantes: [bom] }));
    expect(screen.queryByText("A1B2C3D4")).toBeNull();
    expect(screen.getByText("ZZZZ9999")).toBeTruthy();
  });

  it("fuso fora do padrão cai em São Paulo (a tela não quebra)", async () => {
    api.pedir.mockResolvedValue({ comprovantes: [{ ...bom, fuso: "BRT" }] });
    await abrir();
    await screen.findByText("A1B2C3D4");
    expect(screen.getByText(/30\/12\/2026 às 14:00/)).toBeTruthy(); // 17:00 UTC = 14:00 em São Paulo
  });

  it("sem comprovante no banco (nulo): diz que não encontrou", async () => {
    api.pedir.mockResolvedValue(null);
    await abrir();
    await screen.findByText("Não encontramos o comprovante deste agendamento.");
  });
});
