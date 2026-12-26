import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

type Resposta = { data: unknown[]; error: null; count: number };

const mocks = vi.hoisted(() => ({
  shop: { id: "shop-a" } as { id: string } | null,
  lendoLoja: false,
  // respostas pendentes por loja, liberadas na ordem que o teste escolher
  pendentes: new Map<string, (r: Resposta) => void>(),
}));

vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: mocks.lendoLoja }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      let loja = "";
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: string) => {
          if (coluna === "shop_id") loja = valor;
          return consulta;
        },
        ilike: () => consulta,
        order: () => consulta,
        range: () => consulta,
        then: (ok: (r: Resposta) => unknown) =>
          new Promise<Resposta>((resolve) => mocks.pendentes.set(loja, resolve)).then(ok),
      };
      return consulta;
    },
  },
}));

import { SimpleCrud } from "@/components/admin/simple-crud";

const linhas = (loja: string): Resposta => ({
  data: [{ id: `${loja}-1`, shop_id: loja, name: `Registro da ${loja}` }],
  error: null,
  count: 1,
});

function Tela() {
  return (
    <SimpleCrud
      title="Fornecedores"
      table="suppliers"
      fields={[{ name: "name", label: "Nome", type: "text" }]}
      columns={[{ key: "name", label: "Nome" }]}
    />
  );
}

describe("SimpleCrud na troca de loja", () => {
  it("com a loja ainda carregando, não diz que não há registros", async () => {
    mocks.shop = null;
    mocks.lendoLoja = true;
    const { rerender, container } = render(<Tela />);
    await act(async () => {});
    expect(screen.queryByText(/Nenhum registro/)).not.toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();

    // lida a resposta: a pessoa não tem loja, aí sim a lista é vazia
    mocks.lendoLoja = false;
    rerender(<Tela />);
    expect(screen.getByText(/Nenhum registro/)).toBeInTheDocument();
  });

  it("linhas da A somem assim que a loja muda, antes de a B responder", async () => {
    mocks.pendentes.clear();
    mocks.shop = { id: "shop-a" };
    const { rerender } = render(<Tela />);
    await waitFor(() => expect(mocks.pendentes.has("shop-a")).toBe(true));
    await act(async () => mocks.pendentes.get("shop-a")!(linhas("shop-a")));
    expect(await screen.findByText("Registro da shop-a")).toBeInTheDocument();

    // troca direta para a B, que fica pendente
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(screen.queryByText("Registro da shop-a")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.pendentes.has("shop-b")).toBe(true));
    expect(screen.queryByText("Registro da shop-a")).not.toBeInTheDocument();
  });

  it("a resposta atrasada da loja A não aparece depois da troca para a B", async () => {
    mocks.pendentes.clear();
    mocks.shop = { id: "shop-a" };
    const { rerender } = render(<Tela />);
    await waitFor(() => expect(mocks.pendentes.has("shop-a")).toBe(true));
    const respostaDaA = mocks.pendentes.get("shop-a")!;

    // troca: primeiro sem loja (o useActiveShop esconde a A), depois a B
    mocks.shop = null;
    rerender(<Tela />);
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    await waitFor(() => expect(mocks.pendentes.has("shop-b")).toBe(true));

    // a B responde, e só depois chega a resposta velha da A
    await act(async () => mocks.pendentes.get("shop-b")!(linhas("shop-b")));
    expect(await screen.findByText("Registro da shop-b")).toBeInTheDocument();
    await act(async () => respostaDaA(linhas("shop-a")));

    expect(screen.queryByText("Registro da shop-a")).not.toBeInTheDocument();
    expect(screen.getByText("Registro da shop-b")).toBeInTheDocument();
  });
});
