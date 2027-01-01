import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useAlturaDoCabecalho,
  VARIAVEL_ALTURA_CABECALHO,
  VARIAVEL_FIM_DO_CABECALHO,
} from "@/hooks/use-altura-do-cabecalho";

const alturaDaRaiz = () =>
  document.documentElement.style.getPropertyValue(VARIAVEL_ALTURA_CABECALHO);
const fimNaRaiz = () => document.documentElement.style.getPropertyValue(VARIAVEL_FIM_DO_CABECALHO);

function Cabecalho() {
  const ref = useAlturaDoCabecalho();
  return <header ref={ref}>cabeçalho</header>;
}

/** Igual ao layout do painel: o cabeçalho só aparece depois de um carregamento. */
function LayoutComCarregamento() {
  const [carregado, setCarregado] = useState(false);
  const ref = useAlturaDoCabecalho();
  return (
    <>
      {carregado ? <header ref={ref}>cabeçalho</header> : <p>carregando</p>}
      <button type="button" onClick={() => setCarregado(true)}>
        pronto
      </button>
    </>
  );
}

describe("useAlturaDoCabecalho", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty(VARIAVEL_ALTURA_CABECALHO);
    document.documentElement.style.removeProperty(VARIAVEL_FIM_DO_CABECALHO);
  });

  it("publica a altura real do cabeçalho na raiz e a remove ao desmontar", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(112);
    const { unmount } = render(<Cabecalho />);

    expect(alturaDaRaiz()).toBe("112px");

    unmount();
    expect(alturaDaRaiz()).toBe("");
  });

  it("mede o cabeçalho que entra depois do primeiro render (layout com carregamento)", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(96);
    const { getByRole, findByText } = render(<LayoutComCarregamento />);

    expect(alturaDaRaiz()).toBe("");
    await act(async () => {
      getByRole("button", { name: "pronto" }).click();
    });
    await findByText("cabeçalho");

    expect(alturaDaRaiz()).toBe("96px");
  });

  it("diz onde o cabeçalho termina: aviso da conta acima dele, rolagem e aviso fechado", () => {
    const observados: Element[] = [];
    let medir = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(aoMudar: () => void) {
          medir = aoMudar;
        }
        observe(e: Element) {
          observados.push(e);
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(113);
    let fim = 352.75;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ bottom: fim }) as DOMRect,
    );
    const { unmount } = render(<Cabecalho />);
    expect(fimNaRaiz()).toBe("353px");

    fim = 113;
    window.dispatchEvent(new Event("scroll"));
    expect(fimNaRaiz()).toBe("113px");

    // rolar sem mudar a medida não regrava: cada gravação na raiz refaz o estilo da página
    const gravacoes = vi.spyOn(document.documentElement.style, "setProperty");
    window.dispatchEvent(new Event("scroll"));
    expect(gravacoes).not.toHaveBeenCalled();

    // o aviso que fecha não muda o tamanho do cabeçalho, só o da página
    fim = 200;
    expect(observados).toContain(document.body);
    medir();
    expect(fimNaRaiz()).toBe("200px");
    expect(alturaDaRaiz()).toBe("113px");

    unmount();
    expect(fimNaRaiz()).toBe("");
    window.dispatchEvent(new Event("scroll"));
    expect(fimNaRaiz()).toBe("");
  });
});
