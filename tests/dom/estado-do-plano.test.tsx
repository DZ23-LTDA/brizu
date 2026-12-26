import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Estado do plano para o selo do cabeçalho (PLANO-BRIZU 2.3f): vem do banco
// (dz23_plan_state). Carregando, sem loja ou com erro, nada: o selo some em vez
// de adivinhar pelo que a loja tem gravado.

const mocks = vi.hoisted(() => ({
  resposta: { data: null as unknown, error: null as unknown },
  chamadas: [] as Array<{ nome: string; args: unknown }>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      mocks.chamadas.push({ nome, args });
      return Promise.resolve(mocks.resposta);
    },
  },
}));

const { useEstadoDoPlano } = await import("@/hooks/use-estado-do-plano");

function envolver() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  mocks.resposta = { data: null, error: null };
  mocks.chamadas = [];
});

describe("useEstadoDoPlano", () => {
  it("lê dz23_plan_state da loja e devolve tier e acesso", async () => {
    mocks.resposta = {
      data: [{ tier: "pro", access: "RESTRICTED", status: "canceled", in_trial: false }],
      error: null,
    };
    const { result } = renderHook(() => useEstadoDoPlano("loja-a"), { wrapper: envolver() });
    await waitFor(() => expect(result.current).toEqual({ tier: "pro", access: "RESTRICTED" }));
    expect(mocks.chamadas).toEqual([{ nome: "dz23_plan_state", args: { _shop_id: "loja-a" } }]);
  });

  it("erro do banco: null (o selo some)", async () => {
    mocks.resposta = { data: null, error: { message: "falhou" } };
    const { result } = renderHook(() => useEstadoDoPlano("loja-a"), { wrapper: envolver() });
    await waitFor(() => expect(mocks.chamadas.length).toBe(1));
    expect(result.current).toBeNull();
  });

  it("sem loja: não consulta e devolve null", () => {
    const { result } = renderHook(() => useEstadoDoPlano(null), { wrapper: envolver() });
    expect(result.current).toBeNull();
    expect(mocks.chamadas).toEqual([]);
  });
});
