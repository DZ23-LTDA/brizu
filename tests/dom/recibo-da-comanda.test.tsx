// @vitest-environment jsdom
/** Recibo da comanda (item 1.112): situação de agora, sem recibo quando as devoluções não são lidas. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  devolucoes: vi.fn(),
  online: vi.fn(),
}));
vi.mock("@/lib/financeiro/devolver-no-balcao", () => ({ lerDevolucoes: banco.devolucoes }));
vi.mock("@/lib/cliente/comprovante", () => ({ lerComprovantePelaEquipe: banco.online }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ReciboDaComanda } from "@/components/comandas/recibo-da-comanda";
import type { ComandaDoRecibo } from "@/lib/financeiro/recibo-da-comanda";

const COMANDA: ComandaDoRecibo = {
  id: "abcdef12-0000-4000-8000-000000000000",
  agendamentoId: "ag-1",
  fechadaEm: "2026-12-20T15:00:00Z",
  cliente: "Ana",
  profissional: "Bia",
  itens: [{ nome: "Corte", quantidade: 1, totalCentavos: 6000 }],
  totalCentavos: 5000,
  descontoCentavos: 1000,
  pagoOnlineCentavos: 2000,
  forma: "pix",
};

const devolucao = (centavos: number, desfeitaEm: string | null = null) => ({
  id: String(centavos),
  centavos,
  forma: "cash",
  desfeitaEm,
});

function abrir(comanda = COMANDA) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ReciboDaComanda
        comanda={comanda}
        estabelecimento="Salão da Bia"
        fuso="America/Sao_Paulo"
        acesso="u:owner"
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recibo" }));
}
const texto = () => (screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ");

beforeEach(() => {
  banco.devolucoes.mockResolvedValue({ devolucoes: [] });
  banco.online.mockResolvedValue({ ok: true, comprovantes: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("recibo da comanda", () => {
  it("mostra itens, desconto, total, o que foi online e no local, e que não é nota fiscal", async () => {
    abrir();
    await screen.findByText("Total");
    const t = texto();
    expect(t).toContain("Salão da Bia");
    expect(t).toContain("Comanda #abcdef12, fechada em 20/12/2026 às 12:00");
    expect(t).toContain("1× CorteR$ 60,00");
    expect(t).toContain("SubtotalR$ 60,00DescontoR$ 10,00TotalR$ 50,00");
    expect(t).toContain("Pago pela internetR$ 20,00Pago no local (PIX)R$ 30,00");
    expect(t).toMatch(/Emitido em .* Este recibo não é nota fiscal\./);
  });

  it("mostra a situação de agora: devolvido e estornado; devolução desfeita não entra", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [devolucao(700), devolucao(900, "2026-12-21T10:00:00Z")],
    });
    banco.online.mockResolvedValue({
      ok: true,
      comprovantes: [{ estornadoCentavos: 500, emAndamentoCentavos: 300 }],
    });
    abrir();
    await screen.findByText("Total");
    const t = texto();
    expect(t).toContain("Devolvido no local (Dinheiro)R$ 7,00");
    expect(t).not.toContain("R$ 9,00");
    expect(t).toContain("Estornado pela internetR$ 5,00Devolução pela internet pedidaR$ 3,00");
  });

  it("sem conseguir ler as devoluções, não há recibo", async () => {
    banco.devolucoes.mockRejectedValue(new Error("rede"));
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(texto()).not.toContain("Total");
    expect(screen.queryByRole("button", { name: /Imprimir/ })).toBeNull();
  });

  it("pago pela internet e estornos não lidos: não há recibo", async () => {
    banco.online.mockResolvedValue({ ok: false });
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(texto()).not.toContain("Pago pela internet");
  });

  it("pago pela internet sem atendimento ligado: não há como conferir, não há recibo", async () => {
    abrir({ ...COMANDA, agendamentoId: null });
    await screen.findByText(/o recibo não foi gerado/);
    expect(banco.online).not.toHaveBeenCalled();
  });

  it("tudo no local: não consulta a internet nem fala em pagamento online", async () => {
    abrir({ ...COMANDA, pagoOnlineCentavos: 0, descontoCentavos: 0 });
    await screen.findByText("Total");
    expect(banco.online).not.toHaveBeenCalled();
    expect(texto()).toContain("TotalR$ 50,00Pago no local (PIX)R$ 50,00");
    expect(texto()).not.toContain("pela internet");
  });
});
