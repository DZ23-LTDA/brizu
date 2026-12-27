import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";

/**
 * Tela de Profissionais: tirar o ÚLTIMO vínculo de um serviço (ou desativar quem o atende sozinho) o tira do
 * agendamento e da Sofia. A pessoa é avisada ANTES de gravar; se não deu para conferir, a pergunta é genérica
 * e a gravação nunca é feita calada.
 */
const mocks = vi.hoisted(() => ({
  valores: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  falhaLeitura: false,
  erroAoGravar: null as null | { message: string; code: string },
  situacao: null as null | {
    servicos: unknown[];
    profissionais: unknown[];
    vinculos: unknown[];
  },
  atualizacoes: [] as unknown[],
  criacoes: [] as unknown[],
  leituras: 0,
  ativacoes: [] as unknown[],
  recusaDaAtivacao: null as null | { code: string; message: string },
  ativo: true,
  sync: vi.fn(),
  foto: vi.fn(),
  preparo: Promise.resolve("QUJD"),
}));
const fixos = vi.hoisted(() => ({
  loja: { id: "loja-a", timezone: "America/Sao_Paulo" },
  contextos: [{ kind: "admin", shopId: "loja-a", role: "owner", key: "admin:loja-a" }],
}));
const ANA = {
  id: "p1",
  shop_id: "loja-a",
  name: "Ana",
  specialty: null,
  photo_url: null,
  commission_pct: 50,
  active: true,
  user_id: null,
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({
    options: opcoes,
  }),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: fixos.loja,
    shopId: fixos.loja.id,
    loading: false,
  }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: fixos.contextos, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/admin/professional-google-calendar", () => ({
  ProfessionalGoogleCalendar: () => null,
}));
vi.mock("@/lib/loja/professionals-core.functions", () => ({
  syncProfessionalServices: (...a: unknown[]) => mocks.sync(...a),
  salvarValoresProprios: (...a: unknown[]) => mocks.valores(...a),
}));
vi.mock("@/lib/loja/foto-do-profissional.functions", () => ({
  salvarFotoDoProfissional: (...a: unknown[]) => mocks.foto(...a),
}));
vi.mock("@/lib/conta/preparar-foto-de-perfil", () => ({
  prepararFotoDePerfil: () => mocks.preparo,
}));
vi.mock("@/lib/loja/acesso-do-profissional.functions", () => ({
  situacaoDoAcessoDoProfissional: () =>
    Promise.resolve({ estado: "sem-acesso", email: null, podeAgir: true }),
  convidarProfissional: vi.fn(),
  reenviarConviteDoProfissional: vi.fn(),
  revogarAcessoDoProfissional: vi.fn(),
}));
vi.mock("@/lib/loja/ler-vinculos-de-servicos", () => ({
  lerSituacaoDeVinculos: () =>
    mocks.falhaLeitura ? Promise.reject(new Error("rede")) : Promise.resolve(mocks.situacao),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      if (nome === "brizu_ativar_profissional") {
        mocks.ativacoes.push(args);
        return Promise.resolve({ data: null, error: mocks.recusaDaAtivacao });
      }
      if (nome === "list_professionals_admin") mocks.leituras++;
      return Promise.resolve({
        data: nome === "list_professionals_admin" ? [{ ...ANA, active: mocks.ativo }] : [],
        error: null,
      });
    },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "in"]) q[m] = () => q;
      q.update = (v: unknown) => {
        mocks.atualizacoes.push(v);
        return q;
      };
      q.insert = (v: unknown) => {
        mocks.criacoes.push(v);
        return q;
      };
      q.single = () =>
        Promise.resolve(
          mocks.erroAoGravar
            ? { data: null, error: mocks.erroAoGravar }
            : { data: { id: "p1" }, error: null },
        );
      const dados =
        tabela === "services"
          ? [
              {
                id: "a",
                name: "Corte",
                active: true,
                public_visible: true,
                price: 50,
                duration_minutes: 30,
                preco_tipo: "fixo",
              },
            ]
          : tabela === "professional_services"
            ? [{ service_id: "a", price: null, duration_minutes: null }]
            : [];
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: dados, error: null }).then(ok);
      return q;
    },
  },
}));

const Profissionais = (await import("@/routes/_authenticated/admin/profissionais")).Route.options
  .component as ComponentType;

beforeEach(() => {
  mocks.falhaLeitura = false;
  mocks.erroAoGravar = null;
  // Corte só é atendido pela Ana
  mocks.situacao = {
    servicos: [{ id: "a", name: "Corte", active: true, public_visible: true }],
    profissionais: [{ id: "p1", name: "Ana", active: true }],
    vinculos: [{ service_id: "a", professional_id: "p1" }],
  };
  mocks.atualizacoes = [];
  mocks.criacoes = [];
  mocks.leituras = 0;
  mocks.ativacoes = [];
  mocks.recusaDaAtivacao = null;
  mocks.ativo = true;
  fixos.contextos[0]!.role = "owner";
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  mocks.sync.mockReset().mockResolvedValue({ ok: true });
  mocks.foto.mockReset().mockResolvedValue({ ok: true });
  mocks.preparo = Promise.resolve("QUJD");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function abrir(cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={cliente}>
      <Profissionais />
    </QueryClientProvider>,
  );
}

async function abrirEdicaoEDesmarcar(cliente?: QueryClient) {
  abrir(cliente);
  fireEvent.click(await screen.findByRole("button", { name: "Editar Ana" }));
  const caixa = await screen.findByRole("checkbox", { name: /Corte/ });
  await waitFor(() => expect(caixa).toBeChecked());
  fireEvent.click(caixa);
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
}

/** a pergunta do ConfirmarAcao (no lugar do confirm() do navegador) */
const dialogo = () => screen.findByRole("alertdialog");
async function confirmarNoDialogo(rotulo: string) {
  fireEvent.click(within(await dialogo()).getByRole("button", { name: rotulo }));
}

describe("Profissionais: equipe que veio inativa do pré-cadastro", () => {
  it("explica como ativar só quando ninguém está ativo", async () => {
    mocks.ativo = false;
    abrir();
    expect(await screen.findByText("Ninguém está ativo para atender")).toBeInTheDocument();
    cleanup();
    mocks.ativo = true;
    abrir();
    await screen.findByRole("button", { name: "Editar Ana" });
    expect(screen.queryByText("Ninguém está ativo para atender")).toBeNull();
  });
});

describe("Profissionais: foto", () => {
  async function salvarComFoto(comFoto: boolean) {
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Editar Ana" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /Corte/ })).toBeChecked());
    if (comFoto) {
      fireEvent.change(screen.getByTestId("prof-foto-arquivo"), {
        target: { files: [new File(["x"], "ana.jpg")] },
      });
      await screen.findByAltText("Foto escolhida, ainda não salva");
    }
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  }

  it("sem mexer na foto, salvar não toca no que está gravado", async () => {
    await salvarComFoto(false);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(mocks.foto).not.toHaveBeenCalled();
    expect(mocks.atualizacoes[0]).not.toHaveProperty("photo_url");
  });

  it("não deixa salvar enquanto a foto é preparada: ela se perderia sem aviso", async () => {
    let pronta = (_: string) => {};
    mocks.preparo = new Promise((r) => (pronta = r));
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Editar Ana" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
    fireEvent.change(screen.getByTestId("prof-foto-arquivo"), {
      target: { files: [new File(["x"], "ana.jpg")] },
    });
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
    pronta("QUJD");
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
  });

  it("a foto escolhida vai pelo servidor, e a falha dela não esconde que o resto foi salvo", async () => {
    mocks.foto.mockRejectedValue(new Error("Muitas fotos em pouco tempo."));
    await salvarComFoto(true);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Profissional salvo, mas a foto não foi trocada. Muitas fotos em pouco tempo.",
      ),
    );
    expect(mocks.foto).toHaveBeenCalledWith({
      data: { shopId: "loja-a", professionalId: "p1", webpBase64: "QUJD" },
    });
    expect(toast.success).not.toHaveBeenCalled();
    // o resto já foi gravado: a lista é relida mesmo sem a foto (a primeira leitura é a da abertura)
    expect(mocks.leituras).toBeGreaterThan(1);
  });

  it("cadastro novo em que só a foto falha: salvar de novo não cria a pessoa duas vezes", async () => {
    mocks.foto.mockRejectedValueOnce(new Error("Tente de novo."));
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Novo" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Bia" } });
    fireEvent.change(screen.getByTestId("prof-foto-arquivo"), {
      target: { files: [new File(["x"], "bia.jpg")] },
    });
    await screen.findByAltText("Foto escolhida, ainda não salva");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(mocks.criacoes).toHaveLength(1);
    expect(mocks.foto).toHaveBeenCalledTimes(2);
  });
});

describe("Profissionais: tirar o último vínculo", () => {
  it("avisa que o serviço some do agendamento e, se a pessoa recusa, não grava nada", async () => {
    await abrirEdicaoEDesmarcar();
    const d = await dialogo();
    expect(d).toHaveTextContent("Corte fica sem ninguém para atender");
    expect(d).toHaveTextContent("agendamento online e da Sofia");
    fireEvent.click(within(d).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.atualizacoes).toHaveLength(0);
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("confirmando, grava (profissional e vínculos)", async () => {
    await abrirEdicaoEDesmarcar();
    await confirmarNoDialogo("Salvar mesmo assim");
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    expect(mocks.atualizacoes).toHaveLength(1);
    // só a diferença: nada a incluir, e remove só o Corte que a pessoa desmarcou (não troca o conjunto)
    const { data } = mocks.sync.mock.calls[0]![0] as {
      data: { serviceIds: string[]; removeServiceIds?: string[] };
    };
    expect(data.serviceIds).toEqual([]);
    expect(data.removeServiceIds).toEqual(["a"]);
  });

  it("gravou: refaz o aviso de serviço sem ninguém (vínculos e prontidão)", async () => {
    const cliente = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    await abrirEdicaoEDesmarcar(cliente);
    await confirmarNoDialogo("Salvar mesmo assim");
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const chaves = invalidar.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
      // uma vez ao gravar o profissional e OUTRA depois dos vínculos (a primeira vem antes deles)
      const dosVinculos = JSON.stringify(["servicos-sem-profissional", "loja-a"]);
      expect(chaves.filter((c) => c === dosVinculos).length).toBeGreaterThanOrEqual(2);
      expect(chaves).toContain(JSON.stringify(["shop-readiness", "loja-a"]));
    });
  });

  it("gravou o profissional mas os vínculos falharam: os avisos se refazem mesmo assim", async () => {
    mocks.sync.mockRejectedValue(new Error("rede"));
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    await abrirEdicaoEDesmarcar(cliente);
    await confirmarNoDialogo("Salvar mesmo assim");
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const chaves = invalidar.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
      expect(chaves).toContain(JSON.stringify(["servicos-sem-profissional", "loja-a"]));
    });
  });

  it("não deu para conferir: pergunta genérica, sem afirmar nada, e não grava calada", async () => {
    mocks.falhaLeitura = true;
    await abrirEdicaoEDesmarcar();
    expect(await dialogo()).toHaveTextContent(
      "Não foi possível conferir se algum serviço vai ficar sem ninguém",
    );
    expect(mocks.atualizacoes).toHaveLength(0);
  });

  it("outro profissional ativo atende o serviço: salva sem perguntar", async () => {
    mocks.situacao = {
      servicos: [{ id: "a", name: "Corte", active: true, public_visible: true }],
      profissionais: [
        { id: "p1", name: "Ana", active: true },
        { id: "p2", name: "Beto", active: true },
      ],
      vinculos: [
        { service_id: "a", professional_id: "p1" },
        { service_id: "a", professional_id: "p2" },
      ],
    };
    await abrirEdicaoEDesmarcar();
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("desativar quem atende sozinho: a confirmação do Desativar traz o aviso", async () => {
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desativar Ana" }));
    const d = await dialogo();
    expect(d).toHaveTextContent("Desativar Ana?");
    expect(d).toHaveTextContent("Corte fica sem ninguém para atender");
    fireEvent.click(within(d).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.atualizacoes).toHaveLength(0);
  });
});

describe("Tela de Profissionais: limite do plano", () => {
  async function salvar() {
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Editar Ana" }));
    const caixa = await screen.findByRole("checkbox", { name: /Corte/ });
    await waitFor(() => expect(caixa).toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  }

  it("a recusa do banco explica o limite na própria tela e leva aos planos", async () => {
    mocks.erroAoGravar = { message: "limite_de_profissionais", code: "23514" };
    await salvar();
    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Seu plano não permite mais um profissional ativo.");
    expect(within(aviso).getByRole("link", { name: "Ver planos" })).toHaveAttribute(
      "href",
      "/planos",
    );
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("outro erro não fala de plano", async () => {
    mocks.erroAoGravar = { message: "permission denied for table professionals", code: "42501" };
    await salvar();
    await waitFor(() => expect(mocks.atualizacoes).toHaveLength(1));
    expect(screen.queryByRole("link", { name: "Ver planos" })).toBeNull();
  });
});

describe("Profissionais: a gerente desativa e reativa, e só isso (R64, V10)", () => {
  beforeEach(() => {
    fixos.contextos[0]!.role = "manager";
  });

  it("não oferece cadastrar nem editar, e desativa pela função do banco", async () => {
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desativar Ana" }));
    expect(screen.queryByRole("button", { name: "Editar Ana" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Novo" })).toBeNull();
    await confirmarNoDialogo("Desativar profissional");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Profissional desativado"));
    expect(mocks.ativacoes).toEqual([
      { _shop_id: "loja-a", _professional_id: "p1", _ativo: false },
    ]);
    // a escrita direta da tabela, que a RLS barrava em silêncio, não é mais usada
    expect(mocks.atualizacoes).toHaveLength(0);
  });

  it("recusa do banco: o diálogo mostra o motivo e nada diz 'desativado'", async () => {
    mocks.recusaDaAtivacao = { code: "42501", message: "LOJA_SOMENTE_LEITURA" };
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desativar Ana" }));
    await confirmarNoDialogo("Desativar profissional");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "O plano precisa ser regularizado pela dona.",
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("reativa; no limite do plano, diz o que fazer", async () => {
    mocks.ativo = false;
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Reativar Ana" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Profissional reativado"));
    expect(mocks.ativacoes).toEqual([{ _shop_id: "loja-a", _professional_id: "p1", _ativo: true }]);

    vi.mocked(toast.success).mockClear();
    mocks.recusaDaAtivacao = { code: "P0001", message: "LIMITE_DE_PROFISSIONAIS" };
    fireEvent.click(await screen.findByRole("button", { name: "Reativar Ana" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/limite de profissionais/)),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("plano vencido: não reativa e diz por quê", async () => {
    mocks.ativo = false;
    mocks.recusaDaAtivacao = { code: "42501", message: "LOJA_SOMENTE_LEITURA" };
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Reativar Ana" }));
    // com esta frase exata, regularizar-nos-avisos põe o botão que leva aos planos
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(AVISO_CONTA_SO_LEITURA));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("Profissionais: preço e tempo próprios", () => {
  const editar = async (preco: string, duracao: string) => {
    mocks.valores.mockClear();
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Editar Ana" }));
    fireEvent.change(await screen.findByLabelText("Preço (R$)"), { target: { value: preco } });
    fireEvent.change(screen.getByLabelText("Duração (min)"), { target: { value: duracao } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  };

  it("grava só o que a pessoa mudou, e em branco fica o do serviço", async () => {
    await editar("90,00", "");
    await waitFor(() => expect(mocks.valores).toHaveBeenCalledTimes(1));
    expect(mocks.valores.mock.calls[0]![0]).toMatchObject({
      data: {
        professionalId: "p1",
        valores: [{ serviceId: "a", price: 90, duration_minutes: null }],
      },
    });
  });

  it("valor inválido não grava nada, nem o profissional", async () => {
    mocks.atualizacoes.length = 0;
    await editar("", "3");
    await new Promise((ok) => setTimeout(ok, 50));
    expect(mocks.valores).not.toHaveBeenCalled();
    expect(mocks.atualizacoes).toEqual([]);
  });
});
