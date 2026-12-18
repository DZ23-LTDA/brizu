import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAlturaDoCabecalho, VARIAVEL_ALTURA_CABECALHO } from "@/hooks/use-altura-do-cabecalho";

const alturaDaRaiz = () =>
  document.documentElement.style.getPropertyValue(VARIAVEL_ALTURA_CABECALHO);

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
    document.documentElement.style.removeProperty(VARIAVEL_ALTURA_CABECALHO);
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
});
