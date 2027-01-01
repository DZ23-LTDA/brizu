// As três perguntas depois de criar o estabelecimento e o "Comece por aqui" do Início: puláveis, nunca
// seguram a pessoa, e o bloco só existe para quem respondeu e não dispensou.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), estado: null as unknown, contagem: 0 }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    from: (tabela: string) => ({
      select: () => ({
        eq: () =>
          tabela === "shop_onboarding_state"
            ? { maybeSingle: async () => ({ data: m.estado, error: null }) }
            : Promise.resolve({ count: m.contagem, error: null }),
      }),
    }),
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...a }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to} {...a}>
      {children}
    </a>
  ),
}));

const { PerguntasDoComeco, ESPERA_MAXIMA_MS } =
  await import("@/components/shop/perguntas-do-comeco");
const { ComecePorAqui } = await import("@/components/admin/comece-por-aqui");

beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  m.estado = null;
  m.contagem = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const botao = (nome: RegExp | string) => screen.getByRole("button", { name: nome });

describe("perguntas do começo", () => {
  it("pular segue sem gravar", () => {
    const seguir = vi.fn();
    render(<PerguntasDoComeco shopId="loja" aoSeguir={seguir} />);
    fireEvent.click(botao("Pular"));
    expect(seguir).toHaveBeenCalledTimes(1);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("continuar grava só os códigos marcados", async () => {
    const seguir = vi.fn();
    render(<PerguntasDoComeco shopId="loja" aoSeguir={seguir} />);
    fireEvent.click(screen.getByRole("radio", { name: "Outro sistema" }));
    fireEvent.click(screen.getByRole("radio", { name: "Só eu" }));
    fireEvent.click(botao("Continuar"));
    await waitFor(() => expect(seguir).toHaveBeenCalled());
    expect(m.rpc).toHaveBeenCalledWith("brizu_responder_cadastro", {
      _shop_id: "loja",
      _agenda: "outro_sistema",
      _problema: null,
      _pessoas: "so_eu",
    });
  });

  it("falha ou demora ao gravar não seguram a pessoa", async () => {
    vi.useFakeTimers();
    m.rpc.mockReturnValue(new Promise(() => {}));
    const seguir = vi.fn();
    render(<PerguntasDoComeco shopId="loja" aoSeguir={seguir} />);
    fireEvent.click(screen.getByRole("radio", { name: "Faltas" }));
    fireEvent.click(botao("Continuar"));
    await act(() => vi.advanceTimersByTimeAsync(ESPERA_MAXIMA_MS));
    expect(seguir).toHaveBeenCalledTimes(1);
  });
});

const loja = { id: "loja", cover_url: null, marketplace_visible: false };
const com = (tela: ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{tela}</QueryClientProvider>);
const comRespostas = (r: object) => ({ integrations_state: { primeiras_respostas: r } });

describe("Comece por aqui", () => {
  it("sem resposta ou dispensado, não aparece", async () => {
    for (const estado of [
      null,
      { integrations_state: {} },
      comRespostas({ dispensado: true, problema: "faltas" }),
    ]) {
      m.estado = estado;
      com(<ComecePorAqui loja={loja} />);
      await act(async () => {});
      expect(screen.queryByText("Comece por aqui")).toBeNull();
      cleanup();
    }
  });

  it("mostra até 4 passos na ordem da resposta e dispensa para sempre", async () => {
    m.estado = comRespostas({ agenda: "outro_sistema", problema: "faltas", pessoas: "de_2_a_5" });
    com(<ComecePorAqui loja={loja} />);
    await screen.findByText("Comece por aqui");
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(4);
    expect(links[0]).toHaveAttribute("href", "/admin/clientes");
    fireEvent.click(botao(/Dispensar/));
    await waitFor(() => expect(screen.queryByText("Comece por aqui")).toBeNull());
    expect(m.rpc).toHaveBeenCalledWith("brizu_dispensar_comece_por_aqui", { _shop_id: "loja" });
  });

  it("dispensado, não volta ao remontar com o mesmo cache", async () => {
    m.estado = comRespostas({ problema: "faltas" });
    const cache = new QueryClient();
    const tela = (
      <QueryClientProvider client={cache}>
        <ComecePorAqui loja={loja} />
      </QueryClientProvider>
    );
    const primeira = render(tela);
    await screen.findByText("Comece por aqui");
    fireEvent.click(botao(/Dispensar/));
    await waitFor(() => expect(cache.getQueryData(["comece-por-aqui", "loja"])).toBeNull());
    primeira.unmount();
    render(tela);
    expect(screen.queryByText("Comece por aqui")).toBeNull();
  });

  it("se dispensar falhar, o bloco volta e diz", async () => {
    m.estado = comRespostas({ problema: "faltas" });
    m.rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    com(<ComecePorAqui loja={loja} />);
    await screen.findByText("Comece por aqui");
    fireEvent.click(botao(/Dispensar/));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
