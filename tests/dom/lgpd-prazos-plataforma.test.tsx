import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Prazos de retenção da LGPD (F4.2) na plataforma: só a dona vê e muda. Estados:
// carregando, erro com tentar de novo, sem permissão, vazio e pronto. Salvar
// sem aprovar guarda a proposta; aprovar pede confirmação (apaga de vez o que
// venceu) e manda o número digitado; campo inválido não deixa salvar.

const mocks = vi.hoisted(() => ({
  listar: vi.fn(),
  definir: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/lgpd/prazos.functions", () => ({
  listarPrazosDeRetencao: mocks.listar,
  definirPrazoDeRetencao: mocks.definir,
  MESES_MINIMO: 1,
  MESES_MAXIMO: 240,
  PRAZO_SEM_PERMISSAO: "Só a dona da plataforma pode ver e mudar os prazos.",
  PRAZO_INVALIDO: "O prazo precisa ser um número inteiro de 1 a 240 meses.",
  FALHA_PRAZO: "Não conseguimos ler ou salvar os prazos agora. Tente de novo.",
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));

import { PrazosDeRetencao } from "@/components/platform/prazos-de-retencao";
import { mesesDoCampo } from "@/lib/lgpd/textos-dos-prazos";

const PROPOSTO = {
  categoria: "registros_tecnicos" as const,
  meses: 60,
  situacao: "proposto" as const,
  aprovado_em: null,
  aprovado_por_email: null,
  atualizado_em: "2026-12-16T09:00:00Z",
};
const APROVADO = {
  categoria: "pedidos_lgpd_encerrados" as const,
  meses: 24,
  situacao: "aprovado" as const,
  aprovado_em: "2026-12-16T10:00:00Z",
  aprovado_por_email: "dona@brizu.test",
  atualizado_em: "2026-12-16T10:00:00Z",
};

beforeEach(() => {
  for (const f of Object.values(mocks)) f.mockReset();
});
afterEach(() => cleanup());

function cartao(titulo: string): HTMLElement {
  return screen.getByRole("heading", { name: titulo }).closest("li") as HTMLElement;
}

describe("PrazosDeRetencao", () => {
  it("carregando, depois as duas categorias com a situação de cada uma", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.listar.mockReturnValue(new Promise((r) => (soltar = r)));
    render(<PrazosDeRetencao />);
    expect(screen.getByText(/Carregando os prazos/)).toBeTruthy();
    soltar([PROPOSTO, APROVADO]);
    const tecnicos = await screen.findByRole("heading", {
      name: "Registros técnicos e consentimentos",
    });
    expect(tecnicos).toBeTruthy();
    const c1 = cartao("Registros técnicos e consentimentos");
    expect(within(c1).getByText("Proposta, não aprovado")).toBeTruthy();
    expect(within(c1).getByText(/nada desta categoria é apagado/)).toBeTruthy();
    const c2 = cartao("Pedidos LGPD encerrados");
    expect(within(c2).getByText("Aprovado")).toBeTruthy();
    expect(
      within(c2).getByText(/Em vigor: 24 meses\. Aprovado em 16\/12\/2026 por dona@brizu\.test/),
    ).toBeTruthy();
    expect(within(c2).getByText("Equivale a 2 anos.")).toBeTruthy();
  });

  it("erro com tentar de novo", async () => {
    mocks.listar
      .mockRejectedValueOnce(
        new Error("Não conseguimos ler ou salvar os prazos agora. Tente de novo."),
      )
      .mockResolvedValueOnce([]);
    render(<PrazosDeRetencao />);
    await waitFor(() =>
      expect(
        screen.getByText("Não conseguimos ler ou salvar os prazos agora. Tente de novo."),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Tentar carregar os prazos de novo" }));
    await waitFor(() => expect(screen.getByText("Nenhum prazo cadastrado.")).toBeTruthy());
  });

  it("sem permissão não mostra prazos nem botões", async () => {
    mocks.listar.mockRejectedValue(
      new Error("Só a dona da plataforma pode ver e mudar os prazos."),
    );
    render(<PrazosDeRetencao />);
    await waitFor(() =>
      expect(screen.getByText("Só a dona da plataforma pode ver e mudar os prazos.")).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: /Aprovar/ })).toBeNull();
  });

  it("aprovar pede confirmação e manda o número digitado", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO]);
    mocks.definir.mockResolvedValue({ ...PROPOSTO, situacao: "aprovado", aprovado_em: "x" });
    render(<PrazosDeRetencao />);
    const campo = await screen.findByLabelText("Prazo em meses");
    fireEvent.change(campo, { target: { value: "72" } });
    fireEvent.click(screen.getByRole("button", { name: "Aprovar 72 meses" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/apagado de vez, em todos os estabelecimentos/)).toBeTruthy();
    expect(mocks.definir).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Aprovar prazo" }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { categoria: "registros_tecnicos", meses: 72, aprovar: true },
      }),
    );
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith(expect.stringContaining("aprovado")),
    );
    expect(mocks.listar).toHaveBeenCalledTimes(2);
  });

  it("voltar na confirmação não aprova nada", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO]);
    render(<PrazosDeRetencao />);
    fireEvent.click(await screen.findByRole("button", { name: "Aprovar 60 meses" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Voltar" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.definir).not.toHaveBeenCalled();
  });

  it("proposta por cima de prazo aprovado pede confirmação de suspender", async () => {
    mocks.listar.mockResolvedValue([APROVADO]);
    mocks.definir.mockResolvedValue({
      ...APROVADO,
      meses: 36,
      situacao: "proposto",
      aprovado_em: null,
    });
    render(<PrazosDeRetencao />);
    const salvar = await screen.findByRole("button", { name: "Salvar como proposta" });
    // aprovado e sem mudança: salvar e aprovar ficam desligados (salvar igual não revoga)
    expect(salvar.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Aprovar 24 meses" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText("Prazo em meses"), { target: { value: "36" } });
    fireEvent.click(salvar);
    const dialogo = await screen.findByRole("alertdialog");
    expect(
      within(dialogo).getByText(/a rotina diária para de apagar nesta categoria/),
    ).toBeTruthy();
    expect(mocks.definir).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Suspender e salvar proposta" }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { categoria: "pedidos_lgpd_encerrados", meses: 36, aprovar: false },
      }),
    );
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith(expect.stringContaining("Nada é apagado")),
    );
  });

  it("proposta por cima de proposta salva direto, sem confirmação", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO]);
    mocks.definir.mockResolvedValue({ ...PROPOSTO, meses: 48 });
    render(<PrazosDeRetencao />);
    fireEvent.change(await screen.findByLabelText("Prazo em meses"), { target: { value: "48" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar como proposta" }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { categoria: "registros_tecnicos", meses: 48, aprovar: false },
      }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("salvar uma categoria não apaga o que foi digitado na outra", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO, APROVADO]);
    let soltar: (v: unknown) => void = () => {};
    mocks.definir.mockReturnValue(new Promise((r) => (soltar = r)));
    render(<PrazosDeRetencao />);
    await screen.findByRole("heading", { name: "Registros técnicos e consentimentos" });
    const c1 = cartao("Registros técnicos e consentimentos");
    const c2 = cartao("Pedidos LGPD encerrados");
    fireEvent.change(within(c2).getByLabelText("Prazo em meses"), { target: { value: "36" } });
    fireEvent.change(within(c1).getByLabelText("Prazo em meses"), { target: { value: "48" } });
    fireEvent.click(within(c1).getByRole("button", { name: "Salvar como proposta" }));
    // em voo: os botões das duas categorias ficam desligados
    await waitFor(() =>
      expect(
        within(c2).getByRole("button", { name: "Salvar como proposta" }).hasAttribute("disabled"),
      ).toBe(true),
    );
    soltar({ ...PROPOSTO, meses: 48 });
    await waitFor(() => expect(mocks.listar).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (
          within(cartao("Pedidos LGPD encerrados")).getByLabelText(
            "Prazo em meses",
          ) as HTMLInputElement
        ).value,
      ).toBe("36"),
    );
  });

  it("sessão sem segundo fator pede para recarregar, sem mensagem crua", async () => {
    mocks.listar.mockRejectedValue(new Error("mfa_required"));
    render(<PrazosDeRetencao />);
    expect(await screen.findByRole("button", { name: "Recarregar a página" })).toBeTruthy();
    expect(screen.getByText(/confirmar o segundo fator/)).toBeTruthy();
    expect(screen.queryByText("mfa_required")).toBeNull();
  });

  it("erro desconhecido vira a mensagem genérica", async () => {
    mocks.listar.mockRejectedValue(new Error("TypeError: x is undefined em /srv/app.js"));
    render(<PrazosDeRetencao />);
    expect(
      await screen.findByText("Não conseguimos ler ou salvar os prazos agora. Tente de novo."),
    ).toBeTruthy();
    expect(screen.queryByText(/srv/)).toBeNull();
  });

  it("releitura que falha depois de salvar não esconde a lista", async () => {
    mocks.listar.mockResolvedValueOnce([PROPOSTO]).mockRejectedValueOnce(new Error("x"));
    mocks.definir.mockResolvedValue({ ...PROPOSTO, meses: 1 });
    render(<PrazosDeRetencao />);
    const campo = await screen.findByLabelText("Prazo em meses");
    fireEvent.change(campo, { target: { value: "1" } });
    expect(screen.getByRole("button", { name: "Aprovar 1 mês" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salvar como proposta" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("O prazo foi salvo")),
    );
    expect(
      screen.getByRole("heading", { name: "Registros técnicos e consentimentos" }),
    ).toBeTruthy();
  });

  it("aprovar com a releitura falhando mostra o prazo já aprovado", async () => {
    mocks.listar.mockResolvedValueOnce([PROPOSTO]).mockRejectedValueOnce(new Error("x"));
    mocks.definir.mockResolvedValue({
      ...PROPOSTO,
      situacao: "aprovado",
      aprovado_em: "2026-12-16T11:00:00Z",
    });
    render(<PrazosDeRetencao />);
    fireEvent.click(await screen.findByRole("button", { name: "Aprovar 60 meses" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Aprovar prazo" }),
    );
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("O prazo foi salvo")),
    );
    const c1 = cartao("Registros técnicos e consentimentos");
    expect(within(c1).getByText("Aprovado")).toBeTruthy();
    expect(within(c1).getByText(/Em vigor: 60 meses\. Aprovado em 16\/12\/2026\./)).toBeTruthy();
    expect(within(c1).queryByText("Proposta, não aprovado")).toBeNull();
  });

  it("suspender com a releitura falhando mostra a proposta, não o aprovado", async () => {
    mocks.listar.mockResolvedValueOnce([APROVADO]).mockRejectedValueOnce(new Error("x"));
    mocks.definir.mockResolvedValue({
      ...APROVADO,
      meses: 30,
      situacao: "proposto",
      aprovado_em: null,
    });
    render(<PrazosDeRetencao />);
    fireEvent.change(await screen.findByLabelText("Prazo em meses"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar como proposta" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Suspender e salvar proposta",
      }),
    );
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("O prazo foi salvo")),
    );
    const c2 = cartao("Pedidos LGPD encerrados");
    expect(within(c2).getByText("Proposta, não aprovado")).toBeTruthy();
    expect(within(c2).queryByText(/Em vigor/)).toBeNull();
  });

  it("campo inválido avisa e desliga os botões", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO]);
    render(<PrazosDeRetencao />);
    const campo = await screen.findByLabelText("Prazo em meses");
    for (const v of ["0", "241", "1,5", "abc", ""]) {
      fireEvent.change(campo, { target: { value: v } });
      expect(campo.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByText("Digite um número inteiro de 1 a 240.")).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Aprovar/ }).hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByRole("button", { name: "Salvar como proposta" }).hasAttribute("disabled"),
      ).toBe(true);
    }
  });

  it("erro ao salvar aparece e não some o número digitado", async () => {
    mocks.listar.mockResolvedValue([PROPOSTO]);
    mocks.definir.mockRejectedValue(
      new Error("Não conseguimos ler ou salvar os prazos agora. Tente de novo."),
    );
    render(<PrazosDeRetencao />);
    const campo = await screen.findByLabelText("Prazo em meses");
    fireEvent.change(campo, { target: { value: "48" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar como proposta" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("Tente de novo")),
    );
    expect((screen.getByLabelText("Prazo em meses") as HTMLInputElement).value).toBe("48");
  });

  it("mesesDoCampo aceita só inteiro de 1 a 240", () => {
    expect(mesesDoCampo(" 60 ")).toBe(60);
    for (const v of ["0", "241", "1.5", "-3", "", "6e1"]) expect(mesesDoCampo(v)).toBeNull();
  });
});
