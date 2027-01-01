// @vitest-environment jsdom
// Item 1 (lote 6): a escolha de cliente na fila/agenda é por BUSCA NO SERVIDOR e mostra o telefone
// mascarado ao lado do nome — assim duas clientes com o MESMO nome não ficam idênticas. (A busca por
// telefone em si é coberta por tests/unit/busca-de-cliente.test.ts, filtroDaBusca.)
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";

// cmdk usa ResizeObserver e scrollIntoView, que o jsdom não traz
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const busca = (clientes: Array<{ id: string; name: string; phone: string | null }>) => ({
  termo: "maria",
  setTermo: vi.fn(),
  clientes,
  buscando: false,
  erro: false,
  mais: false,
});

const opcoes = () => screen.queryAllByRole("option").filter((o) => o.tagName !== "OPTION");

describe("BuscaDeCliente: homônimas distinguíveis pelo telefone mascarado", () => {
  it("duas clientes com o mesmo nome aparecem com telefones mascarados diferentes", () => {
    render(
      <BuscaDeCliente
        busca={busca([
          { id: "a", name: "Maria Silva", phone: "61999990000" },
          { id: "b", name: "Maria Silva", phone: "61988881111" },
        ])}
        escolhido={null}
        onEscolher={vi.fn()}
      />,
    );
    const textos = opcoes().map((o) => o.textContent ?? "");
    expect(textos).toHaveLength(2);
    // o nome repete, mas o final do telefone (mascarado) separa as duas
    expect(textos.every((t) => t.includes("Maria Silva"))).toBe(true);
    expect(textos.some((t) => t.endsWith("-0000"))).toBe(true);
    expect(textos.some((t) => t.endsWith("-1111"))).toBe(true);
  });
});
