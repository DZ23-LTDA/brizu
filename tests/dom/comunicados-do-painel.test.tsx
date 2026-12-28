/** Comunicado no topo do painel (3469): o que fecha, o que só sai com "Li", e o que o leitor de tela ouve. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ lista: [] as unknown, erro: null as unknown, li: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(async (nome: string, args: unknown) =>
      nome === "brizu_comunicado_li" ? m.li(args) : { data: m.lista, error: m.erro },
    ),
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { ComunicadosDoPainel } = await import("@/components/comunicados/comunicados-do-painel");

const amanha = new Date(Date.now() + 86_400_000).toISOString();
const aviso = (tipo: string, extra: Record<string, unknown> = {}) => ({
  id: tipo,
  tipo,
  titulo: `Título ${tipo}`,
  texto: `Texto ${tipo}`,
  comeca_em: new Date().toISOString(),
  termina_em: tipo === "contrato" ? null : amanha,
  ...extra,
});
const abrir = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <main id="conteudo" tabIndex={-1}>
        <ComunicadosDoPainel shopId="loja" fuso="America/Sao_Paulo" />
      </main>
    </QueryClientProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  m.erro = null;
  m.li.mockReset().mockResolvedValue({ data: null, error: null });
});
afterEach(cleanup);

describe("comunicados no painel", () => {
  it("mostra na ordem do banco, e só a novidade tem Fechar", async () => {
    m.lista = ["parada", "manutencao", "contrato", "novidade"].map((t) => aviso(t));
    abrir();
    await screen.findByText("Texto parada");
    expect(screen.getAllByRole("article").map((a) => a.textContent)).toEqual([
      expect.stringContaining("Título parada"),
      expect.stringContaining("Título manutencao"),
      expect.stringContaining("Título contrato"),
      expect.stringContaining("Título novidade"),
    ]);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Li: Título contrato",
      "Fechar: Título novidade",
    ]);
  });

  it("fechar a novidade vale neste aparelho, também depois de abrir de novo", async () => {
    m.lista = [aviso("novidade")];
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Fechar/ }));
    expect(screen.queryByText("Texto novidade")).toBeNull();
    cleanup();
    m.lista = [aviso("novidade"), aviso("parada")];
    abrir();
    await screen.findByText("Texto parada");
    expect(screen.queryByText("Texto novidade")).toBeNull();
  });

  it("“Li” diz que não é aceite, grava e tira o aviso", async () => {
    m.lista = [aviso("contrato")];
    abrir();
    expect(await screen.findByText(/Não é aceite da mudança/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Li/ }));
    await waitFor(() => expect(screen.queryByText("Texto contrato")).toBeNull());
    expect(m.li).toHaveBeenCalledWith({ _shop_id: "loja", _id: "contrato" });
  });

  it("“Li” que não gravou deixa o aviso e diz que falhou", async () => {
    m.li.mockResolvedValue({ data: null, error: { message: "fora" } });
    m.lista = [aviso("contrato")];
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /^Li/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Tente de novo");
    expect(screen.getByText("Texto contrato")).toBeTruthy();
  });

  it("o leitor de tela ouve uma vez por sessão, não a cada abertura", async () => {
    m.lista = [aviso("parada")];
    abrir();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(
        /Parada: Título parada\. Texto parada De .* até /,
      ),
    );
    cleanup();
    m.lista = [aviso("parada"), aviso("manutencao")];
    abrir();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("manutencao"));
    expect(screen.getByRole("status").textContent).not.toContain("Título parada");
  });

  it("leitura que falhou ou forma estranha não aparece como erro", async () => {
    m.erro = { message: "fora" };
    const { container } = abrir();
    await waitFor(() => expect(container.querySelector("section")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    m.erro = null;
    m.lista = [{ id: 1 }];
    abrir();
    await Promise.resolve();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("o que já terminou não fica na tela com a lista velha", async () => {
    m.lista = [aviso("parada", { termina_em: "2020-01-01T00:00:00Z" }), aviso("manutencao")];
    abrir();
    await screen.findByText("Texto manutencao");
    expect(screen.queryByText("Texto parada")).toBeNull();
  });

  it("o aviso sai na hora em que termina, sem nova leitura", async () => {
    m.lista = [aviso("parada", { termina_em: new Date(Date.now() + 1_500).toISOString() })];
    abrir();
    await screen.findByText("Texto parada");
    m.erro = { message: "fora" };
    await waitFor(() => expect(screen.queryByText("Texto parada")).toBeNull(), { timeout: 4_000 });
  });
});
