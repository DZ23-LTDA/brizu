import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tela de Profissionais: tirar o ÚLTIMO vínculo de um serviço (ou desativar quem o atende sozinho) o tira do
 * agendamento e da Sofia. A pessoa é avisada ANTES de gravar; se não deu para conferir, a pergunta é genérica
 * e a gravação nunca é feita calada.
 */
const mocks = vi.hoisted(() => ({
  falhaLeitura: false,
  situacao: null as null | {
    servicos: unknown[];
    profissionais: unknown[];
    vinculos: unknown[];
  },
  atualizacoes: [] as unknown[],
  sync: vi.fn(),
}));
const fixos = vi.hoisted(() => ({
  loja: { id: "loja-a" },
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
    rpc: (nome: string) =>
      Promise.resolve({
        data: nome === "list_professionals_admin" ? [ANA] : [],
        error: null,
      }),
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "in"]) q[m] = () => q;
      q.update = (v: unknown) => {
        mocks.atualizacoes.push(v);
        return q;
      };
      q.single = () => Promise.resolve({ data: { id: "p1" }, error: null });
      const dados =
        tabela === "services"
          ? [{ id: "a", name: "Corte", active: true, public_visible: true }]
          : tabela === "professional_services"
            ? [{ service_id: "a" }]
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
  // Corte só é atendido pela Ana
  mocks.situacao = {
    servicos: [{ id: "a", name: "Corte", active: true, public_visible: true }],
    profissionais: [{ id: "p1", name: "Ana", active: true }],
    vinculos: [{ service_id: "a", professional_id: "p1" }],
  };
  mocks.atualizacoes = [];
  mocks.sync.mockReset().mockResolvedValue({ ok: true });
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

describe("Profissionais: tirar o último vínculo", () => {
  it("avisa que o serviço some do agendamento e, se a pessoa recusa, não grava nada", async () => {
    const confirmar = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmar);
    await abrirEdicaoEDesmarcar();
    await waitFor(() => expect(confirmar).toHaveBeenCalledTimes(1));
    const texto = (confirmar.mock.calls[0] as unknown as [string])[0];
    expect(texto).toContain("Corte fica sem ninguém para atender");
    expect(texto).toContain("agendamento online e da Sofia");
    expect(mocks.atualizacoes).toHaveLength(0);
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("confirmando, grava (profissional e vínculos)", async () => {
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    await abrirEdicaoEDesmarcar();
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
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const cliente = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    await abrirEdicaoEDesmarcar(cliente);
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
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    mocks.sync.mockRejectedValue(new Error("rede"));
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    await abrirEdicaoEDesmarcar(cliente);
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const chaves = invalidar.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
      expect(chaves).toContain(JSON.stringify(["servicos-sem-profissional", "loja-a"]));
    });
  });

  it("não deu para conferir: pergunta genérica, sem afirmar nada, e não grava calada", async () => {
    mocks.falhaLeitura = true;
    const confirmar = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmar);
    await abrirEdicaoEDesmarcar();
    await waitFor(() => expect(confirmar).toHaveBeenCalledTimes(1));
    expect((confirmar.mock.calls[0] as unknown as [string])[0]).toContain(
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
    const confirmar = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmar);
    await abrirEdicaoEDesmarcar();
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("desativar quem atende sozinho: a confirmação do Desativar traz o aviso", async () => {
    const confirmar = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmar);
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Desativar Ana" }));
    await waitFor(() => expect(confirmar).toHaveBeenCalledTimes(1));
    const texto = (confirmar.mock.calls[0] as unknown as [string])[0];
    expect(texto).toContain("Desativar este profissional?");
    expect(texto).toContain("Corte fica sem ninguém para atender");
    expect(mocks.atualizacoes).toHaveLength(0);
  });
});
