import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Baixar meus dados" (LGPD): o cartão do perfil com todos os estados —
// gerando, sucesso, conta vazia (aviso, não erro), erro com "Tentar de novo" e
// limite de 3 por hora (botão travado até o tempo passar). O arquivo baixado é
// o JSON indentado com o nome do dia.

const mocks = vi.hoisted(() => ({
  baixar: vi.fn(),
  sucesso: vi.fn(),
  blobs: [] as Blob[],
  cliques: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/lgpd/exportacao.functions", () => ({ baixarMeusDados: mocks.baixar }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));

import { CartaoBaixarMeusDados } from "@/components/conta/cartao-baixar-meus-dados";

const ARQUIVO = {
  sobre: {},
  conta: { email: "a@b.c" },
  fichas: [{ ficha_id: "f1" }],
  agendamentos: [],
};

beforeEach(() => {
  mocks.baixar.mockReset();
  mocks.sucesso.mockReset();
  mocks.blobs = [];
  mocks.cliques = [];
  URL.createObjectURL = vi.fn((b: Blob) => {
    mocks.blobs.push(b);
    return "blob:prova";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    mocks.cliques.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const botao = () => screen.getByRole("button", { name: /baixar meus dados|tentar de novo/i });
const status = () => screen.getByRole("status");

describe("CartaoBaixarMeusDados", () => {
  it("explica o que sai e o que não sai, com um botão acessível", () => {
    render(<CartaoBaixarMeusDados />);
    expect(screen.getByRole("heading", { name: "Seus dados" })).toBeTruthy();
    expect(screen.getByText(/Notas internas dos estabelecimentos/)).toBeTruthy();
    expect(botao().hasAttribute("disabled")).toBe(false);
  });

  it("gerando: botão desabilitado e aviso para o leitor de tela; sucesso baixa o JSON", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.baixar.mockReturnValue(new Promise((r) => (soltar = r)));
    render(<CartaoBaixarMeusDados />);
    fireEvent.click(botao());
    expect(botao().hasAttribute("disabled")).toBe(true);
    expect(botao().getAttribute("aria-busy")).toBe("true");
    expect(status().textContent).toContain("Preparando seu arquivo");
    fireEvent.click(botao());
    expect(mocks.baixar).toHaveBeenCalledTimes(1);

    soltar({ resultado: "ok", arquivo: ARQUIVO });
    await waitFor(() => expect(status().textContent).toContain("Arquivo baixado"));
    expect(mocks.cliques).toHaveLength(1);
    expect(mocks.cliques[0]).toMatch(/^brizu-meus-dados-\d{4}-\d{2}-\d{2}\.json$/);
    expect(mocks.blobs[0]!.type).toBe("application/json");
    expect(await mocks.blobs[0]!.text()).toBe(`${JSON.stringify(ARQUIVO, null, 2)}\n`);
    expect(mocks.sucesso).toHaveBeenCalledWith("Arquivo baixado");
    expect(botao().hasAttribute("disabled")).toBe(false);
  });

  it("conta vazia: baixa mesmo assim e avisa, sem erro", async () => {
    mocks.baixar.mockResolvedValue({ resultado: "ok", arquivo: { ...ARQUIVO, fichas: [] } });
    render(<CartaoBaixarMeusDados />);
    fireEvent.click(botao());
    await waitFor(() => expect(status().textContent).toContain("só os dados da conta"));
    expect(mocks.cliques).toHaveLength(1);
  });

  it("erro: mensagem e Tentar de novo, que pede outra vez", async () => {
    mocks.baixar.mockRejectedValueOnce(new Error("falhou"));
    render(<CartaoBaixarMeusDados />);
    fireEvent.click(botao());
    await waitFor(() => expect(status().textContent).toContain("Não conseguimos gerar"));
    expect(botao().textContent).toContain("Tentar de novo");
    expect(mocks.cliques).toHaveLength(0);

    mocks.baixar.mockResolvedValueOnce({ resultado: "ok", arquivo: ARQUIVO });
    fireEvent.click(botao());
    await waitFor(() => expect(status().textContent).toContain("Arquivo baixado"));
    expect(mocks.baixar).toHaveBeenCalledTimes(2);
  });

  it("limite: diz em quantos minutos tentar, não baixa nada e trava o botão", async () => {
    mocks.baixar.mockResolvedValue({ resultado: "limite", tentarEmSegundos: 1500 });
    render(<CartaoBaixarMeusDados />);
    fireEvent.click(botao());
    await waitFor(() => expect(status().textContent).toContain("Tente de novo em 25 minutos"));
    expect(mocks.cliques).toHaveLength(0);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    expect(botao().hasAttribute("disabled")).toBe(true);
    fireEvent.click(botao());
    expect(mocks.baixar).toHaveBeenCalledTimes(1);
  });

  it("limite: o botão volta sozinho quando o tempo passa", async () => {
    mocks.baixar.mockResolvedValue({ resultado: "limite", tentarEmSegundos: 1 });
    render(<CartaoBaixarMeusDados />);
    fireEvent.click(botao());
    await waitFor(() => expect(botao().hasAttribute("disabled")).toBe(true));
    await waitFor(() => expect(botao().hasAttribute("disabled")).toBe(false), { timeout: 3000 });
    expect(status().textContent).toBe("");
  });
});
