import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* A dona nova chega pelo link de quem indicou, ou digita o código (20261124003760). */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  resposta: { data: "registrada", error: null } as { data: string | null; error: unknown },
  busca: {} as Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { validateSearch: (b: Record<string, unknown>) => unknown }) => ({
    options: opcoes,
    // pela regra da própria rota: se ela descartar o código do link, o teste falha
    useSearch: () => opcoes.validateSearch(m.busca),
  }),
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/integrations/supabase/client", () => {
  const consulta: Record<string, unknown> = {};
  for (const f of ["select", "eq", "in", "limit"]) consulta[f] = () => consulta;
  consulta.maybeSingle = async () => ({ data: null });
  return {
    supabase: {
      rpc: m.rpc,
      auth: { getSession: async () => ({ data: { session: null } }) },
      from: () => consulta,
    },
  };
});
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("@/lib/clientes/lookup.functions", () => ({ lookupCep: vi.fn(), lookupCnpj: vi.fn() }));
vi.mock("@/components/conta/convite-chave-de-acesso", () => ({ ConviteChaveDeAcesso: () => null }));
vi.mock("@/components/public/whatsapp-humano", () => ({ WhatsappHumano: () => null }));
vi.mock("@/components/shop/escolha-de-ramos", () => ({
  EscolhaDeRamos: ({ aoMudar }: { aoMudar: (r: string[]) => void }): ReactNode => (
    <button onClick={() => aoMudar(["barbearia"])}>marcar ramo</button>
  ),
}));

const { Route } = await import("@/routes/_authenticated/comecar");
const Tela = (Route as unknown as { options: { component: ComponentType } }).options.component;
const original = window.location;
let destino = "";

function abrir(busca: string) {
  destino = "";
  m.busca = Object.fromEntries(new URLSearchParams(busca));
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      get href() {
        return destino;
      },
      set href(v: string) {
        destino = v;
      },
    },
  });
  render(<Tela />);
  fireEvent.click(screen.getByText("marcar ramo"));
  fireEvent.change(screen.getByLabelText("Nome da empresa"), { target: { value: "Studio Novo" } });
}
const criar = () => fireEvent.click(screen.getByTestId("comecar-criar"));
const informou = () => m.rpc.mock.calls.filter(([nome]) => nome === "brizu_informar_indicacao");

beforeEach(() => {
  m.resposta = { data: "registrada", error: null };
  m.rpc.mockReset().mockImplementation(async (nome: string) => {
    if (nome === "brizu_criar_empresa") return { data: "loja-nova", error: null };
    if (nome === "brizu_informar_indicacao") return m.resposta;
    return { data: null, error: null };
  });
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", { configurable: true, value: original });
});

describe("criar estabelecimento com indicação", () => {
  it("pelo link: o código já vem no campo, com o aviso de quem vê, e é gravado depois de criar", async () => {
    abrir("?indicacao=BCDFGHJK");
    const campo = screen.getByLabelText("Código de quem indicou (opcional)");
    expect(campo).toHaveValue("BCDFGHJK");
    expect(campo.closest("details")).toBeNull();
    expect(campo).toHaveAccessibleDescription(/vai ver o nome do seu estabelecimento e a data/);
    criar();
    fireEvent.click(await screen.findByRole("button", { name: "Pular" }));
    expect(destino).toBe("/configurar");
    expect(informou()).toEqual([
      ["brizu_informar_indicacao", { _shop_id: "loja-nova", _codigo: "BCDFGHJK" }],
    ]);
  });

  it("apagou o código do link: nada é informado", async () => {
    abrir("?indicacao=BCDFGHJK");
    fireEvent.change(screen.getByTestId("comecar-indicacao"), { target: { value: "" } });
    criar();
    fireEvent.click(await screen.findByRole("button", { name: "Pular" }));
    expect(destino).toBe("/configurar");
    expect(informou()).toEqual([]);
  });

  it("sem link, o campo fica em 'Mais dados', vazio", () => {
    abrir("");
    const campo = screen.getByTestId("comecar-indicacao");
    expect(campo).toHaveValue("");
    expect(campo.closest("details")).not.toBeNull();
  });

  it.each([
    [
      { data: "nao_aceito", error: null },
      /Este código não vale para o seu estabelecimento\. Confira com quem indicou\./,
    ],
    [
      { data: null, error: { code: "XX000", message: "syntax error at or near" } },
      /Não foi possível registrar a indicação agora\./,
    ],
  ])(
    "recusada ou com falha: a empresa existe, a tela diz o que houve e segue",
    async (resposta, texto) => {
      m.resposta = resposta;
      abrir("?indicacao=BCDFGHJK");
      criar();
      const aviso = await screen.findByTestId("comecar-indicacao-recusada");
      expect(aviso.textContent).toMatch(texto);
      expect(aviso.textContent).toMatch(/em até 7 dias, em Configurações/);
      expect(screen.getByText("Empresa criada")).toBeTruthy();
      expect(screen.queryByText(/CNPJ e endereço/)).toBeNull();
      expect(destino).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Continuar a configuração" }));
      expect(destino).toBe("/configurar");
    },
  );
});
