import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3497: o aparelho novo sabe por que não vê tudo, o antigo responde, e a gerência confirma pelo código. */
const m = vi.hoisted(() => ({
  respostas: {} as Record<string, unknown>,
  erros: {} as Record<string, { message: string }>,
  rpc: vi.fn(),
  sair: vi.fn(async () => ({ error: null })),
  ir: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: m.rpc, auth: { signOut: m.sair } },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, hash }: { children: ReactNode; hash?: string }) => (
    <a href={`#${hash ?? ""}`}>{children}</a>
  ),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/conta/comecar-conta-nova", () => ({
  ComecarContaNova: () => <button type="button">Começar uma conta nova</button>,
}));
const { toast } = await import("sonner");
const { FaixaDoAparelho } = await import("@/components/conta/faixa-do-aparelho");
const { CartaoDoAparelho } = await import("@/components/conta/cartao-do-aparelho");
const { ConfirmacaoPeloCodigo } = await import("@/components/admin/confirmacao-pelo-codigo");

const meu = (parte: object) => ({ a_confirmar: false, novos: [], fichas_passadas: [], ...parte });
const novo = { id: "ap1", desde: "2027-01-03T15:00:00Z" };
const chamadas = (nome: string) => m.rpc.mock.calls.filter((c) => c[0] === nome);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.respostas = {};
  m.erros = {};
  m.rpc.mockImplementation((nome: string) =>
    Promise.resolve({ data: m.respostas[nome] ?? null, error: m.erros[nome] ?? null }),
  );
  vi.stubGlobal("location", { ...window.location, assign: m.ir });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("faixa do aparelho", () => {
  it("aparelho a confirmar: traz os dois caminhos, não acusa ninguém e não volta depois de lida", async () => {
    m.respostas.brizu_meu_aparelho = meu({ a_confirmar: true });
    render(<FaixaDoAparelho userId="u1" />);
    const faixa = await screen.findByRole("status");
    expect(faixa.textContent).toContain("no aparelho que você já usava");
    expect(faixa.textContent).toContain("no estabelecimento");
    expect(faixa.textContent).not.toMatch(/outra pessoa|herdou|golpe/i);
    expect(screen.queryByRole("button", { name: "Fui eu" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    cleanup();
    const { container } = render(<FaixaDoAparelho userId="u1" />);
    await waitFor(() => expect(chamadas("brizu_meu_aparelho")).toHaveLength(2));
    expect(container.textContent).toBe("");
  });

  it("conta sem nada a dizer, ou banco fora: nenhuma faixa", async () => {
    m.respostas.brizu_meu_aparelho = meu({});
    const { container } = render(<FaixaDoAparelho userId="u1" />);
    await waitFor(() => expect(m.rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    cleanup();
    m.erros.brizu_meu_aparelho = { message: "x" };
    const fora = render(<FaixaDoAparelho userId="u1" />);
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(2));
    expect(fora.container.textContent).toBe("");
  });

  it("“fui eu” confirma o aparelho que a pessoa leu, e passa ao próximo", async () => {
    m.respostas.brizu_meu_aparelho = meu({ novos: [novo, { ...novo, id: "ap2" }] });
    m.respostas.brizu_responder_aparelho = "confirmado";
    render(<FaixaDoAparelho userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Fui eu" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(chamadas("brizu_responder_aparelho")[0]![1]).toEqual({
      _aparelho: "ap1",
      _fui_eu: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Fui eu" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(chamadas("brizu_responder_aparelho")[1]![1]).toMatchObject({ _aparelho: "ap2" });
  });

  it("“não fui eu” só tira o número depois de explicar; falha não some com a pergunta", async () => {
    m.respostas.brizu_meu_aparelho = meu({ novos: [novo] });
    render(<FaixaDoAparelho userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Não fui eu" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(chamadas("brizu_responder_aparelho")).toHaveLength(0);
    m.erros.brizu_responder_aparelho = { message: "x" };
    fireEvent.click(within(dialogo).getByRole("button", { name: "Tirar o número" }));
    await within(dialogo).findByRole("alert");
    expect(m.ir).not.toHaveBeenCalled();
    m.erros = {};
    m.respostas.brizu_responder_aparelho = "numero_solto";
    fireEvent.click(within(dialogo).getByRole("button", { name: "Tirar o número" }));
    await waitFor(() => expect(m.ir).toHaveBeenCalledWith("/app/perfil"));
    expect(chamadas("brizu_responder_aparelho").at(-1)![1]).toMatchObject({ _fui_eu: false });
  });
});

describe("cartão do aparelho", () => {
  it("mostra o código e até quando vale", async () => {
    m.respostas.brizu_codigo_deste_aparelho = {
      codigo: "K7M4QX",
      vence_em: new Date(Date.now() + 600_000).toISOString(),
    };
    render(<CartaoDoAparelho userId="u1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar o código" }));
    expect(await screen.findByText("K7M-4QX")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("nunca por mensagem");
  });

  it("navegador que não guarda nada: diz o que fazer", async () => {
    m.erros.brizu_codigo_deste_aparelho = { message: "aparelho_desconhecido" };
    render(<CartaoDoAparelho userId="u1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar o código" }));
    expect((await screen.findByRole("alert")).textContent).toContain("aba anônima");
  });

  it("apagar o que fez aqui: com horário marcado, avisa e não sai; depois, sai", async () => {
    m.respostas.brizu_meu_aparelho = meu({ a_confirmar: true });
    m.respostas.brizu_apagar_deste_aparelho = "tem_horario";
    render(<CartaoDoAparelho userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar o que fiz neste aparelho" }));
    expect(screen.getByText("Começar uma conta nova")).toBeTruthy();
    const dialogo = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Apagar e sair" }));
    expect((await within(dialogo).findByRole("alert")).textContent).toContain("horário marcado");
    expect(m.sair).not.toHaveBeenCalled();
    m.respostas.brizu_apagar_deste_aparelho = "apagado";
    fireEvent.click(within(dialogo).getByRole("button", { name: "Apagar e sair" }));
    await waitFor(() => expect(m.sair).toHaveBeenCalledWith({ scope: "local" }));
  });

  it("aparelho confirmado não vê a saída, e sabe da ficha que passou para outra conta", async () => {
    m.respostas.brizu_meu_aparelho = meu({
      fichas_passadas: [{ loja: "Studio X", em: "2027-01-03T15:00:00Z" }],
    });
    render(<CartaoDoAparelho userId="u1" />);
    expect(await screen.findByText(/Studio X passou o seu cadastro/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apagar o que fiz|conta nova/ })).toBeNull();
  });
});

describe("código na ficha", () => {
  const montar = () =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmacaoPeloCodigo fichaId="f1" />
      </QueryClientProvider>,
    );
  const titular = (aparelhos = 0) => ({ restrita: false, confirmada_em: null, aparelhos });
  async function digitar() {
    fireEvent.change(await screen.findByLabelText("Código da pessoa"), {
      target: { value: "K7M-4QX" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferi e é a pessoa" }));
  }

  it("não deu para conferir: avisa e deixa tentar de novo", async () => {
    m.erros.brizu_titular_da_ficha = { message: "x" };
    montar();
    expect((await screen.findByRole("alert")).textContent).toContain("Não conseguimos conferir");
    m.erros = {};
    m.respostas.brizu_titular_da_ficha = titular();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByLabelText("Código da pessoa")).toBeTruthy();
  });

  it("quem não pode confirmar não vê nada", async () => {
    const { container } = montar();
    await waitFor(() => expect(m.rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("abre no aparelho da pessoa, e dá para fechar de novo", async () => {
    m.respostas.brizu_titular_da_ficha = titular();
    m.respostas.brizu_confirmar_pelo_codigo = "aberta";
    montar();
    await digitar();
    expect(await screen.findByText(/já vê este cadastro/)).toBeTruthy();
    expect(chamadas("brizu_confirmar_pelo_codigo")[0]![1]).toEqual({
      _client: "f1",
      _codigo: "K7M-4QX",
      _passar: false,
    });
    cleanup();
    m.respostas.brizu_titular_da_ficha = titular(1);
    m.respostas.brizu_desfazer_confirmacao_do_titular = titular(0);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Fechar de novo" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fechar de novo" })).toBeNull(),
    );
  });

  it("código de outra conta: nada passa sem a segunda confirmação", async () => {
    m.respostas.brizu_titular_da_ficha = titular();
    m.respostas.brizu_confirmar_pelo_codigo = "outra_conta";
    montar();
    await digitar();
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("conferiu o documento");
    expect(chamadas("brizu_confirmar_pelo_codigo")).toHaveLength(1);
    m.respostas.brizu_confirmar_pelo_codigo = "passada_sem_telefone";
    fireEvent.click(within(dialogo).getByRole("button", { name: "Passar o cadastro" }));
    expect(await screen.findByText(/atualize o telefone aqui/)).toBeTruthy();
    expect(chamadas("brizu_confirmar_pelo_codigo")[1]![1]).toMatchObject({ _passar: true });
  });

  it("código errado e falha do banco têm frases diferentes", async () => {
    m.respostas.brizu_titular_da_ficha = titular();
    m.respostas.brizu_confirmar_pelo_codigo = "codigo_invalido";
    montar();
    await digitar();
    expect((await screen.findByRole("alert")).textContent).toContain("errado ou vencido");
    m.respostas.brizu_confirmar_pelo_codigo = "muitas_tentativas";
    fireEvent.click(screen.getByRole("button", { name: "Conferi e é a pessoa" }));
    expect(await screen.findByText(/Espere dez minutos/)).toBeTruthy();
    m.erros.brizu_confirmar_pelo_codigo = { message: "x" };
    fireEvent.click(screen.getByRole("button", { name: "Conferi e é a pessoa" }));
    expect(await screen.findByText(/Não deu para gravar/)).toBeTruthy();
  });
});
