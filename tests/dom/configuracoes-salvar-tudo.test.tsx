import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /admin/configuracoes, "Salvar tudo": enquanto o formulário não é desta loja
 * (carga em andamento, troca de loja ou carga que falhou), o botão fica
 * DESABILITADO e diz por quê; antes ele seguia clicável e só respondia "Aguarde",
 * um clique que não fazia nada. A releitura do contexto que traz OUTRO objeto da
 * MESMA loja não recarrega o formulário (o efeito segue o id da loja).
 */

type Loja = { id: string; name: string } & Record<string, unknown>;
type Resposta = { data: unknown; error: unknown };

const m = vi.hoisted(() => ({
  shop: null as null | Loja,
  regras: [] as Array<Promise<Resposta>>,
  updates: [] as unknown[],
  info: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    ...opcoes,
    useSearch: () => ({}),
  }),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children }: { children?: ReactNode }) => <a href="#">{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("sonner", () => ({
  toast: { info: m.info, error: m.erro, success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: m.shop, loading: false }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/components/conta/cartao-baixar-meus-dados", () => ({
  CartaoBaixarMeusDados: () => null,
}));
vi.mock("@/components/conta/cartao-excluir-conta", () => ({ CartaoExcluirConta: () => null }));
vi.mock("@/components/conta/cartao-passkeys", () => ({ CartaoPasskeys: () => null }));
vi.mock("@/components/admin/ordem-do-agendamento", () => ({ OrdemDoAgendamento: () => null }));
vi.mock("@/components/shop/public-booking-link", () => ({ PublicBookingLink: () => null }));
vi.mock("@/components/shop/ramos-editor", () => ({ RamosEditor: () => null }));
vi.mock("@/components/admin/municipio-da-loja", () => ({ MunicipioDaLoja: () => null }));
vi.mock("@/lib/media/storage-image-delivery", () => ({
  createOptimizedSignedImageUrl: () => Promise.resolve(null),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {},
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        upsert: () => Promise.resolve({ data: null, error: null }),
        update: (v: unknown) => {
          m.updates.push({ tabela, v });
          return q;
        },
        maybeSingle: () =>
          tabela === "no_show_rules"
            ? (m.regras.shift() ?? Promise.resolve({ data: null, error: null }))
            : Promise.resolve({ data: null, error: null }),
        then: (ok: (v: Resposta) => unknown) =>
          Promise.resolve({ data: null, error: null }).then(ok),
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/configuracoes");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const loja = (id: string): Loja => ({ id, name: `Loja ${id}`, phone: null, slug: id });
/** a leitura da regra de no-show da carga fica pendente até `liberar` */
function cargaPendente() {
  let liberar!: (r: Resposta) => void;
  m.regras.push(new Promise<Resposta>((ok) => (liberar = ok)));
  return (r: Resposta = { data: null, error: null }) => act(async () => liberar(r));
}
const salvar = () => screen.getByRole("button", { name: /salvar tudo/i }) as HTMLButtonElement;

beforeEach(() => {
  m.regras = [];
  m.updates = [];
  m.info.mockReset();
  m.erro.mockReset();
});
afterEach(cleanup);

describe("Configurações: Salvar tudo só com o formulário desta loja", () => {
  it("a releitura do contexto com outro objeto da MESMA loja não recarrega nem trava o Salvar tudo", async () => {
    m.shop = loja("a");
    const { rerender } = render(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(false));
    // o contexto relê a loja: objeto novo, mesmo id, e uma carga que nunca termina
    cargaPendente();
    m.shop = { ...loja("a") };
    rerender(<Pagina />);
    await act(async () => {
      fireEvent.click(salvar());
    });
    expect(m.info).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(m.updates.filter((u) => (u as { tabela: string }).tabela === "shops")).toHaveLength(1),
    );
  }, 60_000);

  it("enquanto a loja nova carrega, o botão fica desabilitado, diz por quê e o clique não faz nada", async () => {
    m.shop = loja("a");
    const { rerender } = render(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(false));
    const liberar = cargaPendente();
    m.shop = loja("b");
    rerender(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(true));
    expect(screen.getByText(/carregando as configurações desta loja/i)).toBeTruthy();
    fireEvent.click(salvar());
    expect(m.info).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
    await liberar();
    await waitFor(() => expect(salvar().disabled).toBe(false));
    expect(screen.queryByText(/carregando as configurações desta loja/i)).toBeNull();
  }, 60_000);

  it("se a carga falha, o botão segue desabilitado e diz que é preciso recarregar", async () => {
    const liberar = cargaPendente();
    m.shop = loja("c");
    render(<Pagina />);
    await liberar({ data: null, error: { message: "rede" } });
    await waitFor(() => expect(m.erro).toHaveBeenCalled());
    expect(salvar().disabled).toBe(true);
    expect(screen.getByText(/recarregue a página/i)).toBeTruthy();
  }, 60_000);

  it("Horários: abertura igual ao fechamento não é gravada e o aviso aparece no dia (F20)", async () => {
    m.shop = loja("a");
    render(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(false));
    // a aba do Radix abre no mouseDown
    fireEvent.mouseDown(screen.getByRole("tab", { name: /hor[áa]rios/i }), { button: 0 });
    const abre = (await screen.findByLabelText("Abertura de Segunda")) as HTMLInputElement;
    const fecha = screen.getByLabelText("Fechamento de Segunda") as HTMLInputElement;
    // fechar depois da meia-noite vale e só avisa
    fireEvent.change(fecha, { target: { value: "02:00" } });
    expect(await screen.findByText(/Fecha depois da meia-noite/)).toBeTruthy();
    // abertura igual ao fechamento: erro no dia, e o Salvar tudo não grava nada
    fireEvent.change(abre, { target: { value: "09:00" } });
    fireEvent.change(fecha, { target: { value: "09:00" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Horário inválido: corrija/);
    await act(async () => {
      fireEvent.click(salvar());
    });
    expect(m.erro).toHaveBeenCalledWith(expect.stringMatching(/^Segunda: Horário inválido/));
    expect(m.updates).toHaveLength(0);
  }, 60_000);
});
