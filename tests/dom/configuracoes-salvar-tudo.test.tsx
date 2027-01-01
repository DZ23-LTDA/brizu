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
  // CNPJ e razão social, que só a dona lê: uma resposta por leitura; vazia, nada cadastrado
  sensiveis: [] as Array<Promise<Resposta>>,
  updates: [] as unknown[],
  // leituras da loja depois do Salvar tudo, na ordem; vazia: resposta nula
  releituras: [] as Array<Promise<Resposta>>,
  leiturasDaLoja: 0,
  foraDoAr: { data: [], error: null } as { data: unknown; error: unknown },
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
vi.mock("@/components/admin/indicar-estabelecimento", () => ({
  IndicarEstabelecimento: () => null,
}));
vi.mock("@/components/admin/ordem-do-agendamento", () => ({ OrdemDoAgendamento: () => null }));
vi.mock("@/components/admin/confirmar-telefone-ao-marcar", () => ({
  ConfirmarTelefoneAoMarcar: () => null,
}));
// as chaves do profissional leem a mesma tabela, e têm prova própria
vi.mock("@/components/admin/chaves-do-profissional", () => ({ ChavesDoProfissional: () => null }));
vi.mock("@/components/shop/public-booking-link", () => ({ PublicBookingLink: () => null }));
vi.mock("@/components/shop/ramos-editor", () => ({ RamosEditor: () => null }));
vi.mock("@/components/admin/municipio-da-loja", () => ({ MunicipioDaLoja: () => null }));
vi.mock("@/lib/media/storage-image-delivery", () => ({
  createOptimizedSignedImageUrl: () => Promise.resolve(null),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {},
    rpc: (nome: string) => {
      const pendente = nome === "get_shop_sensitive_settings" ? m.sensiveis.shift() : undefined;
      return (
        pendente ??
        Promise.resolve(
          nome === "brizu_fora_do_ar"
            ? m.foraDoAr
            : {
                data: nome === "brizu_confirmar_fuso_da_loja" ? "2026-12-24T17:32:00Z" : [],
                error: null,
              },
        )
      );
    },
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
        maybeSingle: () => {
          const fila = tabela === "shops" ? m.releituras : [];
          if (tabela === "shops") m.leiturasDaLoja += 1;
          return fila.shift() ?? Promise.resolve({ data: null, error: null });
        },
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
/** a leitura dos campos sensíveis da carga fica pendente até `liberar` */
function cargaPendente() {
  let liberar!: (r: Resposta) => void;
  m.sensiveis.push(new Promise<Resposta>((ok) => (liberar = ok)));
  return (r: Resposta = { data: null, error: null }) => act(async () => liberar(r));
}
const salvar = () => screen.getByRole("button", { name: /salvar tudo/i }) as HTMLButtonElement;

beforeEach(() => {
  m.sensiveis = [];
  m.updates = [];
  m.releituras = [];
  m.leiturasDaLoja = 0;
  m.foraDoAr = { data: [], error: null };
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
    expect(screen.getByText(/carregando as configurações deste estabelecimento/i)).toBeTruthy();
    fireEvent.click(salvar());
    expect(m.info).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
    await liberar();
    await waitFor(() => expect(salvar().disabled).toBe(false));
    expect(screen.queryByText(/carregando as configurações deste estabelecimento/i)).toBeNull();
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

  // 20261124003585: a sócia lê, só a dona principal grava
  it.each([
    { quem: "a sócia lê o dado fiscal, não edita e a gravação o omite", pode: false },
    { quem: "a dona principal edita e grava o dado fiscal", pode: true },
  ])(
    "CNPJ e razão social: $quem",
    async ({ pode }) => {
      const liberar = cargaPendente();
      m.shop = loja("f");
      render(<Pagina />);
      await liberar({
        data: [{ cnpj: "11222333000181", legal_name: "Razão F", pode_editar: pode }],
        error: null,
      });
      await waitFor(() => expect(salvar().disabled).toBe(false));
      fireEvent.mouseDown(screen.getByRole("tab", { name: /contato/i }), { button: 0 });
      const cnpj = (await screen.findByLabelText(/^CNPJ/)) as HTMLInputElement;
      const razao = screen.getByLabelText(/^Razão Social/) as HTMLInputElement;
      expect([cnpj.value, razao.value]).toEqual(["11222333000181", "Razão F"]);
      expect([cnpj.disabled, razao.disabled]).toEqual([!pode, !pode]);
      const aviso = screen.queryByText(/só a dona principal altera/i);
      expect(aviso !== null).toBe(!pode);
      expect(cnpj.getAttribute("aria-describedby")).toBe(aviso?.id ?? null);
      await act(async () => {
        fireEvent.click(salvar());
      });
      await waitFor(() =>
        expect(m.updates.filter((u) => (u as { tabela: string }).tabela === "shops")).toHaveLength(
          1,
        ),
      );
      const gravado = (m.updates as { tabela: string; v: Record<string, unknown> }[]).find(
        (u) => u.tabela === "shops",
      )!.v;
      expect(gravado.name).toBe("Loja f");
      // o CNPJ que ninguém trocou não vai; trocado, é o teste do CNPJ antigo inválido
      expect(["cnpj" in gravado, gravado.legal_name]).toEqual([
        false,
        pode ? "Razão F" : undefined,
      ]);
    },
    60_000,
  );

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

  it("CNPJ antigo inválido não trava o resto; trocado, só vai se valer", async () => {
    m.sensiveis = [
      Promise.resolve({
        data: [{ cnpj: "11.222.333/0001-82", legal_name: "Razão", pode_editar: true }],
        error: null,
      }),
    ];
    m.shop = loja("a");
    render(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(false));
    const gravados = () => (m.updates as Array<{ v: Record<string, unknown> }>).map((u) => u.v);
    const clicar = () => act(async () => void fireEvent.click(salvar()));
    await clicar();
    await waitFor(() => expect(gravados()).toHaveLength(1));
    expect(gravados()[0]).toMatchObject({ legal_name: "Razão" });
    expect(gravados()[0]).not.toHaveProperty("cnpj");

    fireEvent.mouseDown(screen.getByRole("tab", { name: /contato/i }), { button: 0 });
    const campo = await screen.findByPlaceholderText("00.000.000/0000-00");
    await waitFor(() => expect(salvar().disabled).toBe(false));
    fireEvent.change(campo, { target: { value: "11.222.333/0001-83" } });
    await clicar();
    expect(m.erro).toHaveBeenCalledWith(expect.stringMatching(/^CNPJ inválido/));
    expect(gravados()).toHaveLength(1);

    fireEvent.change(campo, { target: { value: "11.222.333/0001-81" } });
    await clicar();
    await waitFor(() => expect(gravados()).toHaveLength(2));
    expect(gravados()[1]).toMatchObject({ cnpj: "11222333000181" });
  }, 60_000);

  it("relógio respondido enquanto a releitura vem: a leitura de antes da resposta não apaga a resposta", async () => {
    const linha = { codigo_ibge: null, city: "", state: "" };
    let soltarVelha!: (r: Resposta) => void;
    m.releituras.push(
      new Promise<Resposta>((ok) => (soltarVelha = ok)),
      Promise.resolve({
        data: {
          ...linha,
          fuso_escolhido: "America/Sao_Paulo",
          fuso_confirmado_em: "2026-12-24T17:32:00Z",
        },
        error: null,
      }),
    );
    m.shop = { ...loja("a"), timezone: "America/Sao_Paulo" };
    render(<Pagina />);
    await waitFor(() => expect(salvar().disabled).toBe(false));
    await act(async () => {
      fireEvent.click(salvar());
    });
    await waitFor(() => expect(m.leiturasDaLoja).toBe(1));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /contato/i }), { button: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Sim, é essa hora" }));
    expect(await screen.findByTestId("fuso-respondido")).toBeTruthy();
    // a leitura feita antes da resposta chega só agora
    await act(async () =>
      soltarVelha({
        data: { ...linha, fuso_escolhido: null, fuso_confirmado_em: null },
        error: null,
      }),
    );
    await waitFor(() => expect(m.leiturasDaLoja).toBe(2));
    expect(screen.getByTestId("fuso-respondido")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sim, é essa hora" })).toBeNull();
  }, 60_000);

  // R64: fora do ar, a coluna lida é falsa por ordem da plataforma, e não a escolha da dona
  it.each([
    ["no ar: grava a escolha da dona", { data: [], error: null }, true],
    [
      "oculto pela plataforma: não manda a coluna",
      { data: [{ suspensa: false, oculta: true }], error: null },
      false,
    ],
    ["sem resposta: não manda a coluna", { data: null, error: { message: "rede" } }, false],
  ])(
    "vitrine, %s",
    async (_caso, resposta, manda) => {
      m.foraDoAr = resposta;
      m.shop = loja("a");
      render(<Pagina />);
      await waitFor(() => expect(salvar().disabled).toBe(false));
      await act(async () => {
        fireEvent.click(salvar());
      });
      const daLoja = () =>
        m.updates.filter((u) => (u as { tabela: string }).tabela === "shops") as Array<{
          v: Record<string, unknown>;
        }>;
      await waitFor(() => expect(daLoja()).toHaveLength(1));
      expect("marketplace_visible" in daLoja()[0]!.v).toBe(manda);
    },
    60_000,
  );
});
