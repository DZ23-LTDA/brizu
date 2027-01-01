import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Excluir minha conta: o que continua valendo, o pedido aberto e a desistência. */
const m = vi.hoisted(() => ({
  email: "pessoa@exemplo.com.br",
  pendente: false,
  horarios: {
    rows: [] as object[],
    loading: false,
    erro: false,
    semNomeDaLoja: false,
    semEndereco: false,
    recarregar: vi.fn(),
  },
  pacotes: [] as object[],
  contas: [] as object[],
  desistir: vi.fn(),
  numero: undefined as "a_confirmar" | "aparelho_desconhecido" | undefined,
  consultas: [] as unknown[],
  confirmado: null as string | null,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => o,
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/components/conta/acessos-do-suporte", () => ({ AcessosDoSuporte: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const usuario = { id: "u1" };
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: Object.assign(usuario, { email: m.email, email_confirmed_at: m.confirmado }),
  }),
}));
vi.mock("@/hooks/use-proximos-agendamentos", () => ({
  useProximosAgendamentos: () => m.horarios,
}));
vi.mock("@/components/app/appointment-actions", () => ({
  AppointmentActions: () => <button type="button">Cancelar horário</button>,
}));
vi.mock("@/lib/cliente/ids-de-cliente-do-usuario", () => ({
  idsDeClienteDoUsuario: async () => ({ ids: ["c1"], erro: false }),
}));
const listar = async () => m.pacotes;
vi.mock("@/lib/financeiro/packages.functions", () => ({ listMyPackages: () => listar() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ in: async () => ({ data: m.contas, error: null }) }) }),
  },
}));
vi.mock("@/lib/plataforma/exclusao-de-conta.functions", () => {
  const consultar = async (pedido: unknown) => {
    m.consultas.push(pedido);
    return { pendente: m.pendente, numero: m.numero };
  };
  return {
    excluirMinhaConta: vi.fn(),
    meuPedidoDeExclusao: consultar,
    desistirDaExclusao: m.desistir,
  };
});

const { Route } = await import("@/routes/_authenticated/conta.excluir");
const Tela = (Route as unknown as { component: () => React.ReactElement }).component;

describe("Excluir minha conta", () => {
  beforeEach(() => {
    m.email = "pessoa@exemplo.com.br";
    m.confirmado = "2026-01-01T00:00:00Z";
    m.pendente = false;
    m.numero = undefined;
    m.consultas = [];
    m.horarios.rows = [];
    m.horarios.erro = false;
    m.pacotes = [];
    m.contas = [];
    m.desistir.mockReset().mockResolvedValue({ desistiu: true });
  });
  afterEach(cleanup);

  it("com horário, pacote e pontos: diz que não cancela e oferece cancelar antes", async () => {
    m.horarios.rows = [
      {
        id: "a1",
        starts_at: "2099-01-02T16:00:00Z",
        fuso: "America/Sao_Paulo",
        price: 50,
        service: { name: "Corte" },
        professional: null,
        shop: { name: "Estúdio Dois" },
      },
    ];
    m.pacotes = [{ status: "active", total_sessoes: 5, sessoes_usadas: 2, vence_em: null }];
    m.contas = [{ points: 10, cashback_cents: 0 }];
    render(<Tela />);
    expect(await screen.findByText(/Você tem 1 horário marcado/)).toBeTruthy();
    expect(screen.getByText("não cancela")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar horário" })).toBeTruthy();
    expect(await screen.findByText(/\b3 sessões de pacote, 10 pontos/)).toBeTruthy();
  });

  it("pacote cancelado ou vencido não entra nas sessões que a pessoa perde", async () => {
    m.pacotes = [
      { status: "active", total_sessoes: 5, sessoes_usadas: 2, vence_em: null },
      { status: "canceled", total_sessoes: 10, sessoes_usadas: 0, vence_em: null },
      { status: "active", total_sessoes: 10, sessoes_usadas: 0, vence_em: "2020-01-01" },
    ];
    render(<Tela />);
    expect(await screen.findByText(/\b3 sessões de pacote/)).toBeTruthy();
  });

  it("falha ao ler os horários avisa e não impede excluir", async () => {
    m.horarios.erro = true;
    render(<Tela />);
    expect(await screen.findByText(/seus horários marcados/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Para confirmar/), { target: { value: "EXCLUIR" } });
    const excluir = screen.getByRole("button", { name: "Excluir minha conta" });
    expect((excluir as HTMLButtonElement).disabled).toBe(false);
  });

  it("pedido já aberto: mostra o pedido e a desistência volta à tela inicial", async () => {
    m.pendente = true;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Desistir da exclusão" }));
    expect(await screen.findByRole("heading", { name: "Excluir minha conta" })).toBeTruthy();
    expect(m.desistir).toHaveBeenCalledTimes(1);
  });

  it("a dona no aparelho confirmado vê e cancela, mandando o segredo do navegador", async () => {
    m.pendente = true;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Desistir da exclusão" }));
    await screen.findByRole("heading", { name: "Excluir minha conta" });
    const comSegredo = { data: { aparelho: expect.stringMatching(/^[0-9a-f]{64}$/) } };
    expect(m.consultas).toEqual([comSegredo]);
    expect(m.desistir).toHaveBeenCalledWith(comSegredo);
  });

  it.each([
    ["a_confirmar", /este aparelho precisa ser confirmado/],
    ["aparelho_desconhecido", /não guarda os dados do Brizu/],
  ] as const)(
    "aparelho que não basta (%s): diz o que fazer e não oferece cancelar",
    async (numero, aviso) => {
      m.numero = numero;
      render(<Tela />);
      expect(await screen.findByText(aviso)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Desistir da exclusão" })).toBeNull();
    },
  );

  it("o aparelho deixou de bastar na hora de cancelar: nada é cancelado e a tela explica", async () => {
    m.pendente = true;
    m.desistir.mockResolvedValue({ desistiu: false, numero: "a_confirmar" });
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Desistir da exclusão" }));
    expect(await screen.findByText(/este aparelho precisa ser confirmado/)).toBeTruthy();
  });

  it("conta sem e-mail: a tela é a confirmação", async () => {
    m.pendente = true;
    m.email = "wa_5561900000000@dz23.local";
    render(<Tela />);
    expect(await screen.findByText(/esta tela é a confirmação do pedido/)).toBeTruthy();
  });

  it("só promete o aviso por e-mail a quem tem endereço confirmado", async () => {
    m.pendente = true;
    render(<Tela />);
    expect(await screen.findByText(/Mandamos um aviso por e-mail/)).toBeTruthy();
    cleanup();
    m.confirmado = null;
    render(<Tela />);
    expect(await screen.findByText(/não tem e-mail confirmado/)).toBeTruthy();
    expect(screen.queryByText(/Mandamos um aviso por e-mail/)).toBeNull();
  });
});
