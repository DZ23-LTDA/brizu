// @vitest-environment jsdom
// Consultor de crescimento: leitura que falha (qualquer página) derruba os números da tela, com o
// aviso; nunca mostra o que veio como se fosse o total (R63 lote 2).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mundo = vi.hoisted(() => ({
  componentes: [] as Array<() => ReactNode>,
  atendimentos: vi.fn(),
  notas: vi.fn(),
  eventos: vi.fn(),
  datasEspeciais: vi.fn(),
  fechamentos: [] as Array<{ starts_at: string; ends_at: string }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: { component: () => ReactNode }) => {
    mundo.componentes.push(o.component);
    return o;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a" }, shopId: "shop-a", loading: false }),
}));
vi.mock("@/lib/loja/leituras-do-crescimento", () => ({
  lerAtendimentosDoCrescimento: (...a: unknown[]) => mundo.atendimentos(...a),
  lerNotasDoPeriodo: (...a: unknown[]) => mundo.notas(...a),
  contarEventos: (...a: unknown[]) => mundo.eventos(...a),
}));
vi.mock("@/integrations/supabase/client", () => {
  // a semana inteira fechada: só as datas com horário próprio dão capacidade
  const semana = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    opens_at: null,
    closes_at: null,
    closed: true,
  }));
  const from = (tabela: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "gte"]) q[m] = () => q;
    q.then = (ok: (r: unknown) => unknown) =>
      ok({
        data:
          tabela === "business_hours"
            ? semana
            : tabela === "barber_schedule_blocks"
              ? mundo.fechamentos
              : [],
        error: null,
      });
    return q;
  };
  return { supabase: { from, rpc: () => mundo.datasEspeciais() } };
});

await import("@/routes/_authenticated/admin/growth");
const Crescimento = () => mundo.componentes[0]!();

const hoje = () => new Date().toISOString();
const atendimento = (i: number, status = "completed") => ({
  id: `a${i}`,
  status,
  price: 100,
  starts_at: hoje(),
  ends_at: null,
  professional_id: null,
  service_id: null,
  client_id: null,
});

beforeEach(() => {
  mundo.atendimentos.mockReset().mockResolvedValue([atendimento(1), atendimento(2)]);
  mundo.notas.mockReset().mockResolvedValue([{ rating: 5 }]);
  mundo.eventos.mockReset().mockResolvedValue(0);
  mundo.datasEspeciais.mockReset().mockResolvedValue({ data: [], error: null });
  mundo.fechamentos = [];
});
afterEach(cleanup);

describe("Consultor de crescimento: leitura incompleta", () => {
  it("leituras completas: mostra o consultor, sem aviso", async () => {
    render(<Crescimento />);
    expect(await screen.findByRole("heading", { name: /consultor de crescimento/i })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uma página dos atendimentos falhou: só o aviso, nenhum número, e tentar de novo recupera", async () => {
    mundo.atendimentos.mockRejectedValueOnce(new Error("Erro ao carregar os atendimentos"));
    render(<Crescimento />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Alguns dados não carregaram. Tente de novo.",
    );
    // nada de números nem recomendações calculados sobre o que faltou
    expect(screen.queryByRole("heading", { name: /consultor de crescimento/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("heading", { name: /consultor de crescimento/i })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mundo.atendimentos).toHaveBeenCalledTimes(2);
  });

  it("falha nas avaliações ou nas contagens também derruba os números", async () => {
    mundo.notas.mockRejectedValueOnce(new Error("x"));
    const { unmount } = render(<Crescimento />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    unmount();
    mundo.eventos.mockRejectedValueOnce(new Error("x"));
    render(<Crescimento />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByRole("heading", { name: /consultor de crescimento/i })).toBeNull();
  });
});

describe("Consultor de crescimento: ocupação nas datas com horário próprio", () => {
  const umaHora = () => {
    const inicio = new Date();
    return {
      ...atendimento(1),
      starts_at: inicio.toISOString(),
      ends_at: new Date(inicio.getTime() + 60 * 60_000).toISOString(),
    };
  };
  const hojeNaLoja = () =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

  it("a data aberta por uma hora, com uma hora atendida, está cheia", async () => {
    mundo.atendimentos.mockResolvedValue([umaHora()]);
    mundo.datasEspeciais.mockResolvedValue({
      data: [
        { dia: hojeNaLoja(), abre: "09:00", fecha: "10:00", pausa_inicio: null, pausa_fim: null },
        { dia: "2020-01-01", abre: null },
      ],
      error: null,
    });
    render(<Crescimento />);
    expect((await screen.findByText("Ocupação")).parentElement?.textContent).toContain("100%");
  });

  it("dia fechado o dia todo sai da conta, mesmo tendo atendimento: nem divide por zero nem passa de 100%", async () => {
    mundo.atendimentos.mockResolvedValue([umaHora()]);
    mundo.datasEspeciais.mockResolvedValue({
      data: [
        { dia: hojeNaLoja(), abre: "09:00", fecha: "10:00", pausa_inicio: null, pausa_fim: null },
      ],
      error: null,
    });
    mundo.fechamentos = [
      {
        starts_at: new Date(Date.now() - 48 * 3_600_000).toISOString(),
        ends_at: new Date(Date.now() + 48 * 3_600_000).toISOString(),
      },
    ];
    render(<Crescimento />);
    expect((await screen.findByText("Ocupação")).parentElement?.textContent).toContain("0%");
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
    expect((await screen.findByText("Ocupação")).parentElement?.textContent).not.toContain("100%");
  });

  it("falha ao ler as datas derruba os números, como as outras leituras", async () => {
    mundo.datasEspeciais.mockResolvedValue({ data: null, error: { message: "falhou" } });
    render(<Crescimento />);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
