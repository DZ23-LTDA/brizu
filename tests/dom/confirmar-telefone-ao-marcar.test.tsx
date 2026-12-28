import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3448 em Configurações: quem liga, quem só vê, quem não vê, e o que a tela diz quando o WhatsApp cai. */
const m = vi.hoisted(() => ({
  confirmacaoDoNumero: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/atendimento/prova-do-numero.functions", () => ({
  confirmacaoDoNumero: m.confirmacaoDoNumero,
}));
vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
const { ConfirmarTelefoneAoMarcar } =
  await import("@/components/admin/confirmar-telefone-ao-marcar");

const DESLIGADA = { ligada_em: null, no_ar: false, numero: null, caiu_em: null, pode_mudar: true };
const VALENDO = { ...DESLIGADA, ligada_em: "2026-12-27", no_ar: true, numero: "5511900003448" };
const tela = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmarTelefoneAoMarcar shopId="loja" />
    </QueryClientProvider>,
  );
const chave = () => screen.findByRole("switch", { name: /Confirmar o telefone/ });

describe("confirmação do telefone em Configurações", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("desligada, diz o que não resolve; ligar grava e passa a valer", async () => {
    m.confirmacaoDoNumero.mockResolvedValueOnce(DESLIGADA).mockResolvedValueOnce(VALENDO);
    tela();
    const botao = await chave();
    expect(botao.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Não impede faltas/)).toBeTruthy();
    fireEvent.click(botao);
    await screen.findByText(/^Valendo/);
    expect(m.confirmacaoDoNumero).toHaveBeenLastCalledWith({
      data: { shopId: "loja", ligar: true },
    });
  });

  it("WhatsApp desconectado: diz que está suspensa e leva a conectar", async () => {
    m.confirmacaoDoNumero.mockResolvedValue({ ...VALENDO, no_ar: false, caiu_em: "2026-12-27" });
    tela();
    expect((await screen.findByRole("status")).textContent).toMatch(/^Suspensa/);
    expect(screen.getByRole("link", { name: "Conectar o WhatsApp" }).getAttribute("href")).toBe(
      "/admin/whatsapp",
    );
  });

  it("a gerência vê e não muda", async () => {
    m.confirmacaoDoNumero.mockResolvedValue({ ...VALENDO, pode_mudar: false });
    tela();
    expect((await chave()).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Só a dona, a sócia ou a administração muda/)).toBeTruthy();
  });

  it("recepção e profissional não veem a opção", async () => {
    m.confirmacaoDoNumero.mockRejectedValue(new Error("forbidden"));
    const { container } = tela();
    await waitFor(() => expect(m.confirmacaoDoNumero).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("não salvou: avisa e a chave fica como estava", async () => {
    m.confirmacaoDoNumero
      .mockResolvedValueOnce(DESLIGADA)
      .mockRejectedValueOnce(new Error("plano_sem_acesso"));
    tela();
    fireEvent.click(await chave());
    await waitFor(() =>
      expect(m.toast.error).toHaveBeenCalledWith(
        "O plano do estabelecimento não permite ligar agora.",
      ),
    );
    expect((await chave()).getAttribute("aria-checked")).toBe("false");
  });
});
