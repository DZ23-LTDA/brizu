import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3448, visto por quem marca: manda a mensagem, espera, e o mesmo pedido segue sozinho quando o número é confirmado. */
const situacaoDaProva = vi.hoisted(() => vi.fn());
vi.mock("@/lib/atendimento/prova-do-numero.functions", () => ({ situacaoDaProva }));
vi.mock("@/lib/aviso", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null } }) } },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/components/shop/politica-da-loja", () => ({ PoliticaDaLoja: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: () => Promise.resolve({ cobraOnline: false }),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

const PROVA = {
  pedido: "11111111-1111-4111-8111-111111111111",
  segredo: "a".repeat(64),
  codigo: "BZ-ABCD2345",
  vence_em: "2030-01-02T12:10:00Z",
  numero: "5511900003448",
};
const OUTRA = { ...PROVA, pedido: "22222222-2222-4222-8222-222222222222", codigo: "BZ-WXYZ6789" };
const inicio = new Date("2026-12-20T13:00:00Z");
const retornos = { onBooked: vi.fn(), onHorarioOcupado: vi.fn() };
const responder = (status: number, corpo: unknown) =>
  Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(corpo) });
const pedirProva = (prova: unknown = PROVA) =>
  responder(409, { ok: false, code: "CONFIRMAR_NUMERO", prova });
const marcou = () => responder(201, { ok: true, appointment_id: "ag-1" });
const cabecalhos = (n: number) =>
  (vi.mocked(globalThis.fetch).mock.calls[n]![1] as { headers: Record<string, string> }).headers;
const corpo = (n: number) =>
  (vi.mocked(globalThis.fetch).mock.calls[n]![1] as { body: string }).body;
const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const enviados = (n: number) =>
  act(() => vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(n), 10_000));

async function abrirEEnviar() {
  render(
    <StepClientInfo
      shop={{ id: "loja-1", slug: "loja", name: "Studio", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={{ start: inicio, end: new Date(+inicio + 1.8e6), iso: "", label: "10:00" }}
      authedUser={null}
      {...retornos}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente A" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
  await act(async () => {
    fireEvent.submit(screen.getByLabelText("Nome").closest("form")!);
  });
  await enviados(1);
  await passar(0);
}

describe("confirmar o número ao marcar", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.sessionStorage.clear();
    vi.clearAllMocks();
    situacaoDaProva.mockResolvedValue("esperando");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("mostra a mensagem pronta com o foco no título, e as duas saídas têm o mesmo peso", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementationOnce(() => pedirProva()),
    );
    await abrirEEnviar();
    const titulo = screen.getByRole("heading", { name: "Confirme o seu telefone" });
    expect(document.activeElement).toBe(titulo);
    const texto = screen.getByTestId("mensagem-da-prova").textContent!;
    expect(texto).toContain(PROVA.codigo);
    expect(texto).not.toMatch(/Corte|Ana|10:00/);
    const abrir = screen.getByRole("link", { name: /Abrir o WhatsApp/ });
    expect(abrir.getAttribute("href")).toBe(
      `https://wa.me/${PROVA.numero}?text=${encodeURIComponent(texto)}`,
    );
    const semWhats = screen.getByRole("button", { name: "Não uso WhatsApp" });
    expect(semWhats.className).toBe(abrir.className);
    fireEvent.click(semWhats);
    expect(
      screen.getByRole("link", { name: "Entre ou crie a sua conta" }).getAttribute("href"),
    ).toBe("/login?redirect=%2Fagendar%2Floja");
    expect(screen.getByRole("link", { name: "(11) 90000-3448" }).getAttribute("href")).toBe(
      "tel:+5511900003448",
    );
  });

  it("confirmado: reenvia o MESMO pedido com a prova e marca, sem tirar o foco", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => pedirProva())
        .mockImplementationOnce(marcou),
    );
    await abrirEEnviar();
    const copiar = screen.getByRole("button", { name: "Copiar a mensagem" });
    copiar.focus();
    await passar(3_000);
    expect(situacaoDaProva).toHaveBeenCalledWith({
      data: { pedido: PROVA.pedido, segredo: PROVA.segredo },
    });
    expect(document.activeElement).toBe(copiar);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    situacaoDaProva.mockResolvedValue("confirmada");
    await passar(3_000);
    await enviados(2);
    expect(cabecalhos(0)["Brizu-Prova"]).toBeUndefined();
    expect(cabecalhos(1)["Brizu-Prova"]).toBe(`${PROVA.pedido}.${PROVA.segredo}`);
    expect(cabecalhos(1)["Idempotency-Key"]).toBe(cabecalhos(0)["Idempotency-Key"]);
    expect(corpo(1)).toBe(corpo(0));
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem("brizu:prova-do-numero:loja-1")).toBeNull();
  });

  it("enquanto espera, o botão de marcar não troca o código que a pessoa acabou de mandar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementationOnce(() => pedirProva()),
    );
    await abrirEEnviar();
    const botao = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(botao.disabled).toBe(true);
  });

  it.each([
    ["outro_numero", /veio de outro número\. Corrija o telefone ou envie do número certo/],
    ["sem_numero", /não informou o seu número\. Entre na sua conta/],
    ["vencida", /não vale mais\. Gere outro/],
  ])("%s: diz o que fazer, anunciado a quem usa leitor de tela", async (situacao, texto) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementationOnce(() => pedirProva()),
    );
    await abrirEEnviar();
    situacaoDaProva.mockResolvedValue(situacao);
    await passar(3_000);
    expect(screen.getByText(texto).getAttribute("role")).toBe("status");
    expect(screen.getByRole("button", { name: "Gerar outro código" })).toBeTruthy();
  });

  it("40 segundos sem chegar: avisa, e gerar outro código pede de novo sem a prova velha", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => pedirProva())
        .mockImplementationOnce(() => pedirProva(OUTRA)),
    );
    await abrirEEnviar();
    expect(screen.queryByRole("button", { name: "Gerar outro código" })).toBeNull();
    await passar(40_000);
    expect(screen.getByText(/Ainda não chegou/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gerar outro código" }));
    });
    await enviados(2);
    expect(cabecalhos(1)["Brizu-Prova"]).toBeUndefined();
    await vi.waitFor(() =>
      expect(screen.getByTestId("mensagem-da-prova").textContent).toContain(OUTRA.codigo),
    );
  });

  it("corrigir o telefone fecha a espera e esquece a prova do número anterior", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementationOnce(() => pedirProva()),
    );
    await abrirEEnviar();
    expect(window.sessionStorage.getItem("brizu:prova-do-numero:loja-1")).not.toContain("6198888");
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887776" } });
    expect(screen.queryByTestId("confirmar-numero")).toBeNull();
    expect(window.sessionStorage.getItem("brizu:prova-do-numero:loja-1")).toBeNull();
  });

  it("sem conexão: avisa e segue tentando", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementationOnce(() => pedirProva()),
    );
    await abrirEEnviar();
    situacaoDaProva.mockRejectedValue(new Error("rede"));
    await passar(9_000);
    expect(screen.getByText("Sem conexão. Tentando de novo…")).toBeTruthy();
    situacaoDaProva.mockResolvedValue("esperando");
    await passar(3_000);
    expect(screen.getByText("Esperando a sua mensagem…")).toBeTruthy();
  });
});
