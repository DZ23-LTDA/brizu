import { act, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Dimensão 5, G0 F2: instalar o app, versão nova e WhatsApp montam num momento
 * ocioso depois da hidratação, fora do JS de entrada. O pedido de instalação
 * continua capturado logo, e um pedaço que não baixa nunca vira tela de erro.
 */

const { iniciarCapturaInstalacao, registerPwa, falhar, caminho } = vi.hoisted(() => ({
  iniciarCapturaInstalacao: vi.fn(),
  registerPwa: vi.fn(),
  falhar: { agora: false },
  caminho: { atual: "/" },
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({
    select,
  }: {
    select: (s: { location: { pathname: string }; matches: never[] }) => unknown;
  }) => select({ location: { pathname: caminho.atual }, matches: [] }),
}));

vi.mock("@/lib/infra/pwa-install", () => ({ iniciarCapturaInstalacao }));
vi.mock("@/lib/infra/pwa-register", () => ({ registerPwa }));
// o módulo é guardado entre os testes: a falha de carga vem na hora de ler o export
vi.mock("@/components/pwa/PwaShell", () => ({
  get PwaShell() {
    if (falhar.agora) throw new Error("pedaço não baixou");
    return () => <p>convite para instalar</p>;
  },
}));
vi.mock("@/components/pwa/AvisoNovaVersao", () => ({
  AvisoNovaVersao: () => <p>versão nova</p>,
}));
vi.mock("@/components/public/FloatingWhatsApp", () => ({
  FloatingWhatsApp: () => <p>botão do WhatsApp</p>,
}));

import { EnfeitesSobDemanda, PRAZO_DOS_ENFEITES_MS } from "@/components/enfeites-sob-demanda";

describe("EnfeitesSobDemanda", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    iniciarCapturaInstalacao.mockReset();
    registerPwa.mockReset();
    falhar.agora = false;
    caminho.atual = "/";
    document.head.querySelectorAll('link[rel="manifest"]').forEach((l) => l.remove());
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("no HTML do servidor não sai nada (a hidratação não muda)", () => {
    expect(renderToString(<EnfeitesSobDemanda />)).toBe("");
    expect(iniciarCapturaInstalacao).not.toHaveBeenCalled();
  });

  it("captura a instalação e registra o PWA logo; monta os três depois do prazo", async () => {
    render(<EnfeitesSobDemanda />);
    expect(iniciarCapturaInstalacao).toHaveBeenCalledTimes(1);
    // o ouvinte de troca de versão não espera o momento ocioso
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(registerPwa).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("botão do WhatsApp")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRAZO_DOS_ENFEITES_MS);
    });
    expect(screen.getByText("convite para instalar")).toBeTruthy();
    expect(screen.getByText("versão nova")).toBeTruthy();
    expect(screen.getByText("botão do WhatsApp")).toBeTruthy();
  });

  it("troca o manifesto da área na hora, sem esperar o momento ocioso", () => {
    caminho.atual = "/admin/agenda";
    render(<EnfeitesSobDemanda />);
    const manifesto = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    expect(manifesto?.getAttribute("href")).toBe("/manifest-admin.json");
    expect(screen.queryByText("convite para instalar")).toBeNull();
  });

  it("usa o momento ocioso quando o navegador tem requestIdleCallback", async () => {
    const pedidos: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (fn: () => void) => pedidos.push(fn));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const { unmount } = render(<EnfeitesSobDemanda />);
    try {
      expect(pedidos).toHaveLength(1);
      await act(async () => {
        pedidos[0]();
        await vi.runAllTimersAsync();
      });
      expect(screen.getByText("botão do WhatsApp")).toBeTruthy();
    } finally {
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it("pedaço que não baixa: só ele falta, os outros montam, sem erro", async () => {
    falhar.agora = true;
    render(<EnfeitesSobDemanda />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRAZO_DOS_ENFEITES_MS);
    });
    expect(screen.queryByText("convite para instalar")).toBeNull();
    expect(screen.getByText("versão nova")).toBeTruthy();
    expect(screen.getByText("botão do WhatsApp")).toBeTruthy();
  });

  it("desmontada antes do prazo, não monta nada depois", async () => {
    const { unmount } = render(<EnfeitesSobDemanda />);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRAZO_DOS_ENFEITES_MS);
    });
    expect(screen.queryByText("botão do WhatsApp")).toBeNull();
  });
});
