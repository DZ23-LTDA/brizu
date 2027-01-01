import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato } from "../setup/supabase-mock";

// Agendamento rápido da Agenda com pacote (migração 20261124001940, auditoria rodada 5):
// o diálogo continua montado entre aberturas; a escolha do pacote de uma reserva NÃO
// pode valer para a próxima (mesmo cliente e serviço), senão consome outra sessão sem
// o operador escolher de novo.

const mocks = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  semPacote: [] as Array<Record<string, unknown>>,
  erro: vi.fn(),
  leituraDoPacote: "ok" as "ok" | "falha" | "parada",
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.erro, info: vi.fn(), warning: vi.fn() },
}));
// Dialog e Select do Radix viram elementos simples (o jsdom não abre os popovers)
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
  const Select = ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children: ReactNode;
  }) => (
    <select value={value ?? ""} onChange={(e) => onValueChange?.(e.target.value)}>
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
vi.mock("@/integrations/supabase/client", () => {
  const dados: Record<string, unknown[]> = {
    clients: [{ id: "cli-1", name: "Ana" }],
    services: [{ id: "svc-1", name: "Corte", price: 90, duration_minutes: 60 }],
  };
  const consulta = (tabela: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "or", "filter", "order", "limit"]) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: dados[tabela] ?? [], error: null }).then(ok);
    return q;
  };
  return {
    supabase: {
      from: consulta,
      rpc: (nome: string, args: Record<string, unknown>) => {
        // 3661: a busca de cliente vem por brizu_lista_de_clientes (não por
        // .from("clients")); não é o agendamento sob teste, fica fora de mocks.rpcs
        if (nome === "brizu_lista_de_clientes") {
          const m = rpcDeContato({
            listaDeClientes: () => ({
              fichas: dados.clients as Array<{ id: string; name: string }>,
              proximo: null,
              total: dados.clients.length,
            }),
          });
          return Promise.resolve(m.brizu_lista_de_clientes!(args));
        }
        mocks.rpcs.push({ nome, args });
        return Promise.resolve({
          data: { ok: true, appointment_id: "apt-pacote", sessions_left: 3 },
          error: null,
        });
      },
    },
  };
});
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: () => {
    if (mocks.leituraDoPacote === "falha") return Promise.reject(new Error("banco fora"));
    if (mocks.leituraDoPacote === "parada") return new Promise(() => {});
    return Promise.resolve([
      {
        id: "pac-1",
        total_sessions: 5,
        sessions_used: 1,
        expires_at: null,
        status: "active",
        service_packages: { name: "Pacote 5 cortes" },
      },
    ]);
  },
}));
vi.mock("@/lib/clientes/clients-quick-create", () => ({ findOrCreateClientByPhone: vi.fn() }));
vi.mock("@/lib/booking-admin.functions", () => ({
  bookAppointmentAdmin: (a: { data: Record<string, unknown> }) => {
    mocks.semPacote.push(a.data);
    return Promise.resolve({ ok: true, appointment_id: "apt-cheio", error: null });
  },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: () => Promise.resolve(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

function Agenda() {
  const [aberto, setAberto] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}>
        abrir
      </button>
      <QuickBookingDialog
        fuso="America/Sao_Paulo"
        open={aberto}
        onOpenChange={setAberto}
        shopId="shop-a"
        date="2031-11-10"
        professionalId="prof-1"
        startTime="10:00"
        onCreated={() => {}}
      />
    </>
  );
}

const selects = () => screen.getAllByRole("combobox") as HTMLSelectElement[];

beforeEach(() => {
  mocks.rpcs = [];
  mocks.semPacote = [];
  mocks.erro.mockReset();
  mocks.leituraDoPacote = "ok";
});
beforeEach(() => {
  // o campo de busca de cliente (cmdk) usa o que o jsdom não tem
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("agendamento rápido com pacote", () => {
  it("reabrir o diálogo não reaproveita o pacote da reserva anterior", async () => {
    render(<Agenda />);
    await waitFor(() => expect(screen.getByRole("option", { name: "Ana" })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "Ana" }));
    fireEvent.change(selects()[1], { target: { value: "svc-1" } });
    await waitFor(() => expect(selects()).toHaveLength(3));
    fireEvent.change(selects()[2], { target: { value: "pac-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.rpcs.map((r) => r.nome)).toEqual(["brizu_agendar_com_pacote"]);
    expect(mocks.rpcs[0].args._client_package_id).toBe("pac-1");

    // nova reserva, mesmo cliente e serviço: o pacote vem desmarcado
    fireEvent.click(screen.getByRole("button", { name: "abrir" }));
    await waitFor(() => expect(selects()).toHaveLength(3));
    expect(selects()[2].value).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(1));
    expect(mocks.rpcs).toHaveLength(1);
    expect(mocks.semPacote[0].price).toBe(90);
  });

  async function escolherClienteEServico() {
    render(<Agenda />);
    await waitFor(() => expect(screen.getByRole("option", { name: "Ana" })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "Ana" }));
    fireEvent.change(selects()[1], { target: { value: "svc-1" } });
  }
  const salvar = () => screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;

  it("enquanto confere o pacote, não dá para salvar pelo preço cheio", async () => {
    mocks.leituraDoPacote = "parada";
    await escolherClienteEServico();
    await waitFor(() => expect(screen.getByText(/Conferindo os pacotes/)).toBeTruthy());
    expect(salvar().disabled).toBe(true);
    fireEvent.click(salvar());
    expect(mocks.semPacote).toHaveLength(0);
  });

  it("leitura que falha avisa e não grava; tentar de novo traz o pacote", async () => {
    mocks.leituraDoPacote = "falha";
    await escolherClienteEServico();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/pacote/));
    expect(salvar().disabled).toBe(true);
    expect(mocks.semPacote).toHaveLength(0);

    mocks.leituraDoPacote = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(selects()).toHaveLength(3));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(salvar().disabled).toBe(false);
  });

  it("seguir sem conferir é escolha da equipe, dita na tela, e vale só para aquela abertura", async () => {
    mocks.leituraDoPacote = "falha";
    await escolherClienteEServico();
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Marcar sem conferir o pacote" }));
    expect(screen.getByText(/será cobrado o preço cheio/)).toBeTruthy();
    fireEvent.click(salvar());
    await waitFor(() => expect(mocks.semPacote).toHaveLength(1));
    expect(mocks.rpcs).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "abrir" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(salvar().disabled).toBe(true);
  });
});
