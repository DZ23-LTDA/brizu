import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tela: null as null | (() => ReactNode),
  papel: "owner",
  equipe: [] as unknown[],
  falha: false,
  respostas: [] as unknown[],
  gravacoes: [] as Array<Record<string, unknown>>,
  erro: vi.fn(),
  ok: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: { component: () => ReactNode }) => {
    m.tela = o.component;
    return o;
  },
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "s1", timezone: "America/Sao_Paulo" } }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: "s1", role: m.papel }] }),
}));
vi.mock("sonner", () => ({ toast: { success: m.ok, error: m.erro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: async () => ({
          data: [1, 2, 3, 4, 5].map((weekday) => ({
            weekday,
            opens_at: "09:00:00",
            closes_at: "19:00:00",
            break_start: null,
            break_end: null,
            closed: false,
          })),
          error: null,
        }),
      }),
    }),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_horarios_dos_profissionais")
        return m.falha
          ? { data: null, error: { message: "caiu" } }
          : { data: m.equipe, error: null };
      if (nome === "brizu_dias_especiais")
        return {
          data: [
            { dia: "2027-12-24", versao: 1, abre: "09:00", fecha: "14:00", motivo: "véspera" },
          ],
          error: null,
        };
      m.gravacoes.push(args);
      return { data: m.respostas.shift() ?? { ok: true, versao: 9 }, error: null };
    },
  },
}));

await import("@/routes/_authenticated/admin/horarios-da-equipe");
const { MeuHorario } = await import("@/components/perfil/meu-horario");

const dias = [0, 1, 2, 3, 4, 5, 6].map((weekday) =>
  weekday === 1
    ? {
        weekday,
        trabalha: true,
        inicio: "13:00",
        fim: "19:00",
        pausa_inicio: null,
        pausa_fim: null,
      }
    : { weekday, trabalha: false, inicio: null, fim: null, pausa_inicio: null, pausa_fim: null },
);
const ANA = {
  professional_id: "ana",
  nome: "Ana",
  ativo: true,
  eu: false,
  proprio: false,
  versao: 0,
};
const BIA = {
  professional_id: "bia",
  nome: "Bia",
  ativo: true,
  eu: false,
  proprio: true,
  versao: 3,
  dias,
};

beforeEach(() => {
  m.papel = "owner";
  m.equipe = [ANA, BIA, { ...ANA, professional_id: "x", nome: "Saiu", ativo: false }];
  m.falha = false;
  m.respostas = [];
  m.gravacoes = [];
  m.erro.mockReset();
  m.ok.mockReset();
});
afterEach(cleanup);

const abrir = async () => {
  const Tela = m.tela!;
  render(<Tela />);
  await screen.findByRole("heading", { level: 1, name: "Horário da equipe" });
};
const chave = (nome: string) =>
  screen.findByRole("switch", { name: `${nome}: usa o horário do estabelecimento` });
const clicar = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("Horário da equipe", () => {
  it.each(["owner", "admin", "manager"])(
    "%s: quem segue o estabelecimento vem ligado",
    async (p) => {
      m.papel = p;
      await abrir();
      expect(await chave("Ana")).toBeChecked();
      expect(await chave("Bia")).not.toBeChecked();
      expect(screen.queryByText("Saiu")).not.toBeInTheDocument();
      expect(screen.queryByText("Dias com horário especial")).not.toBeInTheDocument();
    },
  );

  it("a recepção vê os horários e não tem o que mudar", async () => {
    m.papel = "reception";
    await abrir();
    expect(await screen.findByText("13:00 às 19:00")).toBeInTheDocument();
    expect(screen.getByText("Usa o horário do estabelecimento.")).toBeInTheDocument();
    // ela não abre Funcionamento: a data com horário especial aparece aqui, só para ler
    expect(await screen.findByText("09:00 às 14:00")).toBeInTheDocument();
    expect(screen.queryByLabelText("Data")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("desligar começa do horário do estabelecimento, leva o foco ao editor e grava os sete dias", async () => {
    await abrir();
    fireEvent.click(await chave("Ana"));
    const editor = screen.getByRole("group", { name: "Horário de Ana" });
    expect(editor).toHaveFocus();
    expect(within(editor).getByLabelText("Início de Segunda")).toHaveValue("09:00");
    fireEvent.change(within(editor).getByLabelText("Início de Segunda"), {
      target: { value: "13:00" },
    });
    clicar("Salvar");
    await waitFor(() => expect(m.ok).toHaveBeenCalledWith("Horário de Ana salvo."));
    expect(m.gravacoes[0]).toMatchObject({ _professional_id: "ana", _versao: 0 });
    const enviados = m.gravacoes[0]!._dias as Array<Record<string, unknown>>;
    expect(enviados).toHaveLength(7);
    expect(enviados[0]).toEqual({ weekday: 1, trabalha: true, inicio: "13:00", fim: "19:00" });
    expect(enviados[6]).toEqual({ weekday: 0, trabalha: false });
  });

  it("ligar de novo volta ao do estabelecimento, só depois de salvar", async () => {
    await abrir();
    fireEvent.click(await chave("Bia"));
    expect(m.gravacoes).toHaveLength(0);
    clicar("Salvar");
    await waitFor(() => expect(m.gravacoes).toHaveLength(1));
    expect(m.gravacoes[0]).toMatchObject({ _professional_id: "bia", _dias: null, _versao: 3 });
  });

  it("de trás para frente não salva; além do funcionamento avisa e salva", async () => {
    await abrir();
    await chave("Bia");
    clicar("Alterar o horário de Bia");
    const fim = screen.getByLabelText("Fim de Segunda");
    fireEvent.change(fim, { target: { value: "08:00" } });
    expect(screen.getByRole("alert")).toHaveTextContent("O fim vem antes do início");
    expect(fim).toHaveAccessibleDescription(/O fim vem antes do início/);
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
    fireEvent.change(fim, { target: { value: "21:00" } });
    expect(fim).toHaveAccessibleDescription(/abre das 09:00 às 19:00/);
    expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled();
  });

  it("diz quantos e quais ficam de fora antes de gravar, e confirma com a lista vista", async () => {
    m.respostas = [
      {
        ok: false,
        code: "FICAM_DE_FORA",
        conferencia: "abc",
        total: 1,
        atendimentos: [
          {
            id: "a1",
            starts_at: "2027-01-04T13:00:00Z",
            cliente: "Caio",
            servico: "Corte",
            profissional: "Ana",
          },
        ],
      },
    ];
    await abrir();
    fireEvent.click(await chave("Ana"));
    clicar("Salvar");
    const aviso = await screen.findByText(
      "1 atendimento fica fora do novo horário. Nenhum será cancelado.",
    );
    expect(aviso.closest("[role=alert]")).toHaveTextContent("Caio, Corte com Ana");
    clicar("Salvar mesmo assim");
    await waitFor(() => expect(m.gravacoes).toHaveLength(2));
    expect(m.gravacoes[1]).toMatchObject({ _vistos: "abc" });
  });

  it("a recusa do banco aparece com o dia; a de outra tela recarrega", async () => {
    m.respostas = [
      { ok: false, code: "INTERVALO_FORA", weekday: 1 },
      { ok: false, code: "MUDOU" },
    ];
    await abrir();
    fireEvent.click(await chave("Ana"));
    clicar("Salvar");
    expect(await screen.findByRole("alert")).toHaveTextContent("Segunda: O intervalo precisa");
    clicar("Salvar");
    await waitFor(() => expect(m.erro).toHaveBeenCalledWith(expect.stringContaining("outra tela")));
  });

  it("cancelar devolve o que estava e o foco", async () => {
    await abrir();
    fireEvent.click(await chave("Ana"));
    clicar("Cancelar");
    expect(await chave("Ana")).toBeChecked();
    expect(await chave("Ana")).toHaveFocus();
    expect(m.gravacoes).toHaveLength(0);
  });

  it("erro tem Tentar de novo, e equipe vazia leva ao cadastro", async () => {
    m.falha = true;
    await abrir();
    expect(
      await screen.findByText("Não foi possível carregar o horário da equipe."),
    ).toBeInTheDocument();
    m.falha = false;
    m.equipe = [];
    fireEvent.click(screen.getByRole("button", { name: /Tentar de novo/ }));
    expect(await screen.findByText("Cadastrar profissional")).toBeInTheDocument();
  });
});

describe("Meu horário, no perfil de quem atende", () => {
  it("mostra o próprio, só para ler, mesmo para a dona que recebe a equipe toda", async () => {
    m.equipe = [ANA, { ...BIA, eu: true }];
    render(<MeuHorario shopId="s1" />);
    expect(await screen.findByText("13:00 às 19:00")).toBeInTheDocument();
    expect(screen.getAllByText("Não trabalha")).toHaveLength(6);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("sem horário próprio mostra o do estabelecimento", async () => {
    m.equipe = [{ ...ANA, eu: true }];
    render(<MeuHorario shopId="s1" />);
    expect(await screen.findByText(/Você atende no horário do estabelecimento/)).toBeVisible();
    expect(screen.getAllByText("09:00 às 19:00")).toHaveLength(5);
  });
});
