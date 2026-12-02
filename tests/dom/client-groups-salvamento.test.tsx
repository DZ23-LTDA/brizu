import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Chamada = { tabela: string; op: string };

const mocks = vi.hoisted(() => ({
  chamadas: [] as Chamada[],
  rpc: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (tabela: string) => {
      const reg: Chamada = { tabela, op: "select" };
      mocks.chamadas.push(reg);
      const resposta = () => {
        if (tabela === "client_groups") {
          return {
            data: [
              { id: "g-x", name: "X", color: null },
              { id: "g-y", name: "Y", color: null },
            ],
            error: null,
          };
        }
        // o cliente já está no grupo X
        return { data: [{ group_id: "g-x" }], error: null };
      };
      const escrita = (op: string) => () => {
        reg.op = op;
        return q;
      };
      const q = {
        select: () => q,
        upsert: escrita("upsert"),
        insert: escrita("insert"),
        update: escrita("update"),
        delete: escrita("delete"),
        eq: () => q,
        in: () => q,
        order: () => q,
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve(resposta()).then(ok, falha),
      };
      return q;
    },
  },
}));

const { ClientGroupsDialog } = await import("@/components/admin/client-groups-dialog");

async function abrir(onOpenChange = vi.fn()) {
  render(
    <ClientGroupsDialog
      open
      onOpenChange={onOpenChange}
      shopId="shop-a"
      clientId="cliente-1"
      clientName="Ana"
    />,
  );
  return { caixas: await screen.findAllByRole("checkbox"), onOpenChange };
}

beforeEach(() => {
  mocks.chamadas = [];
  mocks.rpc.mockReset();
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
});
afterEach(cleanup);

describe("Salvar grupos do cliente", () => {
  it("inclui e remove numa chamada só à RPC, na loja do diálogo, sem escrita solta na tabela", async () => {
    mocks.rpc.mockResolvedValue({ data: ["g-y"], error: null });
    const { caixas, onOpenChange } = await abrir();
    fireEvent.click(caixas[0]); // tira X
    fireEvent.click(caixas[1]); // põe Y
    fireEvent.click(screen.getByRole("button", { name: /salvar/i }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_atualizar_grupos_do_cliente", {
      p_shop_id: "shop-a",
      p_client_id: "cliente-1",
      p_incluir: ["g-y"],
      p_remover: ["g-x"],
    });
    expect(mocks.chamadas.filter((c) => c.op !== "select")).toEqual([]);
    expect(mocks.toastOk).toHaveBeenCalledWith("Grupos atualizados");
  });

  it("se a RPC falha, mostra o erro, não fecha e relê os vínculos reais", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: new Error("grupo que não é desta loja ou está inativo"),
    });
    const { caixas, onOpenChange } = await abrir();
    fireEvent.click(caixas[1]); // põe Y
    const leiturasAntes = mocks.chamadas.filter((c) => c.tabela === "client_group_members").length;
    fireEvent.click(screen.getByRole("button", { name: /salvar/i }));

    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith("grupo que não é desta loja ou está inativo"),
    );
    await waitFor(() =>
      expect(mocks.chamadas.filter((c) => c.tabela === "client_group_members").length).toBe(
        leiturasAntes + 1,
      ),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(mocks.chamadas.filter((c) => c.op !== "select")).toEqual([]);
  });

  it("sem mudança, fecha sem chamar a RPC", async () => {
    const { onOpenChange } = await abrir();
    fireEvent.click(screen.getByRole("button", { name: /salvar/i }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
