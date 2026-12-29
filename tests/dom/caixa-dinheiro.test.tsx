import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Caixa: abertura, movimentação e fechamento leem o valor só com inteiros. Antes os campos
// eram type="number": no navegador pt-BR, "1.234,56" chegava como "1.23456" e o caixa
// abria/fechava com R$ 1,23.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  sessoes: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  recusa: null as null | { data: unknown; error: unknown },
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: vi.fn(),
  loja: { id: "shop-a", timezone: "America/Sao_Paulo" } as { id: string; timezone?: string },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  // objeto ESTÁVEL, como o do hook real: um novo a cada render reexecutaria o reload sem fim
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.erro } }));
vi.mock("@/components/gorjetas/gorjetas-no-caixa", () => ({ GorjetasNoCaixa: () => null }));
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  const opcoesDe = (filhos: ReactNode): ReactElement[] => {
    const saida: ReactElement[] = [];
    Children.forEach(filhos, (f) => {
      if (!isValidElement(f)) return;
      const props = f.props as { value?: string; children?: ReactNode };
      if (props.value !== undefined && (f.type as { __item?: boolean }).__item) saida.push(f);
      else saida.push(...opcoesDe(props.children));
    });
    return saida;
  };
  // o rótulo aponta para o gatilho
  const idDe = (filhos: ReactNode) => {
    let id: string | undefined;
    Children.forEach(filhos, (f) => {
      if (isValidElement(f)) id ??= (f.props as { id?: string }).id;
    });
    return id;
  };
  const Select = ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    disabled?: boolean;
    onValueChange?: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      id={idDe(children)}
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      <option value="">--</option>
      {opcoesDe(children).map((o) => {
        const p = o.props as { value: string; children: ReactNode };
        return (
          <option key={p.value} value={p.value}>
            {p.children}
          </option>
        );
      })}
    </select>
  );
  const SelectItem = Object.assign(() => null, { __item: true });
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select,
    SelectItem,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});
vi.mock("@/components/adiantamentos/adiantamentos-no-caixa", () => ({
  AdiantamentosNoCaixa: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      // a leitura dos turnos acompanha a lista e não é gravação: fica fora da conta
      if (nome === "brizu_turnos_do_caixa")
        return Promise.resolve({ data: { gestao: true, turnos: [], dias: [] }, error: null });
      mocks.rpcs.push({ nome, args });
      // o esperado vem do servidor, em resposta à contagem
      if (nome === "brizu_contar_caixa")
        return Promise.resolve({ data: { ok: true, esperado_cents: 10000 }, error: null });
      if (mocks.recusa) return Promise.resolve(mocks.recusa);
      return Promise.resolve({
        data: { ok: true, expected_cents: 10000, difference_cents: 0, reason: null },
        error: null,
      });
    },
    from: (tabela: string) => {
      const resposta = () =>
        tabela === "cash_register_sessions"
          ? { data: mocks.sessoes, error: null }
          : { data: [], error: null };
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => Promise.resolve(resposta()),
        insert: (linha: Record<string, unknown>) => {
          mocks.inserts.push({ tabela, linha });
          return Promise.resolve({ data: null, error: null });
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/caixa");

const ABERTA = {
  id: "sessao-1",
  status: "open",
  opened_at: "2026-12-02T12:00:00Z",
  closed_at: null,
  opening_amount_cents: 10000,
  closing_amount_cents: null,
  expected_amount_cents: null,
  difference_cents: null,
  notes: null,
};

/** Só as chamadas que FECHAM o caixa (a contagem não fecha). */
const fechamentos = () => mocks.rpcs.filter((r) => r.nome === "dz23_close_cash_session");

beforeEach(() => {
  mocks.loja = { id: "shop-a" };
  mocks.sessoes = [];
  mocks.inserts = [];
  mocks.rpcs = [];
  mocks.recusa = null;
  mocks.erro.mockReset();
});
afterEach(cleanup);
// a tela nunca grava direto nas tabelas do caixa (20261124003372)
afterEach(() => expect(mocks.inserts).toEqual([]));

const Tela = () => {
  const C = mocks.componente!;
  return <C />;
};

describe("Caixa: dinheiro digitado", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
  ])("abrir com %j grava %d centavos (campo de texto)", async (digitado, centavos) => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    const campo = await screen.findByLabelText("Valor de abertura (R$)");
    expect(campo.getAttribute("type")).toBe("text");
    fireEvent.change(campo, { target: { value: digitado } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    });
    // só loja, valor e observação: autor, data e situação são do banco
    await waitFor(() =>
      expect(mocks.rpcs).toEqual([
        {
          nome: "brizu_abrir_caixa",
          args: { _shop_id: mocks.loja.id, _abertura_cents: centavos, _observacao: "" },
        },
      ]),
    );
  });

  it("abertura ambígua ('1,234') trava o botão, explica e não grava", async () => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    fireEvent.change(await screen.findByLabelText("Valor de abertura (R$)"), {
      target: { value: "1,234" },
    });
    expect(screen.getByText(/use o formato 1\.234,56/i)).toBeTruthy();
    const abrir = screen.getByRole("button", { name: "Abrir" }) as HTMLButtonElement;
    expect(abrir.disabled).toBe(true);
    fireEvent.click(abrir);
    expect(mocks.rpcs).toHaveLength(0);
  });

  it("abertura começa VAZIA: clicar sem digitar não grava; '0,00' escrito abre", async () => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    const campo = (await screen.findByLabelText("Valor de abertura (R$)")) as HTMLInputElement;
    expect(campo.value).toBe("");
    expect(screen.getByText(/0,00 se abre sem troco/)).toBeTruthy();
    const abrir = screen.getByRole("button", { name: "Abrir" }) as HTMLButtonElement;
    expect(abrir.disabled).toBe(true);
    fireEvent.click(abrir);
    expect(mocks.rpcs).toHaveLength(0);
    fireEvent.change(campo, { target: { value: "0,00" } });
    expect(abrir.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(abrir);
    });
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(mocks.rpcs[0]!.args).toMatchObject({ _abertura_cents: 0 });
  });

  it("sangria de '1.234,56' grava 123456 centavos; '1,234' não grava", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /movimentação/i }));
    const valor = await screen.findByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "1,234" } });
    const registrar = screen.getByRole("button", { name: "Registrar" }) as HTMLButtonElement;
    expect(registrar.disabled).toBe(true);
    fireEvent.change(valor, { target: { value: "1.234,56" } });
    expect(registrar.disabled).toBe(false);
    fireEvent.click(registrar);
    expect(mocks.erro).toHaveBeenCalledWith("Diga se este dinheiro pagou uma despesa.");
    expect(mocks.rpcs).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Não" }));
    await act(async () => {
      fireEvent.click(registrar);
    });
    await waitFor(() =>
      expect(mocks.rpcs).toEqual([
        {
          nome: "brizu_movimentar_caixa",
          args: {
            _session_id: "sessao-1",
            _tipo: "sangria",
            _valor_cents: 123456,
            _motivo: "",
          },
        },
      ]),
    );
  });

  it("sangria que pagou uma despesa: pede o que foi pago e grava a dupla, com chave", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /movimentação/i }));
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "50,00" } });
    expect(
      screen.getByText("Se sim, ela já entra em Entradas e saídas. Não lance de novo."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Sim" }));
    const registrar = screen.getByRole("button", { name: "Registrar" });
    fireEvent.click(registrar);
    expect(mocks.erro).toHaveBeenCalledWith("Escreva o que foi pago.");
    expect(mocks.rpcs).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Café" } });
    await act(async () => {
      fireEvent.click(registrar);
    });
    expect(mocks.rpcs).toEqual([
      {
        nome: "brizu_despesa_do_caixa",
        args: {
          _session_id: "sessao-1",
          _valor_cents: 5000,
          _descricao: "Café",
          _chave: expect.any(String),
        },
      },
    ]);
  });

  it("suprimento não pergunta de despesa", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /movimentação/i }));
    expect(await screen.findByText("Este dinheiro pagou uma despesa?")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "suprimento" } });
    expect(screen.queryByText("Este dinheiro pagou uma despesa?")).toBeNull();
  });

  it("caixa fechado por outra pessoa no meio do lançamento: avisa, fecha a janela e relê a lista", async () => {
    mocks.sessoes = [ABERTA];
    mocks.recusa = { data: { ok: false, code: "CAIXA_FECHADO" }, error: null };
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /movimentação/i }));
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "10,00" } });
    fireEvent.click(screen.getByRole("radio", { name: "Não" }));
    mocks.sessoes = [];
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    });
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Este caixa já foi fechado. A lista foi atualizada."),
    );
    expect(await screen.findByText("Nenhuma sessão registrada ainda.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("abertura recusada sem permissão: frase em português e a janela continua com o que foi digitado", async () => {
    mocks.recusa = { data: null, error: { code: "42501", message: "forbidden" } };
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    const campo = (await screen.findByLabelText("Valor de abertura (R$)")) as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "10,00" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    });
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Você não tem permissão para fazer isso neste estabelecimento.",
      ),
    );
    expect(campo.value).toBe("10,00");
  });

  it("fechamento: o campo vem vazio; '1.234,56' vai à RPC como 123456", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
    const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
    expect(campo.value).toBe("");
    fireEvent.change(campo, { target: { value: "1.234,56" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    });
    const botoes = screen.getAllByRole("button", { name: /fechar caixa/i });
    await act(async () => {
      fireEvent.click(botoes[botoes.length - 1]!);
    });
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
    expect(fechamentos()[0]).toMatchObject({
      nome: "dz23_close_cash_session",
      args: { _closing_amount_cents: 123456 },
    });
    // a única outra chamada é a contagem, uma vez, ao conferir
    expect(mocks.rpcs.map((r) => r.nome)).toEqual([
      "brizu_contar_caixa",
      "dz23_close_cash_session",
    ]);
  });

  it("fechamento ilegível: diferença '—', sem Conferir nem Fechar, e nada vai à RPC de fechar", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
    const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "12abc" } });
    expect(screen.getByText("—")).toBeTruthy();
    const botoes = screen.getAllByRole("button", { name: /fechar caixa/i });
    const confirmar = botoes[botoes.length - 1] as HTMLButtonElement;
    expect(confirmar.disabled).toBe(true);
    fireEvent.click(confirmar);
    // o fechar não sai, e sem um valor legível o esperado nem é pedido
    expect(mocks.rpcs).toEqual([]);
  });
});

describe("Caixa: abertura e fechamento no relógio da loja", () => {
  it("loja de Manaus: aberto às 23:30 de lá (00:30 em Brasília) fica no dia de lá", async () => {
    mocks.loja = { id: "loja-m", timezone: "America/Manaus" };
    mocks.sessoes = [
      {
        ...ABERTA,
        status: "closed",
        opened_at: "2026-12-03T03:30:00Z",
        closed_at: "2026-12-03T05:15:00Z",
      },
    ];
    render(<Tela />);
    expect(await screen.findByText("02/12/2026, 23:30 até 03/12/2026, 01:15")).toBeTruthy();
  });
});
