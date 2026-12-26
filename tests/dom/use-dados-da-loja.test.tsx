import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";

const VAZIO: string[] = [];

describe("useDadosDaLoja", () => {
  it("só devolve os dados da loja que os carregou", () => {
    const { result, rerender } = renderHook(({ loja }) => useDadosDaLoja(loja, VAZIO), {
      initialProps: { loja: "a" as string | null },
    });
    act(() => result.current.iniciar("a").gravar(["linha da A"]));
    expect(result.current.dados).toEqual(["linha da A"]);

    // troca para a B: no mesmo render, nada da A
    rerender({ loja: "b" });
    expect(result.current.dados).toBe(VAZIO);
    // sem loja: nada
    rerender({ loja: null });
    expect(result.current.dados).toBe(VAZIO);
  });

  it("resposta atrasada da A não grava depois da troca para a B", () => {
    const { result, rerender } = renderHook(({ loja }) => useDadosDaLoja(loja, VAZIO), {
      initialProps: { loja: "a" as string | null },
    });
    const cargaDaA = result.current.iniciar("a");
    rerender({ loja: "b" });
    const cargaDaB = result.current.iniciar("b");
    act(() => cargaDaB.gravar(["linha da B"]));
    act(() => cargaDaA.gravar(["linha da A"]));
    expect(cargaDaA.vale()).toBe(false);
    expect(result.current.dados).toEqual(["linha da B"]);
  });

  it("carregado distingue lista vazia de verdade de ainda-não-lido (ou falhou)", () => {
    const { result, rerender } = renderHook(({ loja }) => useDadosDaLoja(loja, VAZIO), {
      initialProps: { loja: "a" as string | null },
    });
    // nada lido: vazio, mas NÃO carregado (a tela deve bloquear gravações)
    expect(result.current.dados).toBe(VAZIO);
    expect(result.current.carregado).toBe(false);
    act(() => result.current.iniciar("a").gravar([]));
    expect(result.current.carregado).toBe(true);
    // troca de loja: volta a não carregado até a B responder
    rerender({ loja: "b" });
    expect(result.current.carregado).toBe(false);
  });

  it("só a carga mais recente da mesma loja grava", () => {
    const { result } = renderHook(() => useDadosDaLoja("a", VAZIO));
    const antiga = result.current.iniciar("a");
    const nova = result.current.iniciar("a");
    act(() => nova.gravar(["nova"]));
    act(() => antiga.gravar(["antiga"]));
    expect(result.current.dados).toEqual(["nova"]);
  });

  it("emVigor e ajustar seguem a loja atual", () => {
    const { result, rerender } = renderHook(({ loja }) => useDadosDaLoja(loja, VAZIO), {
      initialProps: { loja: "a" as string | null },
    });
    act(() => result.current.iniciar("a").gravar(["1", "2"]));
    act(() => result.current.ajustar((atuais) => [...atuais].reverse()));
    expect(result.current.dados).toEqual(["2", "1"]);
    expect(result.current.emVigor("a")).toBe(true);

    rerender({ loja: "b" });
    expect(result.current.emVigor("a")).toBe(false);
    // ajustar não mexe em dados de outra loja
    act(() => result.current.ajustar(() => ["intruso"]));
    rerender({ loja: "a" });
    expect(result.current.dados).toEqual(["2", "1"]);
  });
});
