import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoricoRecente } from "@/components/assinatura/historico-recente";

afterEach(cleanup);

function montar(extra: Partial<Parameters<typeof HistoricoRecente>[0]> = {}) {
  const props: Parameters<typeof HistoricoRecente>[0] = {
    cartao: { situacao: "ok", cobrancas: [] },
    carregando: false,
    falhou: false,
    tentando: false,
    onTentarDeNovo: vi.fn(),
    pix: [],
    fuso: "America/Sao_Paulo",
    abrindo: false,
    ...extra,
  };
  render(<HistoricoRecente {...props} />);
  return props;
}

const cobranca = {
  id: "in_1",
  quando: "2026-12-15T12:00:00Z",
  valorCentavos: 10990,
  moeda: "brl",
  link: "https://invoice.stripe.com/x",
};

describe("Histórico Recente", () => {
  it("cobrança recusada: texto, fatura em nova aba e caminho para Cartão e faturas", () => {
    const onRegularizar = vi.fn();
    montar({
      cartao: { situacao: "ok", cobrancas: [{ ...cobranca, situacao: "recusada" }] },
      onRegularizar,
    });
    expect(screen.getByText("Pagamento recusado")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Ver fatura" });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByRole("button", { name: "Cartão e faturas" }));
    expect(onRegularizar).toHaveBeenCalled();
    expect(screen.queryByText("Nenhuma transação encontrada.")).toBeNull();
  });

  it("paga: sem botão de regularizar", () => {
    montar({
      cartao: { situacao: "ok", cobrancas: [{ ...cobranca, situacao: "paga" }] },
      onRegularizar: vi.fn(),
    });
    expect(screen.getByText("Pago")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cartão e faturas" })).toBeNull();
  });

  it("quem não contratou lê o motivo, não 'Nenhuma transação'", () => {
    montar({ cartao: { situacao: "so_quem_contratou" } });
    expect(screen.getByText("As faturas aparecem só para quem contratou o plano.")).toBeTruthy();
    expect(screen.queryByText("Nenhuma transação encontrada.")).toBeNull();
  });

  it("falha: diz que falhou e tenta de novo; carregando: não afirma vazio", () => {
    const props = montar({ cartao: undefined, falhou: true });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(props.onTentarDeNovo).toHaveBeenCalled();
    expect(screen.queryByText("Nenhuma transação encontrada.")).toBeNull();
    cleanup();
    montar({ cartao: undefined, carregando: true });
    expect(screen.getByRole("status", { name: "Carregando cobranças" })).toBeTruthy();
    expect(screen.queryByText("Nenhuma transação encontrada.")).toBeNull();
  });
});
