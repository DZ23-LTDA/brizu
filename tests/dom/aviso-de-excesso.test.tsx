import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AvisoDeExcesso } from "@/components/admin/aviso-de-excesso";

// Mais profissionais ativos do que o plano permite (20261124003395): prazo de 30 dias e dois caminhos.
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function abrir(resposta: unknown) {
  rpc.mockResolvedValue(resposta);
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <AvisoDeExcesso shopId="loja-1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
}
const excesso = { ativos: 7, limite: 5, prazo: "2027-01-25T15:00:00Z", vencido: false };

describe("aviso de excesso de profissionais", () => {
  it("diz quantos passam, até quando, e leva aos dois caminhos", async () => {
    abrir({ data: [excesso], error: null });
    const aviso = await screen.findByRole("status");
    expect(aviso).toHaveTextContent("7 profissionais ativos, e seu plano permite 5");
    expect(aviso).toHaveTextContent("Você tem até 25/01/2027 para ajustar");
    expect(aviso).toHaveTextContent("Ninguém é desativado sozinho");
    expect(screen.getByRole("link", { name: "Escolher quem fica ativo" })).toHaveAttribute(
      "href",
      "/admin/profissionais",
    );
    expect(screen.getByRole("link", { name: "Mudar de plano" })).toHaveAttribute("href", "/planos");
    expect(rpc).toHaveBeenCalledWith("brizu_aviso_de_excesso", { _shop_id: "loja-1" });
  });

  it("depois do prazo o aviso continua, com a data que passou e sem jeito de fechar", async () => {
    abrir({ data: [{ ...excesso, vencido: true }], error: null });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "O prazo para ajustar terminou em 25/01/2027",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["dentro do limite", { data: [], error: null }],
    ["erro ao ler", { data: null, error: { message: "falhou" } }],
  ])("%s: nenhum aviso", async (_caso, resposta) => {
    abrir(resposta);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });
});
