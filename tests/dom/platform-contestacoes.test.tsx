import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Contestações na plataforma (20261124003396): o que pede uma pessoa vem marcado, com o prazo e o dinheiro.
const m = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  listar: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    m.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/platform-contestacoes.functions", () => ({
  platformListarContestacoes: () => m.listar(),
}));

await import("@/routes/_authenticated/platform.contestacoes");

const linha = (extra: Record<string, unknown> = {}) => ({
  contestacao: "dp_1",
  loja_id: "loja-1",
  loja: "Barbearia Prova",
  valor_cents: 2000,
  situacao: "aberta",
  prazo: "2026-12-30T18:00:00Z",
  aberta_em: "2026-12-20T18:00:00Z",
  encerrada_em: null,
  provas_enviadas_em: null,
  tarifa_cents: null,
  repasse: "nao_sai",
  repasse_cents: null,
  motivo: null,
  sem_ficha: false,
  negativo_cents: 0,
  negativo_lido_em: null,
  pede_pessoa: false,
  ...extra,
});
const abrir = (...linhas: unknown[]) => {
  m.listar.mockResolvedValue(linhas);
  const Tela = m.componente!;
  render(<Tela />);
};

beforeEach(() => m.listar.mockReset());
afterEach(cleanup);

describe("contestações na plataforma", () => {
  it("aberta sem provas: valor, estabelecimento, prazo e que nada foi enviado", async () => {
    abrir(linha());
    const item = await screen.findByRole("listitem");
    expect(item.textContent).toMatch(/Barbearia Prova.*R\$\s20,00/);
    expect(item.textContent).toContain("Responder até 30/12/2026 às 15:00");
    expect(item.textContent).toContain("Nenhuma prova enviada");
    expect(item.textContent).toContain("dp_1");
    expect(within(item).queryByText("Pede uma pessoa")).toBeNull();
  });

  it("perdida sem saldo: quanto falta tirar, a tarifa paga pelo Brizu e a conta negativa com a data", async () => {
    abrir(
      linha({
        situacao: "perdida",
        repasse: "sem_saldo",
        repasse_cents: 2000,
        motivo: "sem_saldo",
        tarifa_cents: 1500,
        negativo_cents: 3000,
        negativo_lido_em: "2026-12-27T15:00:00Z",
        pede_pessoa: true,
      }),
    );
    const texto = (await screen.findByRole("listitem")).textContent ?? "";
    expect(texto).toContain("Pede uma pessoa");
    expect(texto).toMatch(/sem saldo para tirar R\$\s20,00/);
    expect(texto).toMatch(/Tarifa paga pelo Brizu: R\$\s15,00/);
    expect(texto).toMatch(/negativa em R\$\s30,00, lida em 27\/12\/2026 às 12:00/);
  });

  it.each([
    ["recusado", /A Stripe recusou/],
    ["taxa_a_conferir", /A taxa devolvida não confere/],
    ["nada_a_reverter", /Não há repasse para tirar/],
  ])("motivo %s: diz o que conferir", async (motivo, texto) => {
    abrir(linha({ situacao: "perdida", repasse: "vai_sair", motivo, pede_pessoa: true }));
    expect((await screen.findByRole("listitem")).textContent).toMatch(texto);
  });

  it("contestação sem cliente ligado: avisa que a conversa não está segura", async () => {
    abrir(linha({ sem_ficha: true }));
    expect((await screen.findByRole("listitem")).textContent).toMatch(/Sem cliente ligado/);
  });

  it("nenhuma contestação: diz isso. Falha: diz que não carregou e oferece tentar de novo", async () => {
    m.listar.mockRejectedValueOnce(new Error("caiu"));
    m.listar.mockResolvedValueOnce([]);
    const Tela = m.componente!;
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível carregar as contestações.");
    expect(screen.queryByText("Nenhuma contestação.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhuma contestação.")).toBeTruthy();
  });
});
