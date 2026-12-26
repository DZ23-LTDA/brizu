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
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = () => q;
  q.then = (ok: (r: unknown) => unknown) => ok({ data: [], error: null });
  return { supabase: { from: () => q } };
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
