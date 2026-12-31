import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ instalado: true, ok: vi.fn(), falha: vi.fn(), info: vi.fn() }));

vi.mock("@/lib/infra/pwa-install", () => ({ estaInstalado: () => mocks.instalado }));
vi.mock("sonner", () => ({
  toast: { success: mocks.ok, error: mocks.falha, info: mocks.info },
}));

import { PuxarParaAtualizar } from "@/components/app/puxar-para-atualizar";

function montar(aoAtualizar: () => Promise<boolean>) {
  render(
    <PuxarParaAtualizar titulo={<h1>Histórico</h1>} aoAtualizar={aoAtualizar}>
      <p>lista</p>
    </PuxarParaAtualizar>,
  );
  return screen.getByText("lista");
}

async function puxar(no: HTMLElement, dy: number, dx = 0) {
  fireEvent.touchStart(no, { touches: [{ clientX: 100, clientY: 100 }] });
  fireEvent.touchMove(no, { touches: [{ clientX: 100 + dx, clientY: 100 + dy }] });
  await act(async () => {
    fireEvent.touchEnd(no, { touches: [] });
  });
}

describe("puxar para atualizar", () => {
  beforeEach(() => {
    mocks.instalado = true;
    mocks.ok.mockReset();
    mocks.falha.mockReset();
    mocks.info.mockReset();
    vi.stubGlobal("scrollY", 0);
  });

  it("puxando do topo, no app instalado, atualiza e avisa", async () => {
    const ler = vi.fn().mockResolvedValue(true);
    await puxar(montar(ler), 200);
    expect(ler).toHaveBeenCalledOnce();
    expect(mocks.ok).toHaveBeenCalledWith("Tela atualizada.");
  });

  it("não dispara puxando pouco, de lado, para cima ou fora do topo", async () => {
    const ler = vi.fn().mockResolvedValue(true);
    const no = montar(ler);
    await puxar(no, 40);
    await puxar(no, 130, 200);
    await puxar(no, -200);
    vi.stubGlobal("scrollY", 300);
    await puxar(no, 200);
    expect(ler).not.toHaveBeenCalled();
  });

  it("no navegador o gesto é dele, e o botão continua valendo", async () => {
    mocks.instalado = false;
    const ler = vi.fn().mockResolvedValue(true);
    await puxar(montar(ler), 200);
    expect(ler).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    });
    expect(ler).toHaveBeenCalledOnce();
  });

  it("leitura que falha vira aviso de erro", async () => {
    montar(vi.fn().mockRejectedValue(new Error("rede")));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    });
    expect(mocks.falha).toHaveBeenCalledOnce();
    expect(mocks.ok).not.toHaveBeenCalled();
  });

  it("internet lenta avisa a demora, sem dizer que falhou", async () => {
    vi.useFakeTimers();
    montar(vi.fn(() => new Promise<boolean>(() => {})));
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mocks.info).toHaveBeenCalledOnce();
    expect(mocks.falha).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("saindo da tela no meio da leitura, não há aviso", async () => {
    let terminar: (ok: boolean) => void = () => {};
    const { unmount } = render(
      <PuxarParaAtualizar
        titulo={<h1>Histórico</h1>}
        aoAtualizar={() => new Promise<boolean>((r) => (terminar = r))}
      >
        <p>lista</p>
      </PuxarParaAtualizar>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    unmount();
    await act(async () => terminar(false));
    expect(mocks.falha).not.toHaveBeenCalled();
  });

  it("um segundo pedido durante a leitura é ignorado", async () => {
    const ler = vi.fn(() => new Promise<boolean>(() => {}));
    montar(ler);
    const botao = screen.getByRole("button", { name: "Atualizar" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(ler).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Atualizando…");
  });
});
