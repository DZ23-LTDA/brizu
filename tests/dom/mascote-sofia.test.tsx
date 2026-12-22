// Mascote do botão de suporte: imagem parada por padrão; os clipes só onde há suporte, ninguém
// pediu menos movimento ou economia de dados, e nunca durante o carregamento da página.
// Esc fecha o balão.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: { matches: never[] }) => unknown }) =>
    select({ matches: [] }),
}));

const { FloatingWhatsApp } = await import("@/components/public/FloatingWhatsApp");
const { MascoteSofia } = await import("@/components/public/MascoteSofia");
const { usePoseDaMascote } = await import("@/components/public/use-pose-da-mascote");

/** A mascote com a pose ligada, num botão que recebe o foco (como no botão de suporte). */
function Palco() {
  const mascote = usePoseDaMascote();
  return (
    <button type="button" onFocus={mascote.aoChegar}>
      <MascoteSofia
        pose={mascote.pose}
        aoTerminar={mascote.aoTerminar}
        aoFalhar={mascote.aoFalhar}
      />
    </button>
  );
}

let menosMovimento = false;
let estadoDaPagina: DocumentReadyState = "complete";
let abaOculta = false;
let agora = 0;
/** O que o navegador guardou para chamar quando ficar ocioso. */
let naFilaDoOcioso: Array<() => void> = [];
const pedirOcioso = vi.fn((fn: () => void) => naFilaDoOcioso.push(fn));
const cancelarOcioso = vi.fn();
const ficarOcioso = () =>
  act(() => {
    for (const fn of naFilaDoOcioso.splice(0)) fn();
  });
const chegar = () => fireEvent.focus(screen.getByRole("button"));
/** Troca de aba: `oculta` e quanto tempo passou desde a última troca. */
const trocarDeAba = (oculta: boolean, depoisDeMs = 0) =>
  act(() => {
    agora += depoisDeMs;
    abaOculta = oculta;
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  menosMovimento = false;
  estadoDaPagina = "complete";
  abaOculta = false;
  agora = 1_000_000;
  naFilaDoOcioso = [];
  window.matchMedia = ((q: string) => ({
    matches: q.includes("reduced-motion") && menosMovimento,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
  vi.spyOn(document, "readyState", "get").mockImplementation(() => estadoDaPagina);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => abaOculta);
  vi.spyOn(Date, "now").mockImplementation(() => agora);
  vi.stubGlobal("requestIdleCallback", pedirOcioso);
  vi.stubGlobal("cancelIdleCallback", cancelarOcioso);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  pedirOcioso.mockClear();
  cancelarOcioso.mockClear();
  Reflect.deleteProperty(navigator, "connection");
});

const video = (c: HTMLElement) => c.querySelector("video");
const imagem = (c: HTMLElement) => c.querySelector("img");

describe("mascote Sofia", () => {
  it("com a página carregando, não pede o vídeo; só depois do load e do navegador ocioso", () => {
    estadoDaPagina = "loading";
    const { container } = render(<Palco />);
    expect(video(container)).toBeNull();
    expect(pedirOcioso).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event("load"));
    });
    expect(video(container)).toBeNull();
    expect(pedirOcioso).toHaveBeenCalledTimes(1);

    ficarOcioso();
    expect(video(container)?.getAttribute("src")).toBe("/sofia/acenando.webm");
  });

  it("com a página já carregada, ainda espera o navegador ficar ocioso", () => {
    const { container } = render(<Palco />);
    expect(video(container)).toBeNull();
    expect(imagem(container)?.getAttribute("src")).toBe("/sofia/parada.webp");

    ficarOcioso();
    expect(video(container)).not.toBeNull();
  });

  it("acena uma vez e volta para a imagem parada", () => {
    const { container } = render(<Palco />);
    ficarOcioso();

    fireEvent.ended(video(container)!);
    expect(video(container)).toBeNull();
    expect(imagem(container)?.getAttribute("src")).toBe("/sofia/parada.webp");
  });

  it("quem chega à mascote vê o aceno sem esperar o ocioso, e de novo a cada chegada", () => {
    estadoDaPagina = "loading";
    const { container } = render(<Palco />);
    expect(video(container)).toBeNull();

    chegar();
    expect(video(container)).not.toBeNull();
    fireEvent.ended(video(container)!);
    expect(video(container)).toBeNull();

    chegar();
    expect(video(container)).not.toBeNull();
  });

  it("chegar durante o aceno não recomeça o clipe", () => {
    const { container } = render(<Palco />);
    ficarOcioso();
    const tocando = video(container);

    chegar();
    expect(video(container)).toBe(tocando);
  });

  it("clipe que falha dá lugar à imagem e não é pedido de novo", () => {
    const { container } = render(<Palco />);
    chegar();
    fireEvent.error(video(container)!);
    expect(video(container)).toBeNull();
    expect(imagem(container)).not.toBeNull();

    ficarOcioso();
    chegar();
    expect(video(container)).toBeNull();
  });

  it("aba oculta interrompe o clipe", () => {
    const { container } = render(<Palco />);
    ficarOcioso();
    expect(video(container)).not.toBeNull();

    trocarDeAba(true);
    expect(video(container)).toBeNull();
    expect(imagem(container)).not.toBeNull();
  });

  it("voltar à aba depois de 8 s merece aceno; antes disso, não", () => {
    const { container } = render(<Palco />);
    ficarOcioso();
    fireEvent.ended(video(container)!);

    trocarDeAba(true);
    trocarDeAba(false, 7_999);
    expect(video(container)).toBeNull();

    trocarDeAba(true);
    trocarDeAba(false, 8_000);
    expect(video(container)).not.toBeNull();
  });

  it("voltar à aba antes de o navegador ter ficado ocioso não pede o vídeo", () => {
    const { container } = render(<Palco />);
    trocarDeAba(true);
    trocarDeAba(false, 60_000);
    expect(video(container)).toBeNull();
  });

  it("ocioso com a aba oculta não acena para ninguém", () => {
    const { container } = render(<Palco />);
    trocarDeAba(true);
    ficarOcioso();
    expect(video(container)).toBeNull();
  });

  it("com menos movimento pedido, nem baixa o vídeo nem espera o ocioso", () => {
    menosMovimento = true;
    const { container } = render(<Palco />);
    ficarOcioso();
    chegar();
    trocarDeAba(true);
    trocarDeAba(false, 60_000);
    expect(video(container)).toBeNull();
    expect(imagem(container)).not.toBeNull();
    expect(pedirOcioso).not.toHaveBeenCalled();
  });

  it.each([{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }])(
    "com a conexão %o, fica a imagem",
    (conexao) => {
      Object.defineProperty(navigator, "connection", { value: conexao, configurable: true });
      const { container } = render(<Palco />);
      ficarOcioso();
      chegar();
      expect(video(container)).toBeNull();
    },
  );

  it("navegador sem suporte ao vídeo fica com a imagem", () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    const { container } = render(<Palco />);
    ficarOcioso();
    chegar();
    expect(video(container)).toBeNull();
  });

  it("ao sair da tela, desiste da espera (ocioso e load) e para de ouvir a aba", () => {
    const largarAba = vi.spyOn(document, "removeEventListener");
    const primeira = render(<Palco />);
    primeira.unmount();
    expect(cancelarOcioso).toHaveBeenCalledTimes(1);
    expect(largarAba).toHaveBeenCalledWith("visibilitychange", expect.any(Function));

    estadoDaPagina = "loading";
    const segunda = render(<Palco />);
    segunda.unmount();
    act(() => {
      window.dispatchEvent(new Event("load"));
    });
    expect(pedirOcioso).toHaveBeenCalledTimes(1);
  });

  it("sem requestIdleCallback (Safari), a espera é um prazo depois do load", () => {
    // só o setTimeout é de mentira: o relógio falso completo recriaria o requestIdleCallback
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestIdleCallback", undefined);
    const { container } = render(<Palco />);
    act(() => vi.advanceTimersByTime(1499));
    expect(video(container)).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(video(container)).not.toBeNull();
  });
});

describe("botão de suporte com a mascote", () => {
  const link = () => screen.getByRole("link", { name: "Falar com a Sofia no WhatsApp" });

  it.each([
    ["o foco do teclado", (el: HTMLElement) => fireEvent.focus(el)],
    ["o ponteiro", (el: HTMLElement) => fireEvent.pointerEnter(el)],
  ])("%s na mascote adianta o aceno", (_nome, chegarNoLink) => {
    // só o setTimeout é de mentira: o ocioso continua na mão do teste (e aqui não chega)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { container } = render(<FloatingWhatsApp />);
    act(() => vi.advanceTimersByTime(3000));
    expect(video(container)).toBeNull();

    chegarNoLink(link());
    expect(video(container)).not.toBeNull();
  });

  it("Esc fecha o balão e o botão continua", () => {
    vi.useFakeTimers();
    render(<FloatingWhatsApp />);
    act(() => vi.advanceTimersByTime(3000));
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("Sofia · Suporte Online")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("Sofia · Suporte Online")).toBeNull();
    expect(link()).toBeTruthy();
  });
});
