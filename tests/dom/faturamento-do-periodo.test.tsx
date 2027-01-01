import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FaturamentoDoPeriodo } from "@/components/admin/faturamento-do-periodo";

/* Gráfico de faturamento do Início (F14b): todos os estados. */
afterEach(cleanup);

const dias = [
  { date: "2026-12-07", amount: 0 },
  { date: "2026-12-08", amount: 120 },
  { date: "2026-12-09", amount: 60 },
];

describe("Faturamento do período", () => {
  it("carregando: esqueleto, sem número", () => {
    render(
      <FaturamentoDoPeriodo dias={null} periodo={7} carregando erro={null} onTentar={() => {}} />,
    );
    expect(screen.getByLabelText("Carregando faturamento")).toBeTruthy();
    expect(screen.queryByText(/R\$/)).toBeNull();
  });

  it("erro: aviso com tentar de novo, nunca R$ 0,00", () => {
    const onTentar = vi.fn();
    render(
      <FaturamentoDoPeriodo
        dias={null}
        periodo={7}
        carregando={false}
        erro="falhou"
        onTentar={onTentar}
      />,
    );
    expect(screen.getByText("Não foi possível carregar o faturamento.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(onTentar).toHaveBeenCalled();
    expect(screen.queryByText(/R\$/)).toBeNull();
  });

  it("sem dados ainda e sem erro: esqueleto, nunca aviso de falha", () => {
    render(
      <FaturamentoDoPeriodo
        dias={null}
        periodo={7}
        carregando={false}
        erro={null}
        onTentar={() => {}}
      />,
    );
    expect(screen.getByLabelText("Carregando faturamento")).toBeTruthy();
    expect(screen.queryByText("Não foi possível carregar o faturamento.")).toBeNull();
  });

  it("vazio: diz que não houve faturamento no período", () => {
    render(
      <FaturamentoDoPeriodo
        dias={[{ date: "2026-12-09", amount: 0 }]}
        periodo={30}
        carregando={false}
        erro={null}
        onTentar={() => {}}
      />,
    );
    expect(screen.getByText("Nenhum faturamento nos últimos 30 dias.")).toBeTruthy();
  });

  it("com dados: total, média, melhor dia e uma barra por dia (fora do leitor de tela)", () => {
    render(
      <FaturamentoDoPeriodo
        dias={dias}
        periodo={7}
        carregando={false}
        erro={null}
        onTentar={() => {}}
      />,
    );
    const texto = (s: string) => s.replace(/\s/g, " ");
    const corpo = texto(document.body.textContent ?? "");
    expect(corpo).toContain("R$ 180,00");
    expect(corpo).toContain("R$ 60,00");
    expect(corpo).toMatch(/Melhor dia.*R\$ 120,00/);
    const barras = screen.getByTestId("faturamento-barras");
    expect(barras.getAttribute("aria-hidden")).toBe("true");
    expect(barras.children).toHaveLength(3);
  });
});
