import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as Array<[string, ...unknown[]]>,
  from: vi.fn(),
}));

function makeRows(from: number, count: number) {
  const available = Math.max(0, Math.min(20, count - from));
  return Array.from({ length: available }, (_, index) => ({
    id: `row-${from + index + 1}`,
    shop_id: "shop-a",
    name: `Registro ${from + index + 1}`,
  }));
}

function queryBuilder() {
  let rangeStart = 0;
  let search = "";
  let mutation = false;
  const query = {
    select: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["select", ...args]);
      return query;
    }),
    eq: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["eq", ...args]);
      return query;
    }),
    ilike: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["ilike", ...args]);
      search = String(args[1] ?? "");
      return query;
    }),
    order: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["order", ...args]);
      return query;
    }),
    range: vi.fn((from: number, to: number) => {
      mocks.calls.push(["range", from, to]);
      rangeStart = from;
      return query;
    }),
    insert: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["insert", ...args]);
      mutation = true;
      return query;
    }),
    update: vi.fn((...args: unknown[]) => {
      mocks.calls.push(["update", ...args]);
      mutation = true;
      return query;
    }),
    delete: vi.fn(() => {
      mocks.calls.push(["delete"]);
      mutation = true;
      return query;
    }),
    then: <TResult1 = unknown, TResult2 = never>(
      onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) => {
      const count = search ? 1 : 25;
      const result = mutation
        ? { data: null, error: null }
        : { data: makeRows(rangeStart, count), error: null, count };
      return Promise.resolve(result).then(onfulfilled, onrejected);
    },
  };
  return query;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from },
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-a" }, loading: false }),
}));
// o SimpleCrud resolve a loja pelo useActiveShop (contexto admin da shop-a)
vi.mock("@/hooks/use-contexts", () => {
  const admin = { key: "admin:shop-a", kind: "admin", shopId: "shop-a", label: "", path: "/admin" };
  return { useUserContexts: () => ({ contexts: [admin], active: admin, loading: false }) };
});
vi.mock("@/hooks/use-current-shop", () => ({
  useCurrentShop: () => ({ shop: { id: "shop-a", name: "Barber A" }, loading: false, error: null }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { missingRequiredFields, SimpleCrud } from "@/components/admin/simple-crud";

const fields = [
  { name: "name", label: "Nome", type: "text" as const, required: true },
  { name: "notes", label: "Notas", type: "textarea" as const },
];

describe("SimpleCrud com persistência e escopo de loja", () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.from.mockReset().mockImplementation(() => queryBuilder());
  });

  it("valida campos obrigatórios sem rejeitar zero ou false", () => {
    expect(missingRequiredFields(fields, { name: "   " })).toEqual(["name"]);
    expect(
      missingRequiredFields(
        [
          { name: "amount", label: "Valor", type: "number", required: true },
          { name: "enabled", label: "Ativo", type: "boolean", required: true },
        ],
        { amount: 0, enabled: false },
      ),
    ).toEqual([]);
    expect(
      missingRequiredFields(
        [
          {
            name: "services",
            label: "Serviços",
            type: "multiselect",
            options: [],
            required: true,
          },
        ],
        { services: [] },
      ),
    ).toEqual(["services"]);
  });

  it("consulta uma página por vez, navega e pesquisa no Supabase", async () => {
    render(
      <SimpleCrud
        title="Cadastros"
        table="fixture_records"
        fields={fields}
        columns={[{ key: "name", label: "Nome" }]}
      />,
    );

    expect(await screen.findByText("Registro 1")).toBeInTheDocument();
    expect(screen.getByText(/25 registros, página 1 de 2/)).toBeInTheDocument();
    expect(mocks.calls).toContainEqual(["eq", "shop_id", "shop-a"]);
    expect(mocks.calls).toContainEqual(["range", 0, 19]);

    fireEvent.click(screen.getByRole("button", { name: /Próxima/ }));
    expect(await screen.findByText("Registro 21")).toBeInTheDocument();
    expect(screen.getByText(/25 registros, página 2 de 2/)).toBeInTheDocument();
    expect(mocks.calls).toContainEqual(["range", 20, 39]);

    fireEvent.change(screen.getByRole("textbox", { name: "Buscar por Nome" }), {
      target: { value: "agulha" },
    });

    await waitFor(() => expect(mocks.calls).toContainEqual(["ilike", "name", "%agulha%"]));
    await waitFor(() => expect(mocks.calls).toContainEqual(["range", 0, 19]));
    expect(await screen.findByText(/1 registro, página 1 de 1/)).toBeInTheDocument();
  });

  it("repete o shop_id ao excluir para impedir mutação fora do contexto ativo", async () => {
    render(
      <SimpleCrud
        title="Cadastros"
        table="fixture_records"
        fields={fields}
        columns={[{ key: "name", label: "Nome" }]}
      />,
    );

    await screen.findByText("Registro 1");
    fireEvent.click(screen.getAllByRole("button", { name: "Excluir registro" })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Excluir" }));

    await waitFor(() => expect(mocks.calls).toContainEqual(["delete"]));
    expect(mocks.calls).toContainEqual(["eq", "id", "row-1"]);
    expect(mocks.calls).toContainEqual(["eq", "shop_id", "shop-a"]);
  });

  it("preserva defaults do banco ao omitir campos opcionais vazios na criação", async () => {
    render(
      <SimpleCrud
        title="Cadastros"
        table="fixture_records"
        fields={fields}
        columns={[{ key: "name", label: "Nome" }]}
      />,
    );

    await screen.findByText("Registro 1");
    fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
    fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Novo registro" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() => expect(mocks.calls.some(([name]) => name === "insert")).toBe(true));
    const insert = mocks.calls.find(([name]) => name === "insert");
    expect(insert?.[1]).toEqual({ shop_id: "shop-a", name: "Novo registro" });
  });
});
