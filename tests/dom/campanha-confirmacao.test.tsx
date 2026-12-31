/**
 * /admin/mensagens: "Disparar" ENVIA de verdade, então a tela mostra quantos
 * vão receber e só dispara depois do "sim".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  listar: vi.fn(),
  criar: vi.fn(),
  disparar: vi.fn(),
  contar: vi.fn(),
  sucesso: vi.fn(),
  loja: "loja-a",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: m.sucesso, error: vi.fn() } }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: { id: m.loja } }) }));
vi.mock("@/hooks/use-texto-do-ramo", () => ({ useTextoDoRamo: () => (t: string) => t }));
vi.mock("@/lib/clientes/campaigns.functions", () => ({
  listCampaigns: m.listar,
  createCampaign: m.criar,
  startCampaign: m.disparar,
  contarPublicoDaCampanha: m.contar,
}));

import { Route } from "@/routes/_authenticated/admin/mensagens";

const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const RASCUNHO = {
  id: "camp-1",
  name: "Promo de janeiro",
  message: "Oi, temos novidade",
  status: "draft",
  total_recipients: 0,
  sent_count: 0,
  failed_count: 0,
  puladas: 0,
};

function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // elemento novo a cada vez: é o que faz a página reler o estabelecimento
  const arvore = () => (
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>
  );
  const { rerender } = render(arvore());
  return { trocar: () => rerender(arvore()) };
}
const disparar = async () =>
  userEvent.click(await screen.findByRole("button", { name: /disparar/i }));

beforeEach(() => {
  vi.clearAllMocks();
  m.loja = "loja-a";
  m.listar.mockResolvedValue([RASCUNHO]);
  m.contar.mockResolvedValue({ vaoReceber: 3, puladosRecentes: 0 });
  m.disparar.mockResolvedValue({ queued: 3, entrouAgora: true });
});
afterEach(cleanup);

describe("confirmação antes de disparar a campanha", () => {
  it("o clique em Disparar não envia: mostra quantos vão receber", async () => {
    abrir();
    await disparar();
    expect(await screen.findByText("Enviar para 3 clientes?")).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toContain("enviada");
    expect(m.contar).toHaveBeenCalledWith({ data: { shopId: "loja-a" } });
    expect(m.disparar).not.toHaveBeenCalled();
  });

  it("confirmar dispara uma vez a campanha escolhida", async () => {
    abrir();
    await disparar();
    await userEvent.click(await screen.findByRole("button", { name: "Enviar agora" }));
    await waitFor(() => expect(m.disparar).toHaveBeenCalledTimes(1));
    expect(m.disparar).toHaveBeenCalledWith({ data: { campaignId: "camp-1" } });
    await waitFor(() => expect(m.sucesso).toHaveBeenCalled());
    expect(m.sucesso.mock.calls[0]![0]).toContain("saem automaticamente");
    expect(m.sucesso.mock.calls[0]![0]).not.toMatch(/\d/);
  });

  it("voltar não envia", async () => {
    abrir();
    await disparar();
    await userEvent.click(await screen.findByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(m.disparar).not.toHaveBeenCalled();
  });

  it("um cliente, no singular, e avisa quem será pulado pela regra dos 7 dias", async () => {
    m.contar.mockResolvedValue({ vaoReceber: 1, puladosRecentes: 2 });
    abrir();
    await disparar();
    expect(await screen.findByText("Enviar para 1 cliente?")).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toContain("2 receberam");
  });

  it("ninguém para receber: não há o que confirmar", async () => {
    m.contar.mockResolvedValue({ vaoReceber: 0, puladosRecentes: 0 });
    abrir();
    await disparar();
    expect(await screen.findByText("Ninguém vai receber agora")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar agora" })).toHaveProperty("disabled", true);
  });

  it("sem conseguir contar, não deixa enviar às cegas", async () => {
    m.contar.mockRejectedValue(new Error("falhou"));
    abrir();
    await disparar();
    expect(await screen.findByText("Não deu para contar quem vai receber")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar agora" })).toHaveProperty("disabled", true);
    expect(m.disparar).not.toHaveBeenCalled();
  });

  it("com o envio em andamento, Disparar fica travado (não há segundo disparo)", async () => {
    m.disparar.mockReturnValue(new Promise(() => {}));
    abrir();
    await disparar();
    await userEvent.click(await screen.findByRole("button", { name: "Enviar agora" }));
    const botao = await screen.findByRole("button", { name: /disparar/i });
    await waitFor(() => expect(botao).toHaveProperty("disabled", true));
    await userEvent.click(botao);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(m.disparar).toHaveBeenCalledTimes(1);
  });

  it("trocar de estabelecimento com a confirmação aberta fecha sem enviar", async () => {
    m.listar.mockImplementation(async (a: { data: { shopId: string } }) =>
      a.data.shopId === "loja-a" ? [RASCUNHO] : [],
    );
    const { trocar } = abrir();
    await disparar();
    await screen.findByText("Enviar para 3 clientes?");
    m.loja = "loja-b";
    trocar();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(m.disparar).not.toHaveBeenCalled();
  });

  it("a tela não promete que nada sai", async () => {
    m.listar.mockResolvedValue([{ ...RASCUNHO, status: "queued", total_recipients: 3 }]);
    abrir();
    expect(await screen.findByText("Na fila para envio")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/não está ativo|nada sai/i);
  });
});
