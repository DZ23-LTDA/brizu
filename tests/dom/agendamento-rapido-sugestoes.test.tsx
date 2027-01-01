import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato } from "../setup/supabase-mock";

// Agendamento rápido com o horário ocupado (A5): o banco recusa com slot_taken ou blocked e a
// tela mostra os horários livres mais perto do pedido. Os botões só trocam o horário (o foco volta
// ao campo); nada grava sozinho, e a decisão segue do banco.

const mocks = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  semPacote: [] as Array<Record<string, unknown>>,
  respostasPacote: [] as Array<Record<string, unknown>>,
  respostasSemPacote: [] as Array<Record<string, unknown>>,
  erro: vi.fn(),
  sucesso: vi.fn(),
  atrasar: null as Promise<unknown> | null,
  cadastro: null as Promise<unknown> | null,
  // expediente da loja lido pelo aviso do expediente (padrão: um dia aberto)
  dias: [] as Array<Record<string, unknown>>,
  chamadasDeHorarios: [] as Array<Record<string, unknown>>,
  horarios: null as null | (() => Promise<unknown>),
}));

// quem está agendando: a dona da shop-a (o aviso de loja sem horário leva ao cadastro)
vi.mock("@/hooks/use-role", () => ({ useRoles: () => ({ roles: ["owner"], loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    active: { kind: "admin", role: "owner", shopId: "shop-a" },
    loading: false,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, info: vi.fn(), warning: vi.fn() },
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
// o aviso (AlertDialog do Radix) vira elementos simples
vi.mock("@/components/ui/alert-dialog", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogContent: Passa,
    AlertDialogHeader: Passa,
    AlertDialogFooter: Passa,
    AlertDialogTitle: Passa,
    AlertDialogDescription: Passa,
    AlertDialogAction: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
    AlertDialogCancel: ({ children }: { children?: ReactNode }) => (
      <button type="button">{children}</button>
    ),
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
      Promise.resolve({
        data: tabela === "business_hours" ? mocks.dias : (dados[tabela] ?? []),
        error: null,
      }).then(ok);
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
        return Promise.resolve({ data: mocks.respostasPacote.shift(), error: null });
      },
    },
  };
});
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: () =>
    Promise.resolve([
      {
        id: "pac-1",
        total_sessions: 5,
        sessions_used: 1,
        expires_at: null,
        status: "active",
        service_packages: { name: "Pacote 5 cortes" },
      },
    ]),
}));
vi.mock("@/lib/clientes/clients-quick-create", () => ({
  // o cadastro pode ser segurado pelo teste (termina depois de fechar e reabrir)
  findOrCreateClientByPhone: () =>
    mocks.cadastro ?? Promise.resolve({ id: "cli-novo", name: "Bia", reused: false }),
}));
vi.mock("@/lib/booking-admin.functions", () => ({
  bookAppointmentAdmin: (a: { data: Record<string, unknown> }) => {
    mocks.semPacote.push(a.data);
    // uma resposta segurada pelo teste (chega depois de fechar e reabrir)
    if (mocks.atrasar) {
      const p = mocks.atrasar;
      mocks.atrasar = null;
      return p;
    }
    return Promise.resolve(mocks.respostasSemPacote.shift());
  },
}));
vi.mock("@/lib/availability.functions", () => ({
  getHorariosLivresParaAgendar: (a: { data: Record<string, unknown> }) => {
    mocks.chamadasDeHorarios.push(a.data);
    return mocks.horarios ? mocks.horarios() : Promise.resolve({ horarios: [] });
  },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: () => Promise.resolve(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

const selects = () => screen.getAllByRole("combobox") as HTMLSelectElement[];

async function preencher(pacote: boolean) {
  render(
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId="shop-a"
      date="2031-11-10"
      professionalId="prof-1"
      startTime="10:00"
      onCreated={() => {}}
    />,
  );
  await waitFor(() => expect(screen.getByRole("option", { name: "Ana" })).toBeTruthy());
  fireEvent.click(screen.getByRole("option", { name: "Ana" }));
  fireEvent.change(selects()[1], { target: { value: "svc-1" } });
  // o Salvar só libera depois que os pacotes do cliente foram lidos
  await waitFor(() => expect(selects()).toHaveLength(3));
  if (pacote) fireEvent.change(selects()[2], { target: { value: "pac-1" } });
}

beforeEach(() => {
  mocks.rpcs = [];
  mocks.semPacote = [];
  mocks.respostasPacote = [];
  mocks.respostasSemPacote = [];
  mocks.erro.mockReset();
  mocks.sucesso.mockReset();
  mocks.atrasar = null;
  mocks.cadastro = null;
  mocks.dias = [{ closed: false, opens_at: "09:00", closes_at: "18:00" }];
  mocks.chamadasDeHorarios = [];
  mocks.horarios = null;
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

const livres =
  (...h: string[]) =>
  () =>
    Promise.resolve({ horarios: h });
const horario = () => document.querySelector('input[type="time"]') as HTMLInputElement;

describe("agendamento rápido: horário ocupado", () => {
  it("slot_taken mostra até 4 livres perto do pedido, em ordem de hora; tocar só troca o horário", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    mocks.horarios = livres("08:00", "09:00", "09:30", "10:30", "11:00", "11:30", "15:00");
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const painel = await screen.findByTestId("sugestoes-de-horario");
    await waitFor(() => expect(within(painel).getAllByRole("button")).toHaveLength(4));
    expect(
      within(painel)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["09:00", "09:30", "10:30", "11:00"]);
    expect(painel.textContent).toMatch(/Esse horário está ocupado\. Livres perto dele/);
    // a leitura foi do profissional, do serviço e do dia do pedido
    expect(mocks.chamadasDeHorarios).toEqual([
      { shopId: "shop-a", professionalId: "prof-1", serviceId: "svc-1", dateISO: "2031-11-10" },
    ]);
    fireEvent.click(within(painel).getByRole("button", { name: "10:30" }));
    expect(horario().value).toBe("10:30");
    expect(document.activeElement).toBe(horario());
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
    // nada foi gravado pelo toque: só o pedido recusado
    expect(mocks.semPacote).toHaveLength(1);
  });

  it("blocked também mostra as sugestões", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "blocked" }];
    mocks.horarios = livres("12:00");
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const painel = await screen.findByTestId("sugestoes-de-horario");
    await within(painel).findByRole("button", { name: "12:00" });
  });

  it("com pacote, o conflito também mostra as sugestões", async () => {
    mocks.respostasPacote = [{ ok: false, code: "slot_taken" }];
    mocks.horarios = livres("10:15");
    await preencher(true);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const painel = await screen.findByTestId("sugestoes-de-horario");
    await within(painel).findByRole("button", { name: "10:15" });
  });

  it("a leitura que falha diz isso e não prende o diálogo", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    mocks.horarios = () => Promise.reject(new Error("rede"));
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const painel = await screen.findByTestId("sugestoes-de-horario");
    await waitFor(() => expect(painel.textContent).toMatch(/Não foi possível buscar horários/));
    expect(within(painel).queryAllByRole("button")).toHaveLength(0);
    expect((screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("sem nenhum horário livre no dia, diz isso", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    mocks.horarios = livres();
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const painel = await screen.findByTestId("sugestoes-de-horario");
    await waitFor(() => expect(painel.textContent).toMatch(/não há outro horário livre neste dia/));
  });

  it("outros motivos de recusa não buscam horários", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "conflito_google" }];
    mocks.horarios = livres("11:00");
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByRole("alertdialog");
    expect(mocks.chamadasDeHorarios).toHaveLength(0);
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
  });

  it("o banco recusa de novo o sugerido: as sugestões se atualizam", async () => {
    mocks.respostasSemPacote = [
      { ok: false, appointment_id: null, error: "slot_taken" },
      { ok: false, appointment_id: null, error: "slot_taken" },
    ];
    let leitura = 0;
    mocks.horarios = () =>
      Promise.resolve({
        horarios: leitura++ === 0 ? ["10:30", "11:00"] : ["11:00", "11:30"],
      });
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    let painel = await screen.findByTestId("sugestoes-de-horario");
    fireEvent.click(await within(painel).findByRole("button", { name: "10:30" }));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(2));
    // o pedido repetido foi com o horário escolhido
    expect(String(mocks.semPacote[1].starts_at)).not.toBe(String(mocks.semPacote[0].starts_at));
    painel = await screen.findByTestId("sugestoes-de-horario");
    await waitFor(() =>
      expect(
        within(painel)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["11:00", "11:30"]),
    );
    expect(mocks.chamadasDeHorarios).toHaveLength(2);
  });

  it("mexer no horário à mão tira as sugestões", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    mocks.horarios = livres("11:00");
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByTestId("sugestoes-de-horario");
    fireEvent.change(horario(), { target: { value: "14:00" } });
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
  });
  it("trocar o serviço depois da recusa tira as sugestões (eram para o outro serviço)", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    mocks.horarios = livres("11:00");
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByTestId("sugestoes-de-horario");
    fireEvent.change(selects()[1], { target: { value: "" } });
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
  });

  it("resposta atrasada de uma busca que já ficou para trás não instala sugestões velhas", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    let soltar: (v: unknown) => void = () => {};
    mocks.horarios = () =>
      new Promise((r) => {
        soltar = r;
      });
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByTestId("sugestoes-de-horario");
    // o serviço muda com a busca ainda no ar
    fireEvent.change(selects()[1], { target: { value: "" } });
    soltar({ horarios: ["11:00"] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
  });
  it("editar o horário à mão com a busca no ar: a resposta atrasada não traz as sugestões de volta", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    let soltar: (v: unknown) => void = () => {};
    mocks.horarios = () =>
      new Promise((r) => {
        soltar = r;
      });
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByTestId("sugestoes-de-horario");
    fireEvent.change(horario(), { target: { value: "14:00" } });
    soltar({ horarios: ["11:00"] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("sugestoes-de-horario")).toBeNull();
  });
});
