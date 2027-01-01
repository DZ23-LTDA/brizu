import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato } from "../setup/supabase-mock";

// Agendamento rápido com a agenda do Google do profissional (decisão E1, migração
// 20261124002320): o banco recusa com conflito_google; a tela pergunta e só marca por
// cima se a equipe confirmar. Voltar não grava nada. O Salvar nunca confirma sozinho.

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
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve(),
}));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: () => Promise.resolve(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

const selects = () => screen.getAllByRole("combobox") as HTMLSelectElement[];

async function preencher(pacote: boolean, fuso = "America/Sao_Paulo") {
  render(
    <QuickBookingDialog
      fuso={fuso}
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

describe("agendamento rápido e a agenda do Google", () => {
  it("sem pacote: avisa, e só confirmando marca por cima", async () => {
    mocks.respostasSemPacote = [
      { ok: false, appointment_id: null, error: "conflito_google" },
      { ok: true, appointment_id: "apt-1", error: null },
    ];
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByRole("alertdialog");
    // o Salvar nunca confirma sozinho
    expect(mocks.semPacote[0].confirmar_google).toBe(false);
    expect(mocks.erro).not.toHaveBeenCalled();
    // o cliente clicado na busca é o que vai para o agendamento
    expect(Object.values(mocks.semPacote[0])).toContain("cli-1");

    // a pessoa mexe no horário com o aviso aberto: a repetição NÃO pega o novo
    const horario = document.querySelector('input[type="time"]') as HTMLInputElement;
    fireEvent.change(horario, { target: { value: "15:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(2));
    // o MESMO pedido que foi recusado, só com a confirmação
    expect(mocks.semPacote[1]).toEqual({ ...mocks.semPacote[0], confirmar_google: true });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Agendamento criado"));
  });

  it("loja de Manaus: 10:00 digitado é 10:00 no relógio de lá", async () => {
    mocks.respostasSemPacote = [{ ok: true, appointment_id: "apt-1", error: null }];
    await preencher(false, "America/Manaus");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(1));
    expect(mocks.semPacote[0].starts_at).toBe("2031-11-10T14:00:00.000Z");
  });

  it("com pacote: avisa sem gastar sessão, e confirmando repete com _confirmar_google", async () => {
    mocks.respostasPacote = [
      { ok: false, code: "conflito_google" },
      { ok: true, appointment_id: "apt-2", sessions_left: 3 },
    ];
    await preencher(true);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByRole("alertdialog");
    expect(mocks.rpcs).toHaveLength(1);
    expect(mocks.rpcs[0].args._confirmar_google).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.rpcs).toHaveLength(2));
    expect(mocks.rpcs[1].args).toEqual({ ...mocks.rpcs[0].args, _confirmar_google: true });
    expect(mocks.rpcs[1].args._client_package_id).toBe("pac-1");
  });

  it("resposta atrasada de uma abertura já fechada não instala o aviso na nova", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.respostasSemPacote = [];
    mocks.atrasar = new Promise((r) => {
      soltar = r;
    });
    const { rerender } = render(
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
    await waitFor(() => expect(selects()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(1));
    // fecha e reabre (outra abertura, mesma loja) com a chamada ainda pendente
    const props = {
      onOpenChange: () => {},
      shopId: "shop-a",
      date: "2031-11-10",
      professionalId: "prof-1",
      startTime: "11:00",
      onCreated: () => {},
    };
    rerender(<QuickBookingDialog fuso="America/Sao_Paulo" open={false} {...props} />);
    rerender(<QuickBookingDialog fuso="America/Sao_Paulo" open {...props} />);
    // a resposta da abertura anterior chega agora, com conflito do Google
    soltar({ ok: false, appointment_id: null, error: "conflito_google" });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.semPacote).toHaveLength(1);
  });

  it("cadastro de cliente que termina depois de fechar e reabrir não agenda nem pergunta", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.cadastro = new Promise((r) => {
      soltar = r;
    });
    const props = {
      onOpenChange: () => {},
      shopId: "shop-a",
      date: "2031-11-10",
      professionalId: "prof-1",
      onCreated: () => {},
    };
    const { rerender } = render(
      <QuickBookingDialog fuso="America/Sao_Paulo" open startTime="10:00" {...props} />,
    );
    await waitFor(() => expect(screen.getByRole("option", { name: "Ana" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "+ Cadastrar novo" }));
    fireEvent.change(screen.getByPlaceholderText("Nome completo"), { target: { value: "Bia" } });
    fireEvent.change(screen.getByPlaceholderText("(11) 91234-5678"), {
      target: { value: "11912345678" },
    });
    // no modo cadastro só sobra o seletor de serviço
    fireEvent.change(selects()[0], { target: { value: "svc-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    // fecha e reabre em outro horário com o cadastro ainda pendente
    rerender(
      <QuickBookingDialog fuso="America/Sao_Paulo" open={false} startTime="10:00" {...props} />,
    );
    rerender(<QuickBookingDialog fuso="America/Sao_Paulo" open startTime="11:00" {...props} />);
    soltar({ id: "cli-novo", name: "Bia", reused: false });
    await new Promise((r) => setTimeout(r, 20));
    // o pedido da abertura anterior não seguiu: nada foi ao servidor, nenhum aviso
    expect(mocks.semPacote).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("fora do expediente e depois o Google (20261124002370): um aviso de cada vez, no mesmo pedido", async () => {
    mocks.respostasSemPacote = [
      { ok: false, appointment_id: null, error: "fora_do_expediente" },
      { ok: false, appointment_id: null, error: "conflito_google" },
      { ok: true, appointment_id: "apt-3", error: null },
    ];
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    expect(mocks.semPacote[0]).toMatchObject({
      confirmar_expediente: false,
      confirmar_google: false,
    });

    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(2));
    expect(mocks.semPacote[1]).toEqual({ ...mocks.semPacote[0], confirmar_expediente: true });
    // agora o aviso do Google, que guarda a confirmação do expediente
    await screen.findByText(/agenda do Google do profissional/);
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(3));
    expect(mocks.semPacote[2]).toEqual({
      ...mocks.semPacote[0],
      confirmar_expediente: true,
      confirmar_google: true,
    });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Agendamento criado"));
  });

  it("com pacote, fora do expediente: avisa sem gastar sessão e repete com _confirmar_expediente", async () => {
    mocks.respostasPacote = [
      { ok: false, code: "fora_do_expediente" },
      { ok: true, appointment_id: "apt-4", sessions_left: 2 },
    ];
    await preencher(true);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    expect(mocks.rpcs).toHaveLength(1);
    expect(mocks.rpcs[0].args._confirmar_expediente).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.rpcs).toHaveLength(2));
    expect(mocks.rpcs[1].args).toEqual({ ...mocks.rpcs[0].args, _confirmar_expediente: true });
  });

  it("loja nova sem horário cadastrado: o aviso manda cadastrar, e confirmando marca", async () => {
    mocks.dias = Array.from({ length: 7 }, (_, d) => ({
      weekday: d,
      closed: true,
      opens_at: null,
      closes_at: null,
    }));
    mocks.respostasSemPacote = [
      { ok: false, appointment_id: null, error: "fora_do_expediente" },
      { ok: true, appointment_id: "apt-5", error: null },
    ];
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText(
      /Seu estabelecimento ainda não tem horário de funcionamento cadastrado\./,
    );
    // a dona da loja: o caminho por papel (carregado sob demanda) leva ao cadastro
    const link = await screen.findByRole("link", { name: "Cadastrar o horário de funcionamento" });
    expect(link.getAttribute("href")).toBe("/admin/configuracoes?aba=horarios");
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    await waitFor(() => expect(mocks.semPacote).toHaveLength(2));
    expect(mocks.semPacote[1]).toEqual({ ...mocks.semPacote[0], confirmar_expediente: true });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Agendamento criado"));
  });

  it("outra recusa (horário ocupado) não pergunta: mostra o erro", async () => {
    mocks.respostasSemPacote = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    await preencher(false);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Horário em conflito com outro agendamento."),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
