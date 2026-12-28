import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3565: a pessoa lê o que perde antes do código, e o que acontece com os horários antes de confirmar. */
const m = vi.hoisted(() => ({
  pedir: vi.fn(),
  comecar: vi.fn(),
  sessao: vi.fn(async () => ({ error: null as { message: string } | null })),
  sair: vi.fn(async () => ({ error: null })),
  ir: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/conta/conta-nova.functions", () => ({
  pedirCodigoDaContaNova: m.pedir,
  comecarContaNova: m.comecar,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { setSession: m.sessao, signOut: m.sair } },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));
const { default: axe } = await import("axe-core");
const { ComecarContaNova } = await import("@/components/conta/comecar-conta-nova");

const botao = (nome: string) => screen.getByRole<HTMLButtonElement>("button", { name: nome });
async function ateOCodigo() {
  render(<ComecarContaNova />);
  fireEvent.click(botao("Começar uma conta nova"));
  fireEvent.click(botao("Enviar o código"));
  return screen.findByLabelText("Código que mandamos ao seu WhatsApp");
}

/** axe no jsdom: estrutura, nomes e ARIA (contraste fica com o e2e, que tem CSS). */
async function semViolacoes() {
  const r = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  expect(r.violations.map((v) => v.id)).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.pedir.mockResolvedValue({ ok: true, horarios: "nenhum" });
  m.comecar.mockResolvedValue({ ok: true, access_token: "a", refresh_token: "r", conta: "n" });
  vi.stubGlobal("location", { ...window.location, assign: m.ir });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("começar uma conta nova", () => {
  it("explica o que se perde antes de mandar o código, e dá para voltar", () => {
    render(<ComecarContaNova />);
    fireEvent.click(botao("Começar uma conta nova"));
    expect(document.body.textContent).toContain("não pode ser desfeito");
    expect(document.body.textContent).toContain("Se esta conta também é sua, não faça isto");
    expect(m.pedir).not.toHaveBeenCalled();
    fireEvent.click(botao("Voltar"));
    expect(botao("Começar uma conta nova")).toBeTruthy();
  });

  it.each([
    ["vao", "vão junto, com o pagamento", true],
    ["ficam", "cancele na agenda os que forem seus", true],
    ["nenhum", "horários", false],
  ])("horários que %s: a tela diz antes de confirmar", async (horarios, trecho, tem) => {
    m.pedir.mockResolvedValue({ ok: true, horarios });
    await ateOCodigo();
    expect(document.body.textContent!.includes(trecho)).toBe(tem);
  });

  it("com os seis dígitos, entra na conta nova numa página inteira", async () => {
    const campo = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "12a34" } });
    expect(botao("Começar a conta nova").disabled).toBe(true);
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(botao("Começar a conta nova"));
    await waitFor(() => expect(m.ir).toHaveBeenCalledWith("/app"));
    expect(m.comecar).toHaveBeenCalledWith({
      data: { code: "123456" },
    });
    expect(m.sessao).toHaveBeenCalledWith({ access_token: "a", refresh_token: "r" });
  });

  it("código errado fica na tela; número que já saiu leva à entrada", async () => {
    const campo = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "000000" } });
    m.comecar.mockResolvedValueOnce({ ok: false, error: "código inválido" });
    fireEvent.click(botao("Começar a conta nova"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/código inválido/i);
    expect(m.ir).not.toHaveBeenCalled();
    m.comecar.mockResolvedValueOnce({ ok: false, code: "ENTRE_DE_NOVO", error: "Falta pouco" });
    fireEvent.click(botao("Começar a conta nova"));
    await waitFor(() => expect(m.ir).toHaveBeenCalledWith("/login"));
    expect(m.sair).toHaveBeenCalledWith({ scope: "local" });
  });

  it("a sessão nova não abriu: o número já saiu, então leva à entrada", async () => {
    const campo = await ateOCodigo();
    fireEvent.change(campo, { target: { value: "123456" } });
    m.sessao.mockResolvedValueOnce({ error: { message: "fora" } });
    fireEvent.click(botao("Começar a conta nova"));
    await waitFor(() => expect(m.ir).toHaveBeenCalledWith("/login"));
    expect(m.ir).not.toHaveBeenCalledWith("/app");
  });

  it("teclado e leitor de tela: o foco acompanha cada etapa, e o campo lê o que acontece com os horários", async () => {
    render(<ComecarContaNova />);
    expect(document.activeElement).toBe(document.body);
    await semViolacoes();
    fireEvent.click(botao("Começar uma conta nova"));
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    await semViolacoes();
    m.pedir.mockResolvedValue({ ok: true, horarios: "ficam" });
    fireEvent.click(botao("Enviar o código"));
    const campo = await screen.findByLabelText("Código que mandamos ao seu WhatsApp");
    await waitFor(() => expect(document.activeElement).toBe(campo));
    const aviso = document.getElementById(campo.getAttribute("aria-describedby")!);
    expect(aviso?.textContent).toContain("Eles ficam na conta antiga");
    for (const b of screen.getAllByRole("button")) expect(b.className).toContain("min-h-11");
    await semViolacoes();
    fireEvent.click(botao("Voltar"));
    expect(document.activeElement).toBe(botao("Começar uma conta nova"));
  });

  it("envio recusado: diz o motivo e não abre a etapa do código", async () => {
    m.pedir.mockResolvedValue({ ok: false, error: "muitas solicitações, aguarde" });
    render(<ComecarContaNova />);
    fireEvent.click(botao("Começar uma conta nova"));
    fireEvent.click(botao("Enviar o código"));
    await screen.findByRole("alert");
    expect(screen.queryByLabelText("Código que mandamos ao seu WhatsApp")).toBeNull();
  });
});
