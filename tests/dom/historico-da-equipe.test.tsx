import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

/* Acessos: a dona e a sócia veem o histórico da equipe; os outros nem perguntam. */
const m = vi.hoisted(() => ({ ler: vi.fn(), usuario: { id: "dona" } }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => m.ler }));
vi.mock("@/lib/loja/historico-da-equipe.functions", () => ({ historicoDaEquipe: "ler" }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.usuario }) }));

const { HistoricoDaEquipe } = await import("@/components/admin/historico-da-equipe");

const shop = { id: "loja", owner_id: "dona", timezone: "America/Manaus" };
const membros = [
  { user_id: "socia", role: "owner" },
  { user_id: "admin", role: "admin" },
];
const saiu = (id: string, nome: string) => ({
  id,
  // 02:30 em UTC ainda é o dia anterior no estabelecimento
  quando: "2027-01-11T02:30:00.000001+00:00",
  acao: "saiu",
  de: "manager",
  pessoa: { quem: "pessoa", nome },
  por: { quem: "propria" },
});
const pagina = (itens: unknown[], proximo: unknown = null, comecou_em: unknown = null) => ({
  itens,
  proximo,
  comecou_em,
});
const DESDE = "2027-01-05T15:00:00+00:00";
function mostrar(equipe = membros) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = (lista: typeof membros) => (
    <QueryClientProvider client={cliente}>
      <HistoricoDaEquipe shop={shop} membros={lista} />
    </QueryClientProvider>
  );
  const r = render(tela(equipe));
  return { ...r, mudar: (lista: typeof membros) => r.rerender(tela(lista)) };
}

beforeEach(() => {
  m.ler.mockReset();
  m.usuario = { id: "dona" };
});

it("a administração não vê o cartão, e nada é perguntado", () => {
  m.usuario = { id: "admin" };
  expect(mostrar().container.textContent).toBe("");
  expect(m.ler).not.toHaveBeenCalled();
});

it("a sócia vê; se o banco recusar, o cartão some", async () => {
  m.usuario = { id: "socia" };
  m.ler.mockResolvedValue(null);
  const { container } = mostrar();
  expect(screen.getByRole("status")).toHaveTextContent("Carregando");
  await waitFor(() => expect(container.textContent).toBe(""));
});

it("vazio diz desde quando se registra; sem a data, diz que é a partir de agora", async () => {
  m.ler.mockResolvedValue(pagina([], null, DESDE));
  const { unmount } = mostrar();
  expect(
    await screen.findByText("Nenhuma mudança registrada ainda. O histórico começa em 05/01/2027."),
  ).toBeInTheDocument();
  unmount();
  m.ler.mockResolvedValue(pagina([]));
  mostrar();
  expect(
    await screen.findByText(
      "Nenhuma mudança registrada ainda. As mudanças passam a aparecer aqui a partir de agora.",
    ),
  ).toBeInTheDocument();
});

it("Ver mais continua de onde parou, e só o fim da lista diz desde quando", async () => {
  const cursor = { antes_de: "x", antes_do_id: "y" };
  m.ler.mockResolvedValueOnce(pagina([saiu("1", "Ana")], cursor, DESDE));
  mostrar();
  expect(await screen.findByText("Ana saiu (era Gerente)")).toBeInTheDocument();
  expect(screen.getByText("Pela própria pessoa, em 10/01/2027 às 22:30")).toBeInTheDocument();
  expect(screen.queryByText(/O histórico começa/)).toBeNull();

  m.ler.mockRejectedValueOnce(new Error("caiu"));
  await userEvent.click(screen.getByRole("button", { name: "Ver mais" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar");
  expect(screen.getByText("Ana saiu (era Gerente)")).toBeInTheDocument();

  m.ler.mockResolvedValueOnce(pagina([saiu("2", "Beto")], null, DESDE));
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Beto saiu (era Gerente)")).toBeInTheDocument();
  expect(m.ler).toHaveBeenLastCalledWith({ data: { shopId: "loja", cursor } });
  expect(screen.getByText("O histórico começa em 05/01/2027.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
});

it("falha na primeira leitura não parece lista vazia, e a equipe que muda relê", async () => {
  m.ler.mockRejectedValueOnce(new Error("caiu"));
  const { mudar } = mostrar();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText(/Nenhuma mudança/)).toBeNull();
  m.ler.mockResolvedValue(pagina([saiu("1", "Ana")]));
  mudar(membros.slice(0, 1));
  expect(await screen.findByText("Ana saiu (era Gerente)")).toBeInTheDocument();
});
