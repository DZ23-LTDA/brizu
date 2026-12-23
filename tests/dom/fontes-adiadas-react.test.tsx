import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ELEMENTOS_POR_BLOCO } from "@/lib/blocos-da-troca";
import { ATRIBUTO_FONTES, VALOR_ADIADAS, carregarFontesAdiadas } from "@/lib/fontes-adiadas";
import { ATRIBUTO_BLOCO_PRONTO, TETO_DA_TROCA_MS } from "@/lib/troca-em-partes";

// A Inter entra por blocos (E4d) com atributos escritos fora do React, depois
// da hidratação. Aqui, com React de verdade: a hidratação não reclama, uma
// re-renderização no meio da troca não desfaz o que já trocou, um bloco que o
// React troca por outro nó no meio não fica para trás, e no fim não sobra marca
// no <html> nem atributo em nó nenhum.

/** Cada seção perto do teto de elementos de um passo: uma seção por passo, sem ser quebrada. */
function Recheio() {
  return (
    <>
      {Array.from({ length: ELEMENTOS_POR_BLOCO - 1 }, (_, i) => (
        <span key={i}>.</span>
      ))}
    </>
  );
}

function Pagina({ contador, chave }: { contador: number; chave: string }) {
  return (
    <>
      <header>Cabeçalho</header>
      <main>
        <section>
          <p>Hero {contador}</p>
          <Recheio />
        </section>
        <section key={chave}>
          Seção do meio
          <Recheio />
        </section>
        <section>
          Seção de baixo
          <Recheio />
        </section>
      </main>
      <footer>Rodapé</footer>
    </>
  );
}

/** Quadro e ocioso disparados pelo teste, um passo por vez. */
function janelaControlada() {
  let proximo = 0;
  const pendentes = new Map<number, () => void>();
  const marcar = (fn: () => void) => {
    pendentes.set(++proximo, fn);
    return proximo;
  };
  return {
    passo: () => {
      const itens = [...pendentes.values()];
      pendentes.clear();
      itens.forEach((fn) => fn());
    },
    janela: {
      innerHeight: 844,
      requestAnimationFrame: marcar,
      cancelAnimationFrame: (id: number) => void pendentes.delete(id),
      requestIdleCallback: (fn: () => void) => marcar(fn),
      cancelIdleCallback: (id: number) => void pendentes.delete(id),
      // o teto (TETO_DA_TROCA_MS) nunca dispara aqui: o teste anda passo a passo
      setTimeout: (fn: () => void, ms: number) =>
        (ms === TETO_DA_TROCA_MS ? 0 : marcar(fn)) as unknown as ReturnType<typeof setTimeout>,
      clearTimeout: () => undefined,
    },
  };
}

const assentar = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("a Inter por blocos com React de verdade", () => {
  let raiz: Root | undefined;
  let container: HTMLDivElement;
  const erros = vi.fn();

  beforeEach(() => {
    // act() direto do React (sem a Testing Library, que ligaria isto sozinha)
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, "error").mockImplementation(erros);
    Object.defineProperty(document, "fonts", {
      value: { load: async () => [{ status: "loaded" }] },
      configurable: true,
    });
    document.documentElement.setAttribute(ATRIBUTO_FONTES, VALOR_ADIADAS);
    container = document.createElement("div");
    container.innerHTML = renderToString(<Pagina contador={0} chave="a" />);
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => raiz?.unmount());
    container.remove();
    document.documentElement.removeAttribute(ATRIBUTO_FONTES);
    vi.restoreAllMocks();
    erros.mockReset();
  });

  it("re-renderização e troca de nó no meio da troca: o que trocou fica, nada fica para trás, e no fim não sobra marca nem atributo", async () => {
    const recuperaveis = vi.fn();
    await act(async () => {
      raiz = hydrateRoot(container, <Pagina contador={0} chave="a" />, {
        onRecoverableError: recuperaveis,
      });
    });
    const j = janelaControlada();
    const carga = carregarFontesAdiadas({
      documento: document,
      janela: j.janela,
      armazenamento: { setItem: () => undefined },
    });
    const andar = async (vezes: number) => {
      for (let i = 0; i < vezes; i++) {
        j.passo();
        await assentar();
      }
    };
    await assentar(); // as duas fontes baixam
    // a Sora (um ocioso), depois o cabeçalho e o hero (cada bloco com quadro e ocioso)
    await andar(1);
    await andar(4);
    const cabecalho = container.querySelector("header")!;
    const hero = container.querySelector("main > section")!;
    expect(cabecalho.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(true);
    expect(hero.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(true);
    const meioVelho = container.querySelectorAll("main > section")[1]!;
    expect(meioVelho.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(false);

    // o React re-renderiza o hero (texto novo) e troca a seção do meio por outro nó
    act(() => raiz!.render(<Pagina contador={1} chave="b" />));
    expect(container.querySelector("main > section")).toBe(hero);
    expect(hero.querySelector("p")!.textContent).toBe("Hero 1");
    // a re-renderização não tira o atributo que o React não pôs: o hero segue na Inter
    expect(hero.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(true);
    const meioNovo = container.querySelectorAll("main > section")[1]!;
    expect(meioNovo).not.toBe(meioVelho);
    expect(meioVelho.isConnected).toBe(false);

    // o resto da troca lê os blocos do DOM de agora: o nó novo do meio entra
    for (let i = 0; i < 40 && document.documentElement.hasAttribute(ATRIBUTO_FONTES); i++) {
      await andar(1);
      if (meioNovo.hasAttribute(ATRIBUTO_BLOCO_PRONTO)) break;
    }
    expect(meioNovo.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(true);
    expect(meioVelho.hasAttribute(ATRIBUTO_BLOCO_PRONTO)).toBe(false);

    for (let i = 0; i < 40; i++) await andar(1);
    await expect(carga).resolves.toBe("carregou");
    expect(document.documentElement.hasAttribute(ATRIBUTO_FONTES)).toBe(false);
    expect(document.querySelectorAll(`[${ATRIBUTO_BLOCO_PRONTO}]`)).toHaveLength(0);
    // nem aviso de hidratação, nem erro recuperável
    expect(recuperaveis).not.toHaveBeenCalled();
    expect(erros).not.toHaveBeenCalled();
  });
});
