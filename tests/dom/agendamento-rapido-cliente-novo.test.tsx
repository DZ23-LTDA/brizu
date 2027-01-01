// @vitest-environment jsdom
// J5: cliente novo ao telefone, dentro do "Novo agendamento". A busca vazia leva ao
// cadastro; telefone de outra ficha DA LOJA pergunta antes de marcar; reabrir começa limpo.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Ficha = { id: string; shop_id: string; name: string; phone: string };
const banco = vi.hoisted(() => ({
  fichas: [] as Ficha[],
  lojasConsultadas: [] as Array<string | undefined>,
  agendados: [] as Array<Record<string, unknown>>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/dialog", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Passa,
    DialogFooter: Passa,
    DialogHeader: Passa,
    DialogTitle: Passa,
  };
});
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children?: ReactNode;
  }) => (
    <select
      aria-label="Serviço"
      value={value ?? ""}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children?: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));
// o filtro por loja é o que o banco falso APLICA: sem o eq("shop_id"), a ficha da
// outra loja apareceria nos testes abaixo
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const iguais: Record<string, unknown> = {};
      let filtro: (f: Ficha) => boolean = () => true;
      let nova: Ficha | null = null;
      const linhas = () => {
        if (tabela !== "clients")
          return [{ id: "svc-1", name: "Corte", price: 50, duration_minutes: 30 }];
        banco.lojasConsultadas.push(iguais.shop_id as string | undefined);
        return banco.fichas.filter(
          (f) =>
            filtro(f) &&
            (iguais.shop_id === undefined || f.shop_id === iguais.shop_id) &&
            (iguais.phone === undefined || f.phone === iguais.phone),
        );
      };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "or", "order", "limit"]) q[m] = () => q;
      q.eq = (coluna: string, valor: unknown) => {
        iguais[coluna] = valor;
        return q;
      };
      q.filter = (coluna: "name" | "phone", operador: string, valor: string) => {
        filtro =
          operador === "like"
            ? (f) => f[coluna].includes(valor.replaceAll("%", ""))
            : (f) => new RegExp(valor, "i").test(f[coluna]);
        return q;
      };
      q.insert = (linha: Omit<Ficha, "id">) => {
        nova = { id: "cli-nova", ...linha };
        banco.fichas.push(nova);
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: linhas()[0] ?? null, error: null });
      q.single = () => Promise.resolve({ data: nova, error: null });
      q.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve({ data: linhas(), error: null }).then(ok, falha);
      return q;
    },
    // 3661: a busca e o achar-por-telefone são no servidor (funções), não mais .from("clients").
    // O insert (ficha nova) segue por .from. Os handlers filtram banco.fichas pela loja, como o banco.
    rpc: (nome: string, args: Record<string, unknown>) => {
      const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      if (nome === "brizu_lista_de_clientes") {
        banco.lojasConsultadas.push(args._shop_id as string | undefined);
        const busca = String(args._busca ?? "").trim();
        const digitos = busca.replace(/\D/g, "");
        const fichas = banco.fichas
          .filter((f) => f.shop_id === args._shop_id)
          .filter(
            (f) =>
              !busca ||
              norm(f.name).includes(norm(busca)) ||
              (digitos.length > 0 && f.phone.replace(/\D/g, "").includes(digitos)),
          )
          .slice(0, (args._tamanho as number) ?? 50)
          .map((f) => ({ id: f.id, name: f.name, phone: f.phone }));
        return Promise.resolve({
          data: { fichas, proximo: null, total: fichas.length },
          error: null,
        });
      }
      if (nome === "brizu_ficha_por_telefone") {
        banco.lojasConsultadas.push(args._shop_id as string | undefined);
        const f = banco.fichas.find((x) => x.shop_id === args._shop_id && x.phone === args._phone);
        return Promise.resolve({ data: f ? [{ id: f.id, name: f.name }] : [], error: null });
      }
      if (nome === "brizu_meu_contato") return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    },
  },
}));
const pacotes = vi.hoisted(() => ({ ler: vi.fn<() => Promise<unknown[]>>() }));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: pacotes.ler,
}));
vi.mock("@/lib/booking-admin.functions", () => ({
  bookAppointmentAdmin: (a: { data: Record<string, unknown> }) => {
    banco.agendados.push(a.data);
    return Promise.resolve({ ok: true, appointment_id: "apt-1", error: null });
  },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: () => Promise.resolve(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

const props = {
  onOpenChange: () => {},
  shopId: "loja-a",
  date: "2031-11-10",
  professionalId: "prof-1",
  startTime: "10:00",
  onCreated: () => {},
};

const busca = () => screen.getByRole("combobox", { name: "Cliente" });
const campoNome = () => screen.getByLabelText("Nome") as HTMLInputElement;
const campoTelefone = () => screen.getByLabelText("Telefone") as HTMLInputElement;
const clicar = async (nome: string) => {
  const botao = await screen.findByRole("button", { name: nome });
  await act(async () => {
    fireEvent.click(botao);
  });
};
const digitar = (campo: Element, value: string) => fireEvent.change(campo, { target: { value } });

async function preencherNovo(nome: string, telefone: string) {
  await clicar("+ Cadastrar novo");
  digitar(campoNome(), nome);
  digitar(campoTelefone(), telefone);
  await screen.findByRole("option", { name: /Corte/ });
  digitar(screen.getByRole("combobox", { name: "Serviço" }), "svc-1");
}

beforeEach(() => {
  banco.fichas = [
    { id: "cli-a", shop_id: "loja-a", name: "Ana Souza", phone: "11911112222" },
    { id: "cli-b", shop_id: "loja-b", name: "Bruno da Outra Loja", phone: "11933334444" },
  ];
  banco.lojasConsultadas = [];
  banco.agendados = [];
  pacotes.ler.mockReset().mockResolvedValue([]);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("busca sem resultado leva ao cadastro", () => {
  it("nome digitado vai para o campo Nome", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await screen.findByText("Ana Souza");
    expect(screen.queryByRole("button", { name: "Cadastrar novo cliente" })).toBeNull();
    digitar(busca(), "Zeca");
    await clicar("Cadastrar novo cliente");
    expect(campoNome().value).toBe("Zeca");
    expect(campoTelefone().value).toBe("");
  });

  it("telefone digitado vai para o campo Telefone", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    digitar(busca(), "11 98888-7777");
    await clicar("Cadastrar novo cliente");
    expect(campoNome().value).toBe("");
    expect(campoTelefone().value.replace(/\D/g, "")).toBe("11988887777");
  });
});

describe("telefone que já é de outra ficha", () => {
  it("não marca sem perguntar; 'Marcar para' marca para a ficha que existe", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await preencherNovo("Zeca", "(11) 91111-2222");
    await clicar("Salvar");
    expect(await screen.findByText(/Este telefone já é de/)).toBeTruthy();
    expect(banco.agendados).toHaveLength(0);
    await clicar("Marcar para Ana Souza");
    await waitFor(() => expect(banco.agendados).toHaveLength(1));
    expect(banco.agendados[0]).toMatchObject({ shop_id: "loja-a", client_id: "cli-a" });
    expect(banco.fichas).toHaveLength(2);
  });

  it.each([
    ["tem pacote", () => Promise.resolve([{ id: "pac-1" }])],
    ["a leitura do pacote falha", () => Promise.reject(new Error("banco fora"))],
  ])("'Marcar para' não grava pelo preço cheio quando %s", async (_caso, resposta) => {
    pacotes.ler.mockImplementation(resposta);
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await preencherNovo("Zeca", "(11) 91111-2222");
    await clicar("Salvar");
    await clicar("Marcar para Ana Souza");
    expect(banco.agendados).toHaveLength(0);
    // o toque não fica sem resposta: a tela diz que nada foi marcado
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("Nada foi marcado"));
  });

  it("'Corrigir telefone' volta ao campo sem marcar", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await preencherNovo("Zeca", "(11) 91111-2222");
    await clicar("Salvar");
    await clicar("Corrigir telefone");
    expect(screen.queryByText(/Este telefone já é de/)).toBeNull();
    expect(document.activeElement).toBe(campoTelefone());
    expect(banco.agendados).toHaveLength(0);
  });

  it("ficha de OUTRA loja não aparece: cadastra nesta loja e marca", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await preencherNovo("Zeca", "(11) 93333-4444");
    await clicar("Salvar");
    await waitFor(() => expect(banco.agendados).toHaveLength(1));
    expect(screen.queryByText(/Bruno da Outra Loja/)).toBeNull();
    expect(screen.queryByText(/Este telefone já é de/)).toBeNull();
    expect(banco.agendados[0]).toMatchObject({ client_id: "cli-nova" });
    expect(banco.lojasConsultadas.length).toBeGreaterThan(0);
    expect(new Set(banco.lojasConsultadas)).toEqual(new Set(["loja-a"]));
  });
});

describe("campos do cliente novo", () => {
  it("fechar e reabrir começa limpo", async () => {
    const { rerender } = render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await preencherNovo("Zeca", "(11) 91111-2222");
    await clicar("Salvar");
    rerender(<QuickBookingDialog fuso="America/Sao_Paulo" open={false} {...props} />);
    rerender(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    expect(screen.queryByLabelText("Nome")).toBeNull();
    expect(screen.queryByText(/Este telefone já é de/)).toBeNull();
    await clicar("+ Cadastrar novo");
    expect(campoNome().value).toBe("");
    expect(campoTelefone().value).toBe("");
  });

  it("telefone que o banco recusaria é avisado no próprio campo", async () => {
    render(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    await clicar("+ Cadastrar novo");
    digitar(campoTelefone(), "00 91111-2222");
    expect(screen.getByText("Use um telefone do Brasil com DDD.")).toBeTruthy();
    expect(campoTelefone().getAttribute("aria-invalid")).toBe("true");
  });
});
