import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ estado: "ios", instalarApp: vi.fn() }));

vi.mock("@/lib/infra/pwa-install", () => ({
  usePwaInstall: () => mocks.estado,
  instalarApp: mocks.instalarApp,
}));

import { CartaoInstalarApp, ConviteInstalar } from "@/components/pwa/convite-instalar";
import {
  podeConvidar,
  registrarHorarioMarcado,
  silenciarConvite,
} from "@/lib/infra/convite-instalar";

const TITULO = "Coloque o Brizu na tela do celular";

describe("convite para instalar", () => {
  beforeEach(() => {
    // o silêncio também fica na memória do módulo: zera antes de limpar o armazenamento
    silenciarConvite(0);
    localStorage.clear();
    mocks.instalarApp.mockReset();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });

  it("não aparece antes de um horário marcado", () => {
    mocks.estado = "ios";
    render(<ConviteInstalar />);
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it("não aparece sozinho em navegador sem caminho certo", () => {
    mocks.estado = "manual";
    registrarHorarioMarcado();
    render(<ConviteInstalar />);
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it("no iPhone guia os três passos", () => {
    mocks.estado = "ios";
    registrarHorarioMarcado();
    render(<ConviteInstalar />);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar como instalar" }));
    expect(screen.getByRole("img", { name: "Passo 1 de 3" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Já toquei, próximo" }));
    fireEvent.click(screen.getByRole("button", { name: "Já toquei, próximo" }));
    expect(screen.getByRole("button", { name: "Pronto" })).toBeInTheDocument();
    expect(mocks.instalarApp).not.toHaveBeenCalled();
  });

  it("no iPhone fora do Safari só manda abrir no Safari, sem passos que não valem ali", () => {
    mocks.estado = "ios";
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone) CriOS/130.0");
    registrarHorarioMarcado();
    render(<ConviteInstalar />);
    expect(screen.getByText("Safari")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mostrar como instalar" })).toBeNull();
    vi.restoreAllMocks();
  });

  it("onde há botão nativo, chama o pedido do navegador e nunca mostra o guia do iPhone", () => {
    mocks.estado = "pronto";
    mocks.instalarApp.mockResolvedValue(true);
    registrarHorarioMarcado();
    render(<ConviteInstalar />);
    expect(screen.queryByText("Mostrar como instalar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Instalar" }));
    expect(mocks.instalarApp).toHaveBeenCalledOnce();
  });

  it("“Agora não” fecha e silencia", () => {
    mocks.estado = "pronto";
    registrarHorarioMarcado();
    render(<ConviteInstalar />);
    fireEvent.click(screen.getByRole("button", { name: "Agora não" }));
    expect(screen.queryByText(TITULO)).toBeNull();
    expect(podeConvidar()).toBe(false);
  });

  it("o Perfil abre o caminho pelo menu quando não há botão nativo", () => {
    mocks.estado = "manual";
    render(<CartaoInstalarApp />);
    fireEvent.click(screen.getByRole("button", { name: "Instalar o app" }));
    expect(screen.getByText("Instalar app")).toBeInTheDocument();
  });

  it("instalado, não há convite nem cartão", () => {
    mocks.estado = "instalado";
    registrarHorarioMarcado();
    const { container } = render(
      <>
        <ConviteInstalar />
        <CartaoInstalarApp />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
    expect(podeConvidar()).toBe(false);
  });
});
