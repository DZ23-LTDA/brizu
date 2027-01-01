import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Item 1.191: quem cria, importa ou resgata um estabelecimento escolhe o ramo, e a dona confirma o que outra pessoa
 * marcou. Sem ramo, nenhuma destas telas envia nada.
 */
const m = vi.hoisted(() => ({
  telas: {} as Record<string, unknown>,
  navegar: vi.fn(),
  criar: vi.fn(),
  resgatar: vi.fn(),
  previa: vi.fn(),
  importar: vi.fn(),
  importarAppBarber: vi.fn(),
  papel: "owner",
  loja: { ramos: ["barbearia"], ramos_a_confirmar: true } as Record<string, unknown>,
  gravar: vi.fn(),
  gravadas: [{ id: "loja-1" }] as unknown[],
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: (rota: string) => (opcoes: { component: unknown }) => {
    m.telas[rota] = opcoes.component;
    return { ...opcoes, useParams: () => ({ token: "convite-de-prova" }) };
  },
  useNavigate: () => m.navegar,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-ops.functions", () => ({
  platformCreateShopWizard: m.criar,
  dadosDaCriacaoDeLoja: (d: unknown) => d,
}));
vi.mock("@/lib/plataforma/pre-registration.server", () => ({ claimPreRegistration: m.resgatar }));
vi.mock("@/lib/loja/marketplace-import.functions", () => ({
  previewMarketplaceImport: m.previa,
  runMarketplaceImport: m.importar,
  runAppBarberImport: m.importarAppBarber,
  finalizeAppBarberImport: vi.fn(),
  listMarketplaceImports: async () => ({ imports: [] }),
  listClaimableShops: async () => ({ shops: [] }),
  rollbackMarketplaceImport: vi.fn(),
  generateClaimInviteForShop: vi.fn(),
  revokeClaimInviteForShop: vi.fn(),
  bulkGenerateClaimInvites: vi.fn(),
  generateClaimInvitesForImport: vi.fn(),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: "loja-1", role: m.papel }] }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1" } } }, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({ single: async () => ({ data: { ...m.loja }, error: null }) }),
      }),
      update: (v: unknown) => ({
        eq: () => ({
          eq: (coluna: string, valor: unknown) => ({
            filter: (lista: string, _operador: string, literal: string) => ({
              select: async () => {
                m.gravar(v);
                const igual =
                  m.loja[coluna] === valor &&
                  `{${(m.loja[lista] as string[]).join(",")}}` === literal;
                const gravadas = igual ? m.gravadas : [];
                if (gravadas.length) Object.assign(m.loja, v, { ramos_a_confirmar: false });
                return { data: gravadas, error: null };
              },
            }),
          }),
        }),
      }),
    }),
  },
}));

await import("@/routes/ativar.$token");
await import("@/routes/_authenticated/platform.create-shop");
await import("@/routes/_authenticated/platform.imports");
const { ConfirmarRamo } = await import("@/components/admin/confirmar-ramo");
const { toast } = await import("sonner");

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

function montar(filho: React.ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}
const abrir = (rota: string) => {
  const Tela = m.telas[rota] as ComponentType;
  return montar(<Tela />);
};
const marcar = (id: string) =>
  fireEvent.click(document.querySelector(`input[name="ramo"][value="${id}"]`)!);
const botao = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  m.papel = "owner";
  m.loja = { ramos: ["barbearia"], ramos_a_confirmar: true };
  m.gravadas = [{ id: "loja-1" }];
});

describe("resgate do pré-cadastro (/ativar)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        business: { name: "Estúdio Prova", city: "Recife", services: [], professionals: [] },
        expires_at: "2099-01-01T00:00:00Z",
      }),
    }));
  });

  it("sem ramo não envia e diz o que falta; com tattoo, manda tattoo", async () => {
    m.resgatar.mockResolvedValue({ ok: true, shop_id: "loja-1" });
    abrir("/ativar/$token");
    fireEvent.click(await screen.findByRole("button", { name: "Reivindicar meu negócio" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Marque ao menos um ramo de atividade.",
    );
    expect(m.resgatar).not.toHaveBeenCalled();
    marcar("tattoo");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(botao("Reivindicar meu negócio"));
    await waitFor(() =>
      expect(m.resgatar).toHaveBeenCalledWith({
        data: { token: "convite-de-prova", ramos: ["tattoo"] },
      }),
    );
    expect(m.navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" });
  });

  it("o banco pediu o ramo: a tela continua aberta, porque o convite não foi gasto", async () => {
    m.resgatar.mockResolvedValue({ ok: false, error: "ramo_required" });
    abrir("/ativar/$token");
    await screen.findByText("Qual é o ramo do negócio?");
    marcar("tattoo");
    fireEvent.click(botao("Reivindicar meu negócio"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Convite indisponível")).toBeNull();
    expect(botao("Reivindicar meu negócio")).toBeEnabled();
  });
});

describe("criação pela plataforma", () => {
  it("não passa do primeiro passo sem ramo; a revisão mostra o ramo e o envio leva", async () => {
    m.criar.mockResolvedValue({ ok: true });
    abrir("/_authenticated/platform/create-shop");
    fireEvent.change(screen.getByLabelText("Nome da empresa *"), { target: { value: "Prova" } });
    expect(botao("Próximo")).toBeDisabled();
    marcar("tattoo");
    marcar("salao");
    fireEvent.click(botao("Próximo"));
    fireEvent.change(screen.getByLabelText("Nome do proprietário *"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("Email *"), { target: { value: "ana@teste.invalid" } });
    for (let i = 0; i < 3; i++) fireEvent.click(botao("Próximo"));
    expect(screen.getByText(/Tattoo e piercing · Salão/)).toBeTruthy();
    fireEvent.click(botao("Concluir"));
    await waitFor(() => expect(m.criar).toHaveBeenCalled());
    expect(m.criar.mock.calls[0]![0].data.ramos).toEqual(["tattoo", "salao"]);
  });
});

describe("importações", () => {
  const enviar = (csv: string) => {
    abrir("/_authenticated/platform/imports");
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File([csv], "prova.csv", { type: "text/csv" })] },
    });
  };

  it("arquivo sem coluna de ramo: só importa depois que o ramo do lote é escolhido", async () => {
    m.previa.mockResolvedValue({ total: 1, valid: 1, invalid: 0, duplicates: 0, sample: [] });
    m.importar.mockResolvedValue({ created: 1, ignored: 0, errors: 0 });
    enviar("nome,cidade\nProva,Recife\n");
    fireEvent.click(await screen.findByRole("button", { name: /Gerar Preview/ }));
    const importar = await screen.findByRole("button", { name: "Importar 1 estabelecimentos" });
    expect(importar).toBeDisabled();
    marcar("tattoo");
    fireEvent.click(importar);
    await waitFor(() => expect(m.importar).toHaveBeenCalled());
    expect(m.importar.mock.calls[0]![0].data.ramos).toEqual(["tattoo"]);
  });

  it("arquivo com coluna de ramo: vale o de cada linha, e a tela não pergunta o do lote", async () => {
    m.previa.mockResolvedValue({ total: 1, valid: 1, invalid: 0, duplicates: 0, sample: [] });
    m.importar.mockResolvedValue({ created: 1, ignored: 0, errors: 0 });
    enviar("nome,cidade,ramo\nProva,Recife,tattoo\n");
    fireEvent.click(await screen.findByRole("button", { name: /Gerar Preview/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Importar 1 estabelecimentos" }));
    expect(screen.queryByText("Ramo do lote (obrigatório)")).toBeNull();
    await waitFor(() => expect(m.importar).toHaveBeenCalled());
    expect(m.importar.mock.calls[0]![0].data).toMatchObject({
      mapping: { ramo: "ramos" },
      ramos: undefined,
    });
  });

  it("arquivo do AppBarber: o botão espera o ramo do lote", async () => {
    m.importarAppBarber.mockResolvedValue({ import_id: "i1", processed: 1, created: 1 });
    enviar("url,path,text\nhttps://exemplo.invalid/a,/a,Prova\n");
    const importar = await screen.findByRole("button", { name: "Importar 1 linhas do AppBarber" });
    expect(importar).toBeDisabled();
    marcar("barbearia");
    fireEvent.click(importar);
    await waitFor(() => expect(m.importarAppBarber).toHaveBeenCalled());
    expect(m.importarAppBarber.mock.calls[0]![0].data.ramos).toEqual(["barbearia"]);
  });
});

describe("aviso no Início para a dona confirmar o ramo", () => {
  const TITULO = "Confirme o ramo do seu estabelecimento";

  it("mostra o ramo; 'Está certo' regrava o mesmo ramo e o aviso some", async () => {
    montar(<ConfirmarRamo shopId="loja-1" />);
    expect(await screen.findByText(TITULO)).toBeTruthy();
    expect(screen.getByText(/está como Barbearia/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Trocar ramo" })).toHaveAttribute(
      "href",
      "/admin/configuracoes",
    );
    fireEvent.click(botao("Está certo"));
    await waitFor(() => expect(screen.queryByText(TITULO)).toBeNull());
    expect(m.gravar).toHaveBeenCalledWith({ ramos: ["barbearia"] });
  });

  it("nada gravado (sem permissão no banco): avisa e o aviso fica", async () => {
    m.gravadas = [];
    montar(<ConfirmarRamo shopId="loja-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Está certo" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByText(TITULO)).toBeTruthy();
  });

  it("a sócia trocou o ramo com esta tela aberta: a troca dela fica, e o aviso sai", async () => {
    montar(<ConfirmarRamo shopId="loja-1" />);
    const botao = await screen.findByRole("button", { name: "Está certo" });
    m.loja = { ramos: ["tattoo"], ramos_a_confirmar: false };
    fireEvent.click(botao);
    await waitFor(() => expect(screen.queryByText(TITULO)).toBeNull());
    expect(m.loja.ramos).toEqual(["tattoo"]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("ATAQUE: o servidor trocou o ramo e a marca continuou ligada; 'Está certo' não volta o ramo antigo", async () => {
    montar(<ConfirmarRamo shopId="loja-1" />);
    const botao = await screen.findByRole("button", { name: "Está certo" });
    m.loja = { ramos: ["tattoo"], ramos_a_confirmar: true };
    fireEvent.click(botao);
    // o aviso fica, agora com o ramo que está gravado, para a dona conferir
    expect(await screen.findByText(/está como Tattoo e piercing/)).toBeTruthy();
    expect(m.loja).toEqual({ ramos: ["tattoo"], ramos_a_confirmar: true });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("quem escolheu o próprio ramo e quem não é dona não veem o aviso", async () => {
    m.loja.ramos_a_confirmar = false;
    const { unmount } = montar(<ConfirmarRamo shopId="loja-1" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(TITULO)).toBeNull();
    unmount();
    m.loja.ramos_a_confirmar = true;
    m.papel = "manager";
    montar(<ConfirmarRamo shopId="loja-1" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(TITULO)).toBeNull();
  });
});
