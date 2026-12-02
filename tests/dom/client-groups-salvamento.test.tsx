import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Chamada = { tabela: string; op: string; filtros: Record<string, unknown>; valores?: unknown };

const mocks = vi.hoisted(() => ({
  chamadas: [] as Chamada[],
  removerFalha: false,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const reg: Chamada = { tabela, op: "select", filtros: {} };
      mocks.chamadas.push(reg);
      const resposta = () => {
        if (tabela === "client_groups" && reg.op === "select") {
          return {
            data: [
              { id: "g-x", name: "X", color: null },
              { id: "g-y", name: "Y", color: null },
            ],
            error: null,
          };
        }
        if (tabela === "client_group_members" && reg.op === "select") {
          // o cliente já está no grupo X
          return { data: [{ group_id: "g-x" }], error: null };
        }
        if (reg.op === "upsert") return { data: [{ id: "vinculo-novo" }], error: null };
        if (reg.op === "delete" && "group_id" in reg.filtros && mocks.removerFalha) {
          return { data: null, error: new Error("falha na remoção") };
        }
        return { data: null, error: null };
      };
      const q = {
        select: () => q,
        upsert: (valores: unknown) => {
          reg.op = "upsert";
          reg.valores = valores;
          return q;
        },
        delete: () => {
          reg.op = "delete";
          return q;
        },
        eq: (c: string, v: unknown) => {
          reg.filtros[c] = v;
          return q;
        },
        in: (c: string, v: unknown) => {
          reg.filtros[c] = v;
          return q;
        },
        order: () => q,
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve(resposta()).then(ok, falha),
      };
      return q;
    },
  },
}));

const { ClientGroupsDialog } = await import("@/components/admin/client-groups-dialog");

async function trocarXporY() {
  render(
    <ClientGroupsDialog
      open
      onOpenChange={() => {}}
      shopId="shop-a"
      clientId="cliente-1"
      clientName="Ana"
    />,
  );
  const caixas = await screen.findAllByRole("checkbox");
  fireEvent.click(caixas[0]); // tira X
  fireEvent.click(caixas[1]); // põe Y
  mocks.chamadas = [];
  fireEvent.click(screen.getByRole("button", { name: /salvar/i }));
}

afterEach(cleanup);

describe("Salvar grupos do cliente", () => {
  it("se a remoção falha, desfaz a inclusão feita no mesmo salvamento", async () => {
    mocks.removerFalha = true;
    await trocarXporY();
    await waitFor(() =>
      expect(
        mocks.chamadas.some(
          (c) =>
            c.op === "delete" && Array.isArray(c.filtros.id) && c.filtros.id[0] === "vinculo-novo",
        ),
      ).toBe(true),
    );
    const desfazer = mocks.chamadas.find((c) => c.op === "delete" && "id" in c.filtros)!;
    expect(desfazer.filtros.shop_id).toBe("shop-a");
  });

  it("sem falha, inclui e remove só na loja do diálogo e não desfaz nada", async () => {
    mocks.removerFalha = false;
    await trocarXporY();
    await waitFor(() =>
      expect(mocks.chamadas.some((c) => c.op === "delete" && "group_id" in c.filtros)).toBe(true),
    );
    const incluir = mocks.chamadas.find((c) => c.op === "upsert")!;
    expect(incluir.valores).toEqual([
      { shop_id: "shop-a", client_id: "cliente-1", group_id: "g-y" },
    ]);
    const remover = mocks.chamadas.find((c) => c.op === "delete" && "group_id" in c.filtros)!;
    expect(remover.filtros).toMatchObject({ shop_id: "shop-a", group_id: ["g-x"] });
    expect(mocks.chamadas.some((c) => c.op === "delete" && "id" in c.filtros)).toBe(false);
  });
});
