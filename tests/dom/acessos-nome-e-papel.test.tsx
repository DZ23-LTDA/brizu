import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tela de Acessos: cada membro aparece com nome e contato de verdade e o papel em português; a remoção
 * pergunta POR QUEM. O nome vem do servidor (profiles é leitura própria); sem leitura, a tela diz por que
 * não mostra nome em vez de "(sem nome)".
 */
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  ler: vi.fn(),
  criadoEm: "2026-12-01T12:00:00Z",
  convidar: vi.fn(),
  lerConvites: vi.fn(),
  cancelar: vi.fn(),
  exclusoes: [] as Array<Record<string, unknown>>,
  linhasApagadas: [{ id: "m1" }] as unknown[],
  erroAoApagar: null as unknown,
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  // a mesma loja em todo render (objeto novo a cada render refaria o carregamento sem parar)
  shop: { id: "shop-a", timezone: "America/Sao_Paulo" },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: string) =>
    ({
      contatos: mocks.ler,
      convidar: mocks.convidar,
      convites: mocks.lerConvites,
      cancelar: mocks.cancelar,
    })[fn],
}));
vi.mock("@/lib/loja/shop-access.functions", () => ({
  inviteShopMember: "convidar",
  convitesDaEquipe: "convites",
  cancelarConvite: "cancelar",
}));
vi.mock("@/components/admin/historico-da-equipe", () => ({ HistoricoDaEquipe: () => null }));
vi.mock("@/lib/loja/membros-da-loja.functions", () => ({ contatosDosMembros: "contatos" }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const consulta: Record<string, unknown> = {};
      consulta.select = () => consulta;
      consulta.eq = () => consulta;
      consulta.order = () =>
        Promise.resolve({
          data: [
            { id: "m1", user_id: "u1", role: "reception", created_at: mocks.criadoEm },
            { id: "m2", user_id: "u2", role: "professional", created_at: "2026-12-02T12:00:00Z" },
          ],
          error: null,
        });
      consulta.delete = () => {
        const exclusao = {
          eq: () => exclusao,
          select: () => exclusao,
          then: (ok: (v: unknown) => unknown) => {
            mocks.exclusoes.push({ apagou: true });
            return Promise.resolve({
              data: mocks.linhasApagadas,
              error: mocks.erroAoApagar,
            }).then(ok);
          },
        };
        return exclusao;
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/acessos");

/** a pergunta do ConfirmarAcao (no lugar do confirm() do navegador) */
const dialogo = () => screen.findByRole("alertdialog");

beforeEach(() => {
  mocks.exclusoes = [];
  mocks.linhasApagadas = [{ id: "m1" }];
  mocks.erroAoApagar = null;
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
  mocks.convidar.mockReset().mockResolvedValue({ status: "invited" });
  mocks.cancelar.mockReset().mockResolvedValue({ cancelado: true });
  mocks.lerConvites.mockReset().mockResolvedValue([]);
  mocks.ler.mockReset().mockResolvedValue({
    pessoas: {
      u1: { nome: "Ana Souza", email: "ana@loja.com", telefone: null },
      u2: { nome: null, email: "beto.lima@gmail.com", telefone: null },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Acessos: nome, contato e papel", () => {
  it("mostra nome e e-mail reais e o papel em português", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("Ana Souza")).toBeInTheDocument();
    expect(screen.getByText("ana@loja.com")).toBeInTheDocument();
    const itens = screen.getAllByRole("listitem");
    expect(itens[0]).toHaveTextContent("Recepção");
    expect(itens[1]).toHaveTextContent("Profissional");
    expect(screen.queryByText("reception")).toBeNull();
    expect(screen.queryByText("(sem nome)")).toBeNull();
  });

  it("sem nome no cadastro: e-mail mascarado e o motivo dito", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("b***@g***.com")).toBeInTheDocument();
    expect(screen.getByText(/Nome não informado/)).toBeInTheDocument();
    expect(screen.queryByText("beto.lima@gmail.com")).toBeNull();
  });

  it("o servidor recusa a leitura: diz que só quem administra vê, sem inventar nome", async () => {
    mocks.ler.mockResolvedValue({ permitido: false, pessoas: {} });
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findAllByText("Pessoa sem nome visível")).length).toBe(2);
    expect(screen.getAllByText(/Só quem administra/).length).toBe(2);
  });

  it("o servidor leu a equipe mas não conseguiu ler esta pessoa: diz que falhou, não que falta permissão", async () => {
    mocks.ler.mockResolvedValue({ permitido: true, pessoas: {} });
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findAllByText(/Não foi possível carregar o nome/)).length).toBe(2);
    expect(screen.queryByText(/Só quem administra/)).toBeNull();
  });

  it("sem nome lido, a confirmação de remover diz que não dá para identificar a pessoa", async () => {
    mocks.ler.mockResolvedValue({ permitido: true, pessoas: {} });
    const Tela = mocks.componente!;
    render(<Tela />);
    const botoes = await screen.findAllByRole("button", {
      name: "Remover o acesso de Pessoa sem nome visível",
    });
    fireEvent.click(botoes[0]!);
    expect(await dialogo()).toHaveTextContent("Não foi possível identificar esta pessoa");
    expect(mocks.exclusoes).toHaveLength(0);
  });

  it("conta achada mas sem nome, e-mail nem telefone: a confirmação também diz que não dá para identificar", async () => {
    mocks.ler.mockResolvedValue({
      permitido: true,
      pessoas: {
        u1: { nome: null, email: null, telefone: null },
        u2: { nome: null, email: null, telefone: null },
      },
    });
    const Tela = mocks.componente!;
    render(<Tela />);
    const botoes = await screen.findAllByRole("button", { name: /Remover o acesso de/ });
    fireEvent.click(botoes[0]!);
    expect(await dialogo()).toHaveTextContent("Não foi possível identificar esta pessoa");
  });

  it("falha de rede na leitura não diz que falta permissão", async () => {
    mocks.ler.mockRejectedValue(new Error("Failed to fetch"));
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findAllByText(/Não foi possível carregar o nome/)).length).toBe(2);
    expect(screen.queryByText(/Só quem administra/)).toBeNull();
  });

  it("remover sem efeito no banco (zero linhas) não vira 'Acesso removido': o erro fica na pergunta", async () => {
    mocks.linhasApagadas = [];
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Remover o acesso de Ana Souza" }));
    fireEvent.click(within(await dialogo()).getByRole("button", { name: "Remover acesso" }));
    expect(await within(await dialogo()).findByText(/Nada foi removido/)).toBeInTheDocument();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("sem o registro na auditoria, ninguém sai, e a dona lê que nada mudou", async () => {
    const message = "Não foi possível registrar a mudança na equipe. Nada mudou. Tente de novo.";
    mocks.erroAoApagar = { code: "P0001", details: "23514", message };
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Remover o acesso de Ana Souza" }));
    fireEvent.click(within(await dialogo()).getByRole("button", { name: "Remover acesso" }));
    expect(await within(await dialogo()).findByText(message)).toBeInTheDocument();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("remover pergunta por QUEM, com o papel; cancelar não apaga nada", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Remover o acesso de Ana Souza" }));
    const d = await dialogo();
    expect(d).toHaveTextContent("Ana Souza");
    expect(d).toHaveTextContent("Recepção");
    fireEvent.click(within(d).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.exclusoes).toHaveLength(0);
  });

  it("confirmar remove e fecha a pergunta", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Remover o acesso de Ana Souza" }));
    fireEvent.click(within(await dialogo()).getByRole("button", { name: "Remover acesso" }));
    await waitFor(() => expect(mocks.exclusoes).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.toast.success).toHaveBeenCalled();
  });

  it("o dia em que a pessoa entrou é o da loja", async () => {
    // 03:30 UTC de 02/12 ainda é 01/12 em Manaus
    mocks.criadoEm = "2026-12-02T03:30:00Z";
    mocks.shop = { id: "shop-a", timezone: "America/Manaus" };
    try {
      const Tela = mocks.componente!;
      render(<Tela />);
      expect(await screen.findByText("Adicionado em 01/12/2026")).toBeInTheDocument();
    } finally {
      mocks.criadoEm = "2026-12-01T12:00:00Z";
      mocks.shop = { id: "shop-a", timezone: "America/Sao_Paulo" };
    }
  });
});

describe("Acessos: convites pendentes", () => {
  const pendente = {
    id: "c1",
    email: "nova@pessoa.com",
    papel: "reception",
    expira_em: "2099-01-05T12:00:00Z",
  };

  it("convidar diz que a pessoa entra quando aceitar, e nunca que o acesso já foi dado", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByText("Ana Souza");
    fireEvent.change(screen.getByLabelText("E-mail da pessoa"), {
      target: { value: "nova@pessoa.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        "Convite enviado. A pessoa entra na equipe quando aceitar.",
      ),
    );
    expect(document.body).not.toHaveTextContent(/concedido na hora/);
  });

  it("reenvio cujo e-mail não saiu: diz que o convite anterior vale e não perde o endereço digitado", async () => {
    mocks.convidar.mockResolvedValue({ status: "previous_kept" });
    mocks.lerConvites.mockResolvedValue([pendente]);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByText("nova@pessoa.com");
    const campo = screen.getByLabelText("E-mail da pessoa");
    fireEvent.change(campo, { target: { value: "nova@pessoa.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "O e-mail não saiu. O convite enviado antes continua valendo.",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(campo).toHaveValue("nova@pessoa.com");
    expect(screen.getByText("nova@pessoa.com")).toBeInTheDocument();
  });

  it("estabelecimento suspenso: diz o motivo, e não que a pessoa já tem acesso", async () => {
    mocks.convidar.mockResolvedValue({ status: "suspended" });
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByText("Ana Souza");
    fireEvent.change(screen.getByLabelText("E-mail da pessoa"), {
      target: { value: "nova@pessoa.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "Este estabelecimento está suspenso pelo Brizu",
      ),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("mostra só o e-mail digitado, a função e o prazo; vencido é dito", async () => {
    mocks.lerConvites.mockResolvedValue([
      pendente,
      { ...pendente, id: "c2", email: "velha@pessoa.com", expira_em: "2026-01-01T12:00:00Z" },
    ]);
    const Tela = mocks.componente!;
    render(<Tela />);
    const nova = (await screen.findByText("nova@pessoa.com")).closest("li")!;
    expect(nova).toHaveTextContent("Vale até 05/01/2099");
    expect(nova).toHaveTextContent("Recepção");
    expect(screen.getByText("velha@pessoa.com").closest("li")).toHaveTextContent("Venceu");
  });

  it("cancelar pergunta antes; aceito nesse meio-tempo não vira 'cancelado'", async () => {
    mocks.lerConvites.mockResolvedValue([pendente]);
    const Tela = mocks.componente!;
    render(<Tela />);
    const abrir = { name: "Cancelar o convite de nova@pessoa.com" };
    fireEvent.click(await screen.findByRole("button", abrir));
    expect(mocks.cancelar).not.toHaveBeenCalled();
    mocks.cancelar.mockResolvedValue({ cancelado: false });
    fireEvent.click(within(await dialogo()).getByRole("button", { name: "Cancelar convite" }));
    expect(await within(await dialogo()).findByText(/não está mais pendente/)).toBeInTheDocument();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.cancelar).toHaveBeenCalledWith({ data: { shopId: "shop-a", conviteId: "c1" } });
  });

  it("leitura que falha: diz que não carregou, nunca que não há convites", async () => {
    mocks.lerConvites.mockRejectedValue(new Error("rede"));
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByRole("alert")).toHaveTextContent("convites pendentes");
    expect(screen.getByText("Ana Souza")).toBeInTheDocument();
  });
});
