// "Agora são 14:32 aí no estabelecimento?" (migração 20261124003260).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  municipio: { data: { fuso: "America/Manaus" } as unknown, error: null as unknown },
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: () => Promise.resolve(mocks.municipio) }),
      }),
    }),
  },
}));

import { FusoDaLoja } from "@/components/admin/fuso-da-loja";

const SEM_RESPOSTA = { escolhido: null, confirmadoEm: null };
const onResposta = vi.fn();

function montar(props: Partial<Parameters<typeof FusoDaLoja>[0]> = {}) {
  return render(
    <FusoDaLoja
      shopId="loja-1"
      codigoIbge={1302603}
      emUso="America/Sao_Paulo"
      resposta={SEM_RESPOSTA}
      onResposta={onResposta}
      {...props}
    />,
  );
}

beforeEach(() => {
  // 14:32 em Brasília, 13:32 em Manaus, 12:32 no Acre, 15:32 em Noronha
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-24T17:32:00Z") });
  mocks.municipio = { data: { fuso: "America/Manaus" }, error: null };
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("FusoDaLoja", () => {
  it("loja de Manaus: pergunta pela hora de Manaus e o Sim grava o fuso do município", async () => {
    montar();
    expect(
      await screen.findByRole("group", { name: "Agora são 13:32 aí no estabelecimento?" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Sim, é essa hora" }));
    await waitFor(() =>
      expect(onResposta).toHaveBeenCalledWith({ escolhido: "America/Manaus", confirmadoEm: null }),
    );
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_confirmar_fuso_da_loja", {
      _shop_id: "loja-1",
      _fuso: "America/Manaus",
    });
  });

  it("Não: mostra a hora de cada outro relógio, sem o que ela já recusou", async () => {
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Não, é outra hora" }));
    const nomes = screen.getAllByRole("button").map((b) => b.textContent);
    expect(nomes).toEqual([
      "15:32horário de Fernando de Noronha",
      "14:32horário de Brasília",
      "12:32horário do Acre",
      "Voltar",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /12:32/ }));
    await waitFor(() =>
      expect(onResposta).toHaveBeenCalledWith({
        escolhido: "America/Rio_Branco",
        confirmadoEm: null,
      }),
    );
  });

  it("sem município definido, pergunta pelo relógio em uso", () => {
    montar({ codigoIbge: null });
    expect(
      screen.getByRole("group", { name: "Agora são 14:32 aí no estabelecimento?" }),
    ).toBeVisible();
  });

  it("a hora da pergunta anda com o relógio", async () => {
    montar({ codigoIbge: null });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(
      screen.getByRole("group", { name: "Agora são 14:33 aí no estabelecimento?" }),
    ).toBeVisible();
  });

  it("confirmado: mostra o relógio e não pergunta; dá para corrigir com todas as opções", async () => {
    mocks.municipio = { data: { fuso: "America/Sao_Paulo" }, error: null };
    montar({
      codigoIbge: 3550308,
      resposta: { escolhido: "America/Sao_Paulo", confirmadoEm: "2026-12-24T12:00:00Z" },
    });
    expect(screen.getByTestId("fuso-respondido")).toHaveTextContent(
      "Relógio do estabelecimento: 14:32, horário de Brasília.",
    );
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Corrigir o relógio" }));
    expect(await screen.findByRole("button", { name: /14:32/ })).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(5);
  });

  it("escolha diferente do relógio em uso: diz que a agenda ainda mostra o outro", () => {
    montar({ resposta: { escolhido: "America/Manaus", confirmadoEm: null } });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sua resposta está guardada, mas a agenda ainda usa o horário de Brasília.",
    );
  });

  it("sem permissão: mostra o motivo em português e não muda a resposta", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "forbidden: só a dona" },
    });
    montar({ codigoIbge: null });
    fireEvent.click(screen.getByRole("button", { name: "Sim, é essa hora" }));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/forbidden/);
    expect(onResposta).not.toHaveBeenCalled();
  });

  it("falha ao ler o município: não adivinha a hora e oferece tentar de novo", async () => {
    mocks.municipio = { data: null, error: { message: "Failed to fetch" } };
    montar();
    expect(await screen.findByRole("alert")).toHaveTextContent("relógio da sua cidade");
    expect(screen.queryByText(/aí no estabelecimento/)).toBeNull();
    mocks.municipio = { data: { fuso: "America/Manaus" }, error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/aí no estabelecimento/)).toBeVisible();
  });
});
