import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// useUserContexts (PLANO-BRIZU 2.3g): leituras que falhavam eram engolidas (a
// lista saía só com o que veio, como se a pessoa não tivesse as outras lojas) e
// uma promessa rejeitada deixava o carregamento girando para sempre. Agora o
// hook diz `erro`, mantém os contextos que carregaram e `recarregar` relê em
// todas as instâncias.

type Modo = "ok" | "erro" | "rejeita";
const mocks = vi.hoisted(() => ({
  membros: "ok" as Modo,
  lojas: "ok" as Modo,
  leiturasDeMembros: 0,
}));

function resposta(modo: Modo, data: unknown) {
  if (modo === "rejeita") return Promise.reject(new Error("rede"));
  return Promise.resolve(
    modo === "erro" ? { data: null, error: { message: "falhou" } } : { data, error: null },
  );
}

function consulta(fazer: () => Promise<unknown>) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in"]) q[m] = () => q;
  q.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
    fazer().then(ok, falha);
  return q;
}

// sessão ESTÁVEL entre renderizações, como o hook real (o efeito depende do user)
const AUTH = vi.hoisted(() => ({ user: { id: "u-1" } as { id: string }, loading: false }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => AUTH }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      if (tabela === "user_roles") return consulta(() => resposta("ok", []));
      if (tabela === "shop_members")
        return consulta(() => {
          mocks.leiturasDeMembros += 1;
          return resposta(mocks.membros, [{ shop_id: "loja-1", role: "owner" }]);
        });
      if (tabela === "clients") return consulta(() => resposta("ok", []));
      if (tabela === "shops")
        return consulta(() => resposta(mocks.lojas, [{ id: "loja-1", name: "Loja Um" }]));
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: () => Promise.resolve({ data: [], error: null }),
  },
}));

const { useUserContexts } = await import("@/hooks/use-contexts");

beforeEach(() => {
  localStorage.clear();
  mocks.membros = "ok";
  mocks.lojas = "ok";
  mocks.leiturasDeMembros = 0;
  AUTH.user = { id: "u-1" };
});

describe("useUserContexts: leitura que falha", () => {
  it("tudo carregou: sem erro, com a loja", async () => {
    const { result } = renderHook(() => useUserContexts());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.erro).toBe(false);
    expect(result.current.contexts.some((c) => c.shopId === "loja-1")).toBe(true);
  });

  it.each(["membros", "lojas"] as const)(
    "%s com erro: avisa e mantém o que carregou (quem usa não quebra)",
    async (qual) => {
      if (qual === "membros") mocks.membros = "erro";
      else mocks.lojas = "erro";
      const { result } = renderHook(() => useUserContexts());
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.erro).toBe(true);
      expect(result.current.contexts).toContainEqual(
        expect.objectContaining({ label: "Minha conta", path: "/app" }),
      );
    },
  );

  it("promessa rejeitada: para de carregar e avisa, em vez de girar para sempre", async () => {
    mocks.membros = "rejeita";
    const { result } = renderHook(() => useUserContexts());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.erro).toBe(true);
  });

  it("recarregar relê em todas as instâncias e limpa o erro", async () => {
    mocks.membros = "erro";
    const a = renderHook(() => useUserContexts());
    const b = renderHook(() => useUserContexts());
    await waitFor(() => expect(a.result.current.erro && b.result.current.erro).toBe(true));
    const antes = mocks.leiturasDeMembros;

    mocks.membros = "ok";
    await act(async () => {
      a.result.current.recarregar();
    });
    await waitFor(() => expect(b.result.current.erro).toBe(false));
    expect(a.result.current.erro).toBe(false);
    expect(mocks.leiturasDeMembros).toBe(antes + 2);
    expect(b.result.current.contexts.some((c) => c.shopId === "loja-1")).toBe(true);
  });

  it("trocou de usuário e a leitura do novo falhou: nada da conta anterior fica", async () => {
    const { result, rerender } = renderHook(() => useUserContexts());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.contexts.some((c) => c.shopId === "loja-1")).toBe(true);

    mocks.membros = "rejeita";
    AUTH.user = { id: "u-2" };
    rerender();
    // já no render da troca a lista da conta anterior não aparece
    expect(result.current.contexts.some((c) => c.shopId === "loja-1")).toBe(false);
    await waitFor(() => expect(result.current.erro).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.contexts).toEqual([]);
    expect(result.current.active).toBeNull();
  });

  it("o aviso de uma conta não passa para a outra", async () => {
    mocks.membros = "erro";
    const { result, rerender } = renderHook(() => useUserContexts());
    await waitFor(() => expect(result.current.erro).toBe(true));
    AUTH.user = { id: "u-2" };
    rerender();
    expect(result.current.erro).toBe(false);
  });
});
