import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

type Pick = (g: { lat: number; lng: number }) => void;

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  papel: "owner",
  fotos: [] as unknown[],
  shop: { id: "shop-a" } as { id: string } | null,
  // uma vaga por montagem do autocompletar, sempre com o onPick do último render
  montagens: [] as Array<{ fn: Pick }>,
  coordenadas: {} as Record<string, { latitude: number | null; longitude: number | null }>,
  // leitura de coordenadas que fica pendente por loja
  segurar: {} as Record<string, Promise<unknown>>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: ["shop-a", "shop-b"].map((shopId) => ({ kind: "admin", shopId, role: mocks.papel })),
  }),
}));
const avisos = vi.hoisted(() => ({ ok: vi.fn(), erro: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: avisos.ok, error: avisos.erro } }));
vi.mock("@/lib/loja/shop-photo-url", () => ({ resolveMany: async () => mocks.fotos }));
vi.mock("@/components/shop/address-autocomplete", async () => {
  const { useState } = await import("react");
  return {
    AddressAutocomplete: ({ onPick }: { onPick: Pick }) => {
      // uma vaga por montagem (cada loja ganha uma instância nova); a vaga guarda
      // o onPick do último render, como o componente real usaria
      const [vaga] = useState(() => {
        const nova = { fn: onPick };
        mocks.montagens.push(nova);
        return nova;
      });
      vaga.fn = onPick;
      return null;
    },
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      let loja = "";
      const consulta = {
        select: () => consulta,
        // o banco barra sem erro: nenhuma linha volta
        update: () => consulta,
        eq: (_coluna: string, valor: string) => {
          loja = valor;
          return consulta;
        },
        order: () => consulta,
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
        single: () =>
          mocks.segurar[loja] ??
          Promise.resolve({
            data:
              tabela === "shops"
                ? { ...mocks.coordenadas[loja], address: null, city: null, state: null }
                : null,
            error: null,
          }),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/galeria");

const latitude = () => screen.getByPlaceholderText("-15.7942") as HTMLInputElement;

describe("Galeria na troca de loja", () => {
  it("o endereço buscado na A não entra nas coordenadas da B", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.montagens = [];
    mocks.segurar = {};
    mocks.coordenadas = {
      "shop-a": { latitude: -10, longitude: -40 },
      "shop-b": { latitude: -20, longitude: -50 },
    };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    await waitFor(() => expect(latitude().value).toBe("-10"));
    const pickDaA = mocks.montagens.at(-1)!.fn;

    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    await waitFor(() => expect(latitude().value).toBe("-20"));
    // o autocompletar remontou para a B (a lista e as buscas da A morreram)
    expect(mocks.montagens.length).toBeGreaterThanOrEqual(2);

    // escolher um resultado que ficou da busca da A não mexe no formulário da B
    act(() => pickDaA({ lat: 1.5, lng: 2.5 }));
    expect(latitude().value).toBe("-20");

    // já o autocompletar da B funciona
    act(() => mocks.montagens.at(-1)!.fn({ lat: 3.25, lng: 4.5 }));
    expect(latitude().value).toBe("3.250000");
  });

  it("a gerente vê a localização, mas não edita; a dona edita (R64, V10)", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.segurar = {};
    mocks.coordenadas = { "shop-a": { latitude: -10, longitude: -40 } };
    const Tela = mocks.componente!;
    mocks.papel = "manager";
    const { unmount } = render(<Tela />);
    await waitFor(() => expect(latitude().value).toBe("-10"));
    expect(latitude().readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(screen.getByText(/A localização é com a dona ou a sócia/)).toBeInTheDocument();
    unmount();

    mocks.papel = "owner";
    render(<Tela />);
    await waitFor(() => expect(latitude().value).toBe("-10"));
    expect(latitude().readOnly).toBe(false);
    // e, se o banco não mudar nenhuma linha, a tela não diz que atualizou
    avisos.ok.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(avisos.erro).toHaveBeenCalledWith(expect.stringMatching(/dona/)));
    expect(avisos.ok).not.toHaveBeenCalled();
  });

  // sem caminho guardado: foto antiga nossa, só com o endereço
  it.each(["shop-a/f1.webp", null])(
    "foto que falha na rede (%s) vira aviso, sem mandar remover",
    async (storage_path) => {
      mocks.shop = { id: "shop-a" };
      mocks.segurar = {};
      const foto = { id: "f1", storage_path, caption: "Corte" };
      mocks.fotos = [{ ...foto, resolvedUrl: "https://storage.invalid/1" }];
      const Tela = mocks.componente!;
      render(<Tela />);
      fireEvent.error(await screen.findByRole("img", { name: "Corte" }));
      expect(screen.queryByRole("img", { name: "Corte" })).toBeNull();
      expect(screen.getByText(/Não foi possível carregar esta foto agora/)).toBeInTheDocument();
      mocks.fotos = [];
    },
  );

  it("salvar coordenadas fica bloqueado até as coordenadas da loja nova chegarem", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.montagens = [];
    mocks.coordenadas = {
      "shop-a": { latitude: -10, longitude: -40 },
      "shop-b": { latitude: -20, longitude: -50 },
    };
    mocks.segurar = { "shop-b": new Promise(() => {}) };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    await waitFor(() => expect(latitude().value).toBe("-10"));
    expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled();

    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    // campos zerados e salvar bloqueado: nada de gravar vazio por cima da B
    expect(latitude().value).toBe("");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
  });
});
