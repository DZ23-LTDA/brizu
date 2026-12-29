import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** /app: os avisos de vaga que a pessoa pediu, e a saída (20261124003590). */
const m = vi.hoisted(() => ({ rpc: vi.fn(), erro: vi.fn(), sucesso: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@/lib/aviso", () => ({ toast: { error: m.erro, success: m.sucesso } }));

const { MinhasEsperas } = await import("@/components/app/minhas-esperas");

const espera = {
  id: "e1",
  dia: "2026-12-29",
  estabelecimento: "Estúdio Prova",
  slug: "estudio",
  servico: "Corte",
  profissional: null,
  avisada: true,
};

beforeEach(() => {
  m.erro.mockReset();
  m.sucesso.mockReset();
  m.rpc.mockReset().mockResolvedValue({ data: [espera], error: null });
});
afterEach(cleanup);

it("mostra o dia, o serviço e o aviso, e sai da lista levando o foco ao título", async () => {
  render(<MinhasEsperas />);
  expect(await screen.findByText("terça-feira, 29 de dezembro")).toBeTruthy();
  expect(screen.getByText("Corte, Qualquer profissional, Estúdio Prova")).toBeTruthy();
  expect(screen.getByText(/Já abriu uma vaga neste dia/)).toBeTruthy();
  m.rpc.mockResolvedValue({ data: true, error: null });
  fireEvent.click(screen.getByRole("button", { name: /Sair da lista de terça-feira/ }));
  await waitFor(() => expect(m.sucesso).toHaveBeenCalledTimes(1));
  expect(m.rpc).toHaveBeenLastCalledWith("brizu_sair_da_fila", { _id: "e1" });
  expect(screen.queryByText("Corte, Qualquer profissional, Estúdio Prova")).toBeNull();
  // saiu do último: a seção fica, com o foco no título
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Esperando vaga" }));
  expect(screen.getByText("Você não está mais em nenhuma lista de espera.")).toBeTruthy();
});

it("saída que falha mantém o pedido e avisa", async () => {
  render(<MinhasEsperas />);
  const sair = await screen.findByRole("button", { name: /Sair da lista/ });
  m.rpc.mockResolvedValue({ data: null, error: {} });
  fireEvent.click(sair);
  await waitFor(() => expect(m.erro).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: /Sair da lista/ })).toBeTruthy();
});

it("leitura que falha não vira lista vazia, e sem pedido não ocupa a tela", async () => {
  m.rpc.mockResolvedValueOnce({ data: null, error: {} });
  const tela = render(<MinhasEsperas />);
  expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível ver");
  m.rpc.mockResolvedValue({ data: [], error: null });
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(tela.container.childElementCount).toBe(0));
});
