import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Sessão do /agendar com o cliente sob demanda (hidratação, fatia 3): a ordem
// entre o evento de login/saída e a leitura inicial (getSession) não pode
// deixar a tela com a sessão errada.

type Ouvinte = (evento: string, sessao: unknown) => void;
const sb = vi.hoisted(() => ({
  ouvinte: null as null | ((evento: string, sessao: unknown) => void),
  responderLeitura: (_: unknown) => {},
  recusarLeitura: (_: unknown) => {},
  cancelar: vi.fn(),
  clientePendurado: false,
}));
vi.mock("@/integrations/supabase/client-sob-demanda", () => ({
  carregarSupabase: () =>
    sb.clientePendurado
      ? new Promise(() => {})
      : Promise.resolve({
          auth: {
            onAuthStateChange: (cb: Ouvinte) => {
              sb.ouvinte = cb;
              return { data: { subscription: { unsubscribe: sb.cancelar } } };
            },
            getSession: () =>
              new Promise((ok, erro) => {
                sb.responderLeitura = ok;
                sb.recusarLeitura = erro;
              }),
          },
        }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { useSessaoDoAgendar, PRAZO_DA_LEITURA_MS } =
  await import("@/components/booking-wizard/sessao-do-agendar");

const ANA = { user: { id: "u1", email: "ana@exemplo.com.br" } };
const semSessao = { data: { session: null } };
const comSessao = { data: { session: ANA } };

async function montar() {
  const aoEntrar = vi.fn();
  const r = renderHook(() => useSessaoDoAgendar(aoEntrar));
  // o cliente chega e a assinatura sai antes da leitura inicial responder
  await act(async () => {});
  expect(sb.ouvinte).not.toBeNull();
  return { ...r, aoEntrar };
}

describe("useSessaoDoAgendar", () => {
  beforeEach(() => {
    sb.clientePendurado = false;
    sb.ouvinte = null;
    sb.cancelar.mockClear();
  });

  it("leitura inicial com sessão: usuário, resolvido e promove o rascunho", async () => {
    const { result, aoEntrar } = await montar();
    expect(result.current.authResolved).toBe(false);
    await act(async () => sb.responderLeitura(comSessao));
    expect(result.current.authResolved).toBe(true);
    expect(result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
    expect(aoEntrar).toHaveBeenCalledTimes(1);
  });

  it("entrou enquanto a leitura estava pendente: a leitura atrasada (sem sessão) não desfaz", async () => {
    const { result, aoEntrar } = await montar();
    act(() => sb.ouvinte!("SIGNED_IN", ANA));
    await act(async () => sb.responderLeitura(semSessao));
    expect(result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
    expect(result.current.authResolved).toBe(true);
    expect(aoEntrar).toHaveBeenCalledTimes(1);
  });

  it("saiu enquanto a leitura estava pendente: a leitura atrasada (com sessão) não a revive", async () => {
    const { result, aoEntrar } = await montar();
    act(() => sb.ouvinte!("SIGNED_OUT", null));
    await act(async () => sb.responderLeitura(comSessao));
    expect(result.current.authedUser).toBeNull();
    expect(aoEntrar).not.toHaveBeenCalled();
  });

  it("evento que não muda a sessão (renovação do token) não conta como mais novo", async () => {
    const { result } = await montar();
    act(() => sb.ouvinte!("TOKEN_REFRESHED", ANA));
    await act(async () => sb.responderLeitura(semSessao));
    expect(result.current.authedUser).toBeNull();
  });

  it("leitura inicial falhou: resolvido como visitante, sem promover", async () => {
    const { result, aoEntrar } = await montar();
    await act(async () => sb.recusarLeitura(new Error("armazenamento indisponível")));
    expect(result.current.authResolved).toBe(true);
    expect(result.current.authedUser).toBeNull();
    expect(aoEntrar).not.toHaveBeenCalled();
  });

  it("leitura pendurada: depois do prazo vale visitante, e um login depois ainda conta", async () => {
    vi.useFakeTimers();
    try {
      const { result, aoEntrar } = await montar();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PRAZO_DA_LEITURA_MS - 1);
      });
      expect(result.current.authResolved).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current.authResolved).toBe(true);
      expect(result.current.authedUser).toBeNull();
      act(() => sb.ouvinte!("SIGNED_IN", ANA));
      expect(result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
      expect(aoEntrar).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leitura chega depois do prazo: ainda vale, e promove o rascunho", async () => {
    vi.useFakeTimers();
    try {
      const { result, aoEntrar } = await montar();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PRAZO_DA_LEITURA_MS);
      });
      expect(result.current.authResolved).toBe(true);
      expect(result.current.authedUser).toBeNull();
      await act(async () => sb.responderLeitura(comSessao));
      expect(result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
      expect(aoEntrar).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("o próprio cliente pendurou: depois do prazo a tela segue como visitante", async () => {
    sb.clientePendurado = true;
    vi.useFakeTimers();
    try {
      const r = renderHook(() => useSessaoDoAgendar(vi.fn()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PRAZO_DA_LEITURA_MS);
      });
      expect(r.result.current.authResolved).toBe(true);
      expect(r.result.current.authedUser).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releitura que falha (troca de loja, dias ou fuso) não tira ninguém da conta", async () => {
    let aoEntrar = vi.fn();
    const r = renderHook(() => useSessaoDoAgendar(aoEntrar));
    await act(async () => {});
    await act(async () => sb.responderLeitura(comSessao));
    expect(r.result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
    aoEntrar = vi.fn();
    r.rerender();
    await act(async () => {});
    await act(async () => sb.recusarLeitura(new Error("renovação falhou")));
    expect(r.result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
    aoEntrar = vi.fn();
    r.rerender();
    await act(async () => {});
    await act(async () =>
      sb.responderLeitura({ data: { session: null }, error: new Error("refresh") }),
    );
    expect(r.result.current.authedUser).toEqual({ id: "u1", email: "ana@exemplo.com.br" });
  });

  it("ao sair da tela, cancela a assinatura", async () => {
    const { unmount } = await montar();
    unmount();
    expect(sb.cancelar).toHaveBeenCalledTimes(1);
  });
});
