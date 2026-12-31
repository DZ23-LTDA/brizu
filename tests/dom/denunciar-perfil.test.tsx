import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* 1.206: denúncia de perfil, sem conta; contato só com consentimento; o foco vai para o que falta. */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const enviar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/marketplace/denuncia.functions", () => ({
  denunciarPerfil: (a: unknown) => enviar(a),
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));

const { DenunciarPerfil } = await import("@/components/marketplace/denunciar-perfil");
const { default: axe } = await import("axe-core");

function montar() {
  return render(<DenunciarPerfil slug="barbearia-do-ze" nome="Barbearia do Zé" />);
}
const botao = () => screen.getByRole("button", { name: "Enviar denúncia" });

// chaves: devolver o mock faria o vitest chamá-lo como limpeza
beforeEach(() => {
  enviar.mockReset();
});

describe("formulário de denúncia", () => {
  it("não tem violação de acessibilidade e diz a guarda", async () => {
    const { container } = montar();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    expect(screen.getByText(/não fica sabendo quem denunciou/)).toBeTruthy();
    expect(screen.getByText(/por até 90 dias/)).toBeTruthy();
  });

  it("sem motivo não envia e o foco vai para os motivos", () => {
    montar();
    fireEvent.click(botao());
    expect(screen.getByRole("alert").textContent).toContain("Escolha o motivo");
    expect(document.activeElement).toBe(screen.getAllByRole("radio")[0]);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("contato sem consentimento não envia e o foco vai para a caixa de marcar", () => {
    montar();
    fireEvent.click(screen.getByLabelText("Suspeita de golpe"));
    fireEvent.change(screen.getByLabelText(/Seu e-mail ou WhatsApp/), {
      target: { value: "eu@exemplo.com" },
    });
    fireEvent.click(botao());
    expect(screen.getByRole("alert").textContent).toContain("marque que autoriza");
    expect(document.activeElement).toBe(screen.getByRole("checkbox"));
    expect(enviar).not.toHaveBeenCalled();
  });

  it("envia o motivo e o texto aparado, e o foco vai para a confirmação", async () => {
    enviar.mockResolvedValue({ ok: true, emAnalise: false });
    montar();
    fireEvent.click(screen.getByLabelText("Conteúdo impróprio"));
    fireEvent.change(screen.getByLabelText(/O que aconteceu/), { target: { value: "  foto  " } });
    fireEvent.click(botao());
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Recebemos"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("status")));
    expect(enviar).toHaveBeenCalledWith({
      data: {
        slug: "barbearia-do-ze",
        motivo: "conteudo_improprio",
        texto: "foto",
        contato: null,
        consentimento: false,
        captcha: null,
      },
    });
  });

  it("perfil com muitas denúncias no dia: diz que já está em análise", async () => {
    enviar.mockResolvedValue({ ok: true, emAnalise: true });
    montar();
    fireEvent.click(screen.getByLabelText("Suspeita de golpe"));
    fireEvent.click(botao());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("já está em análise"),
    );
  });

  it("falha do envio mantém o que foi escrito", async () => {
    enviar.mockRejectedValue(new Error("rede"));
    montar();
    fireEvent.click(screen.getByLabelText("Suspeita de golpe"));
    fireEvent.change(screen.getByLabelText(/O que aconteceu/), { target: { value: "cobrou pix" } });
    fireEvent.click(botao());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Não deu para enviar"),
    );
    expect((screen.getByLabelText(/O que aconteceu/) as HTMLTextAreaElement).value).toBe(
      "cobrou pix",
    );
  });
});
