/**
 * A chave de idempotência do resgate (tela da dona, admin/fidelidade): a mesma
 * intenção leva a mesma chave em toda tentativa (retry depois de resposta
 * perdida ou clique repetido não debita de novo no servidor); uma intenção nova
 * (depois do sucesso ou ao trocar cliente/recompensa) leva outra chave.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useChaveDeIntencao } from "@/hooks/use-chave-de-intencao";

describe("chave de idempotência por intenção", () => {
  it("o retry da mesma intenção leva a mesma chave", () => {
    const { result, rerender } = renderHook(() => useChaveDeIntencao());
    const primeira = result.current.atual();
    rerender();
    expect(result.current.atual()).toBe(primeira);
    // entre o servidor aceitar de 8 a 200 caracteres
    expect(primeira.length).toBeGreaterThanOrEqual(8);
    expect(primeira.length).toBeLessThanOrEqual(200);
  });

  it("uma intenção nova (sucesso ou troca da seleção) leva outra chave", () => {
    const { result } = renderHook(() => useChaveDeIntencao());
    const primeira = result.current.atual();
    result.current.nova();
    const segunda = result.current.atual();
    expect(segunda).not.toBe(primeira);
    expect(result.current.atual()).toBe(segunda);
  });

  it("cada tela (montagem) tem a sua chave", () => {
    const a = renderHook(() => useChaveDeIntencao()).result.current.atual();
    const b = renderHook(() => useChaveDeIntencao()).result.current.atual();
    expect(a).not.toBe(b);
  });
});
