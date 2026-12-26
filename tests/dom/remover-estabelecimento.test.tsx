import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * G4 parte 3: pedido de remoção de estabelecimento não reivindicado. Sem conta;
 * contato só com consentimento marcado; base legal e retenção na tela.
 */
// o Checkbox do Radix mede o próprio tamanho; o jsdom não tem ResizeObserver
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const enviar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/marketplace/remocao.functions", () => ({
  pedirRemocaoDoCatalogo: (a: unknown) => enviar(a),
}));

const { RemoverEstabelecimento } = await import("@/components/marketplace/remover-estabelecimento");
const { default: axe } = await import("axe-core");
const { renderToString } = await import("react-dom/server");

/** axe no jsdom: estrutura, nomes e ARIA (contraste fica com o e2e, que tem CSS). */
async function semViolacoes(no: Element) {
  const r = await axe.run(no, { rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

function montar() {
  return render(<RemoverEstabelecimento slug="barbearia-do-ze" nome="Barbearia do Zé" />);
}

beforeEach(() => enviar.mockReset());

describe("formulário de remoção", () => {
  it("antes de a página assumir, o formulário vem bloqueado: nada digitado se perde", () => {
    const antes = document.createElement("div");
    antes.innerHTML = renderToString(
      <RemoverEstabelecimento slug="barbearia-do-ze" nome="Barbearia do Zé" />,
    );
    expect(antes.querySelector("fieldset")?.hasAttribute("disabled")).toBe(true);

    const { container } = montar();
    expect(container.querySelector("fieldset")?.hasAttribute("disabled")).toBe(false);
  });

  it("mostra a base legal e a retenção e não pede consentimento sem contato", () => {
    montar();
    expect(screen.getByText(/LGPD, art\. 7º, I/)).toBeTruthy();
    expect(screen.getByText(/por até\s+6\s+meses/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("pedido anônimo: envia só o slug e o motivo aparado", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "removido" });
    montar();
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "  é meu  " } });
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Barbearia do Zé saiu da vitrine do Brizu.",
      ),
    );
    expect(enviar).toHaveBeenCalledWith({
      data: { slug: "barbearia-do-ze", motivo: "é meu", contato: null, consentimento: false },
    });
  });

  it("contato sem consentimento não envia; mudar o contato desmarca o aceite", async () => {
    montar();
    const contato = screen.getByLabelText(/Seu e-mail ou WhatsApp/);
    fireEvent.change(contato, { target: { value: "dono@exemplo.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    expect(screen.getByRole("alert").textContent).toContain("marque que autoriza");
    expect(enviar).not.toHaveBeenCalled();

    const aceite = screen.getByRole("checkbox");
    fireEvent.click(aceite);
    expect(aceite.getAttribute("aria-checked")).toBe("true");
    fireEvent.change(contato, { target: { value: "outro@exemplo.com" } });
    expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
  });

  it("contato com consentimento vai junto", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "removido" });
    montar();
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), {
      target: { value: "dono@exemplo.com" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(enviar.mock.calls[0]?.[0]).toMatchObject({
      data: { contato: "dono@exemplo.com", consentimento: true },
    });
  });

  it("axe sem violações no formulário (com contato) e na confirmação com prazo", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "registrado" });
    const { container } = montar();
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), {
      target: { value: "dono@exemplo.com" },
    });
    await semViolacoes(container);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await screen.findByRole("status");
    await semViolacoes(container);
  });

  it("antes de enviar, diz o que acontece e o prazo de 15 dias", () => {
    montar();
    expect(screen.getByText(/sai da vitrine assim que você envia/)).toBeTruthy();
    expect(screen.getByText(/responde em até\s+15\s+dias/)).toBeTruthy();
  });

  it("perfil já reivindicado: diz que só registrou e o prazo, sem dizer que saiu", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "registrado" });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "a equipe do Brizu analisa e responde em até 15 dias",
      ),
    );
    const texto = screen.getByRole("status").textContent ?? "";
    expect(texto).not.toContain("saiu da vitrine");
    // sem contato não há como responder pessoalmente: a tela não promete isso
    expect(texto).toContain("confira o resultado na vitrine");
    expect(texto).not.toContain("pelo contato que você deixou");
  });

  it("perfil já reivindicado com contato: a resposta vem pelo contato", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "registrado" });
    montar();
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), {
      target: { value: "dono@exemplo.com" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "responde em até 15 dias pelo contato que você deixou.",
      ),
    );
  });

  it("removido na hora: não fala em prazo", async () => {
    enviar.mockResolvedValue({ ok: true, efeito: "removido" });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByRole("status").textContent).not.toContain("15 dias");
  });

  it("recusa do servidor vira mensagem clara e o formulário continua", async () => {
    enviar.mockResolvedValue({ ok: false, motivo: "nao_encontrado" });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("não está mais na vitrine"),
    );
  });

  it("falha do servidor vira mensagem clara", async () => {
    enviar.mockResolvedValue({ ok: false, motivo: "falha" });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Remover da vitrine" }));
    expect(await screen.findByText(/Tente de novo em instantes/)).toBeTruthy();
    expect(enviar).toHaveBeenCalledTimes(1);
  });
});
