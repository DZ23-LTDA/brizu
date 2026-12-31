import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* O que só a plataforma vê das indicações: motivo e assinatura (20261124003760). */
const listar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/indicacoes.functions", () => ({ listarIndicacoes: listar }));

const { IndicacoesEntreEstabelecimentos } =
  await import("@/components/platform/indicacoes-entre-estabelecimentos");

const linha = {
  indicado: "Studio Novo",
  indicador: "Barbearia Antiga",
  // 23:30 de 30/12 em São Paulo
  criada_em: "2026-12-31T02:30:00Z",
  situacao: "registrada",
  motivo: null as string | null,
  assinou: true,
};

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <IndicacoesEntreEstabelecimentos />
    </QueryClientProvider>,
  );
}

beforeEach(() => listar.mockReset());

describe("indicações na plataforma", () => {
  it("mostra quem indicou quem, a situação, o motivo e se assinou", async () => {
    listar.mockResolvedValue([
      linha,
      {
        ...linha,
        indicado: "Outro",
        situacao: "recusada",
        motivo: "mesmo_contato",
        assinou: false,
      },
    ]);
    montar();
    const [registrada, recusada] = await screen.findAllByRole("listitem");
    expect(registrada.textContent).toBe(
      "Barbearia Antiga indicou Studio Novo30/12/2026 · Registrada · o indicado assinou",
    );
    expect(recusada.textContent).toContain(
      "Recusada: mesmo e-mail ou telefone confirmado · o indicado não assinou",
    );
    expect(screen.getByText(/A recompensa está desligada/)).toBeTruthy();
  });

  it("vazio e falha têm avisos diferentes", async () => {
    listar.mockRejectedValueOnce(new Error("fora"));
    listar.mockResolvedValue([]);
    montar();
    expect(await screen.findByText("Não foi possível ler as indicações.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Tentar de novo/ }));
    expect(await screen.findByText("Nenhuma indicação ainda.")).toBeTruthy();
  });
});
