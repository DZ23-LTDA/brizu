import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as Array<[string, ...unknown[]]>,
  // valor guardado nas linhas (o de fora da faixa testa o campo intocável)
  precoDasLinhas: 123456 as number | string,
  // o que a gravação devolve: as linhas mudadas (nenhuma = barrada pela RLS, sem erro)
  gravacao: { data: [{ id: "row-1" }], error: null } as { data: unknown[]; error: unknown },
  // null = a consulta do plano falhou
  podeEscrever: true as boolean | null,
  from: vi.fn(),
}));

function makeRows(from: number, count: number) {
  const available = Math.max(0, Math.min(20, count - from));
  return Array.from({ length: available }, (_, index) => ({
    id: `row-${from + index + 1}`,
    shop_id: "shop-a",
    name: `Registro ${from + index + 1}`,
    price_cents: mocks.precoDasLinhas,
    expires_at: "2026-12-25T03:30:00+00:00",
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
        ? mocks.gravacao
        : { data: makeRows(rangeStart, count), error: null, count };
      return Promise.resolve(result).then(onfulfilled, onrejected);
    },
  };
  return query;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: mocks.from,
    rpc: async () => ({
      data: mocks.podeEscrever,
      error: mocks.podeEscrever === null ? { message: "Failed to fetch" } : null,
    }),
  },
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
  useCurrentShop: () => ({
    shop: { id: "shop-a", name: "Barber A", timezone: "America/Manaus" },
    loading: false,
    error: null,
  }),
}));
const avisos = vi.hoisted(() => ({ erro: vi.fn(), ok: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: avisos.ok, error: avisos.erro } }));

import { missingRequiredFields } from "@/components/admin/campos-obrigatorios";
import { SimpleCrud } from "@/components/admin/simple-crud";

const fields = [
  { name: "name", label: "Nome", type: "text" as const, required: true },
  { name: "notes", label: "Notas", type: "textarea" as const },
];

describe("SimpleCrud com persistência e escopo de loja", () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.precoDasLinhas = 123456;
    mocks.gravacao = { data: [{ id: "row-1" }], error: null };
    mocks.podeEscrever = true;
    avisos.erro.mockClear();
    avisos.ok.mockClear();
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

  it("seleção opcional: a escolha vazia tem nome na tela e grava vazio, nunca a marca interna", async () => {
    // o jsdom não rola a lista
    Element.prototype.scrollIntoView = () => {};
    render(
      <SimpleCrud
        title="Cadastros"
        table="fixture_records"
        fields={[
          ...fields,
          {
            name: "service_id",
            label: "Serviço",
            type: "select",
            options: [{ value: "s1", label: "Avaliação" }],
            vazio: "Qualquer serviço",
          },
        ]}
        columns={[{ key: "name", label: "Nome" }]}
      />,
    );
    await screen.findByText("Registro 1");
    fireEvent.click(screen.getAllByRole("button", { name: "Editar registro" })[0]!);
    const selecao = await screen.findByRole("combobox", { name: "Serviço" });
    expect(selecao).toHaveTextContent("Qualquer serviço");
    const escolher = async (nome: string) => {
      fireEvent.keyDown(selecao, { key: "Enter" });
      fireEvent.keyDown(await screen.findByRole("option", { name: nome }), { key: "Enter" });
      await waitFor(() => expect(selecao).toHaveTextContent(nome));
    };
    await escolher("Avaliação");
    await escolher("Qualquer serviço");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(avisos.ok).toHaveBeenCalledWith("Atualizado"));
    const gravado = mocks.calls.find(([acao]) => acao === "update")![1];
    expect(gravado).toMatchObject({ service_id: null });
  });

  describe("gravação que muda zero linhas não é sucesso (R64, V10)", () => {
    const abrirLista = async () => {
      render(
        <SimpleCrud
          title="Cadastros"
          table="fixture_records"
          fields={fields}
          columns={[{ key: "name", label: "Nome" }]}
        />,
      );
      await screen.findByText("Registro 1");
    };

    it.each([
      ["plano vencido", false, /regularizado pela dona/],
      ["registro sumiu ou sem permissão", true, /não existe mais ou você não tem permissão/],
      ["motivo não conferido", null, /não deu para conferir o motivo agora/],
    ])("editar, %s: mostra a recusa e mantém o formulário aberto", async (_c, pode, texto) => {
      mocks.gravacao = { data: [], error: null };
      mocks.podeEscrever = pode;
      await abrirLista();
      fireEvent.click(screen.getAllByRole("button", { name: "Editar registro" })[0]!);
      fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(avisos.erro).toHaveBeenCalledWith(expect.stringMatching(texto)));
      expect(avisos.ok).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Salvar" })).toBeInTheDocument();
    });

    it("excluir com o plano vencido: a recusa aparece no diálogo e nada de 'Excluído'", async () => {
      mocks.gravacao = { data: [], error: null };
      mocks.podeEscrever = false;
      await abrirLista();
      fireEvent.click(screen.getAllByRole("button", { name: "Excluir registro" })[0]!);
      fireEvent.click(await screen.findByRole("button", { name: "Excluir" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("regularizado pela dona");
      expect(avisos.ok).not.toHaveBeenCalled();
    });

    it("criar com o plano vencido (a RLS dá erro): diz que é o plano, não um erro genérico", async () => {
      mocks.gravacao = { data: [], error: { code: "42501", message: "row-level security" } };
      mocks.podeEscrever = false;
      await abrirLista();
      fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
      fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Novo" } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() =>
        expect(avisos.erro).toHaveBeenCalledWith(expect.stringMatching(/regularizado pela dona/)),
      );
      expect(avisos.ok).not.toHaveBeenCalled();
    });
  });

  it("erro que não é de permissão não vira 'modo de leitura', mesmo com o plano vencido", async () => {
    mocks.gravacao = { data: [], error: { code: "", message: "TypeError: Failed to fetch" } };
    mocks.podeEscrever = false;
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
    fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Novo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(avisos.erro).toHaveBeenCalledWith(expect.stringMatching(/Sem conexão/)),
    );
    expect(avisos.erro).not.toHaveBeenCalledWith(expect.stringMatching(/modo de leitura/));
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
  it("data e hora no relógio da loja: a tabela, o campo e o que vai para o banco", async () => {
    render(
      <SimpleCrud
        title="Cadastros"
        table="fixture_records"
        fields={[
          { name: "name", label: "Nome", type: "text", required: true },
          { name: "expires_at", label: "Expira em", type: "datetime" },
        ]}
        columns={[
          { key: "name", label: "Nome" },
          { key: "expires_at", label: "Expira" },
        ]}
      />,
    );
    // 03:30 UTC de 25/12 = 23:30 de 24/12 em Manaus
    expect((await screen.findAllByText("24/12/2026, 23:30")).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole("button", { name: /Editar/ })[0]!);
    const campo = await screen.findByLabelText("Expira em");
    expect(campo).toHaveValue("2026-12-24T23:30");
    // salvar sem mexer não desloca a data (antes o UTC do banco voltava como hora do aparelho)
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.calls.some(([n]) => n === "update")).toBe(true));
    expect(mocks.calls.find(([n]) => n === "update")?.[1]).toMatchObject({
      expires_at: "2026-12-25T03:30:00.000Z",
    });
  });

  describe("campo de dinheiro (money_cents)", () => {
    const comPreco = [
      { name: "name", label: "Nome", type: "text" as const, required: true },
      { name: "price_cents", label: "Preço (R$)", type: "money_cents" as const, required: true },
    ];
    const montar = () =>
      render(
        <SimpleCrud
          title="Cadastros"
          table="fixture_records"
          fields={comPreco}
          columns={[{ key: "name", label: "Nome" }]}
        />,
      );

    it.each([
      ["1.234,56", 123456],
      ["1234,56", 123456],
      ["1234.56", 123456],
      ["R$ 1.234,56", 123456],
      ["1.234", 123400],
    ])("%j grava %d centavos (texto, não type=number)", async (digitado, centavos) => {
      montar();
      await screen.findByText("Registro 1");
      fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
      fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Pacote" } });
      const preco = screen.getByLabelText("Preço (R$) *");
      expect(preco.getAttribute("type")).toBe("text");
      expect(preco.getAttribute("inputmode")).toBe("decimal");
      fireEvent.change(preco, { target: { value: digitado } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(mocks.calls.some(([n]) => n === "insert")).toBe(true));
      const insert = mocks.calls.find(([n]) => n === "insert");
      expect(insert?.[1]).toEqual({ shop_id: "shop-a", name: "Pacote", price_cents: centavos });
    });

    it("valor ambíguo ('1,234') não grava e explica o formato", async () => {
      avisos.erro.mockClear();
      montar();
      await screen.findByText("Registro 1");
      fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
      fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Pacote" } });
      fireEvent.change(screen.getByLabelText("Preço (R$) *"), { target: { value: "1,234" } });
      expect(screen.getByText(/use o formato 1\.234,56/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(avisos.erro).toHaveBeenCalled());
      expect(String(avisos.erro.mock.calls.at(-1)?.[0])).toMatch(/Preço \(R\$\): Use o formato/);
      expect(mocks.calls.some(([n]) => n === "insert" || n === "update")).toBe(false);
    });

    it("ao editar, os centavos do banco aparecem como '1.234,56' e voltam iguais", async () => {
      montar();
      await screen.findByText("Registro 1");
      fireEvent.click(screen.getAllByRole("button", { name: "Editar registro" })[0]!);
      const preco = (await screen.findByLabelText("Preço (R$) *")) as HTMLInputElement;
      expect(preco.value).toBe("1.234,56");
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(mocks.calls.some(([n]) => n === "update")).toBe(true));
      const update = mocks.calls.find(([n]) => n === "update");
      expect(update?.[1]).toMatchObject({ price_cents: 123456 });
    });
  });
  describe("valor guardado que a tela não sabe mostrar", () => {
    const comPreco = [
      { name: "name", label: "Nome", type: "text" as const, required: true },
      { name: "price_cents", label: "Preço (R$)", type: "money_cents" as const, required: true },
    ];

    it.each([-500, 2147483648, 12.5, "-1000", "12,5"])(
      "%p fica travado e o salvar não apaga nem regrava o preço",
      async (guardado) => {
        mocks.precoDasLinhas = guardado;
        render(
          <SimpleCrud
            title="Cadastros"
            table="fixture_records"
            fields={comPreco}
            columns={[{ key: "name", label: "Nome" }]}
          />,
        );
        await screen.findByText("Registro 1");
        fireEvent.click(screen.getAllByRole("button", { name: "Editar registro" })[0]!);
        const preco = (await screen.findByLabelText("Preço (R$) *")) as HTMLInputElement;
        expect(preco.disabled).toBe(true);
        expect(screen.getByText(/não será alterado/)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Nome *"), { target: { value: "Outro nome" } });
        fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
        await waitFor(() => expect(mocks.calls.some(([n]) => n === "update")).toBe(true));
        const update = mocks.calls.find(([n]) => n === "update")?.[1] as Record<string, unknown>;
        expect(update.name).toBe("Outro nome");
        expect("price_cents" in update).toBe(false);
      },
    );

    it("centavos que chegam como texto (coluna bigint) viram '1.234,56', não 100× mais", async () => {
      mocks.precoDasLinhas = "123456";
      render(
        <SimpleCrud
          title="Cadastros"
          table="fixture_records"
          fields={comPreco}
          columns={[{ key: "name", label: "Nome" }]}
        />,
      );
      await screen.findByText("Registro 1");
      fireEvent.click(screen.getAllByRole("button", { name: "Editar registro" })[0]!);
      const preco = (await screen.findByLabelText("Preço (R$) *")) as HTMLInputElement;
      expect(preco.value).toBe("1.234,56");
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(mocks.calls.some(([n]) => n === "update")).toBe(true));
      expect(mocks.calls.find(([n]) => n === "update")?.[1]).toMatchObject({ price_cents: 123456 });
    });
  });
});
