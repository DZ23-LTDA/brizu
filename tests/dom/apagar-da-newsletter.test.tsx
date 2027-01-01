import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// R64 (LGPD): apagar um e-mail da newsletter a pedido. A tela conta antes, pede confirmação e diz quantas
// linhas saíram; zero linha apagada é aviso de erro, nunca sucesso.

const mocks = vi.hoisted(() => ({ contar: vi.fn(), apagar: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/lgpd/newsletter.functions", () => ({
  contarNaNewsletter: mocks.contar,
  apagarDaNewsletter: mocks.apagar,
  NEWSLETTER_SEM_PERMISSAO: "Só a dona da plataforma pode apagar da newsletter.",
  NEWSLETTER_FALHOU: "Não conseguimos confirmar agora.",
}));
vi.mock("@/lib/lgpd/textos-dos-prazos", () => ({
  PRAZO_PEDE_SEGUNDO_FATOR: "Recarregue a página para digitar o código.",
}));

import { ApagarDaNewsletter } from "@/components/platform/apagar-da-newsletter";

beforeEach(() => {
  mocks.contar.mockReset();
  mocks.apagar.mockReset();
});
afterEach(() => cleanup());

function procurar(email: string) {
  render(<ApagarDaNewsletter />);
  fireEvent.change(screen.getByLabelText("E-mail de quem pediu"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "Procurar" }));
}

describe("ApagarDaNewsletter", () => {
  it("conta, pede confirmação e só então apaga, dizendo quantas saíram", async () => {
    mocks.contar.mockResolvedValue({ linhas: 1 });
    mocks.apagar.mockResolvedValue({ linhas: 1 });
    procurar(" Leitora@Exemplo.com ");
    expect(await screen.findByText("Apagar 1 inscrição da newsletter?")).toBeTruthy();
    expect(mocks.contar).toHaveBeenCalledWith({ data: { email: "leitora@exemplo.com" } });
    expect(mocks.apagar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apagar de vez" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "1 inscrição de leitora@exemplo.com",
      ),
    );
    expect(mocks.apagar).toHaveBeenCalledWith({ data: { email: "leitora@exemplo.com" } });
  });

  it("voltar na confirmação não apaga", async () => {
    mocks.contar.mockResolvedValue({ linhas: 2 });
    procurar("leitora@exemplo.com");
    fireEvent.click(await screen.findByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.apagar).not.toHaveBeenCalled();
  });

  it("e-mail que não está na lista: diz isso e não abre a confirmação", async () => {
    mocks.contar.mockResolvedValue({ linhas: 0 });
    procurar("ninguem@exemplo.com");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("não está na newsletter"),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("apagou zero linhas: a tela diz que nada foi apagado", async () => {
    mocks.contar.mockResolvedValue({ linhas: 1 });
    mocks.apagar.mockResolvedValue({ linhas: 0 });
    procurar("leitora@exemplo.com");
    fireEvent.click(await screen.findByRole("button", { name: "Apagar de vez" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Nada foi apagado"),
    );
  });

  it.each([
    ["mfa_required", "Recarregue a página"],
    ["Só a dona da plataforma pode apagar da newsletter.", "Só a dona da plataforma"],
    ["duplicate key 61981110006", "Não conseguimos confirmar agora."],
  ])("erro %s vira texto claro", async (erro, texto) => {
    mocks.contar.mockRejectedValue(new Error(erro));
    procurar("leitora@exemplo.com");
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain(texto));
    expect(screen.getByRole("status").textContent).not.toContain("61981110006");
  });

  it("e-mail incompleto não deixa procurar", () => {
    procurar("leitora@");
    expect(mocks.contar).not.toHaveBeenCalled();
  });
});
