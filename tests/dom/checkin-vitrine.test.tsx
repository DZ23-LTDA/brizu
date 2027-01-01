import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AVISO_SEM_CONEXAO } from "@/lib/comum/mensagem-de-erro";
import { ThemeProviderContext } from "@/components/theme-context";
import { PORQUE_NAO_CANCELA } from "@/lib/link-do-horario";

/*
 * G1b: o check-in (QR ou link que a loja manda) é vitrine isolada. Cabeçalho da
 * loja só quando o token foi aceito, rodapé mínimo em todos os estados, nada do
 * diretório e nunca a identidade de outra loja.
 */
const fns = vi.hoisted(() => ({ checkin: vi.fn(), cancelar: vi.fn() }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useParams: () => ({ token: "token-do-qr-123" }),
  }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: () => () => null };
    return b;
  },
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  checkInByToken: (a: unknown) => fns.checkin(a),
  cancelByToken: (a: unknown) => fns.cancelar(a),
}));

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const mod = await import("@/routes/checkin.$token");
const Pagina = (mod.Route as unknown as { options: { component: ComponentType } }).options
  .component;

async function montar() {
  return render(
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      <Pagina />
    </ThemeProviderContext.Provider>,
  );
}

const DIRETORIO = /sou-cliente|buscar|saloes/;
function hrefs(): string[] {
  return [...document.querySelectorAll("a")]
    .map((a) => a.getAttribute("href") ?? "")
    .filter((h) => h !== "#tela");
}

const atendimento = (loja: Record<string, unknown>) => ({
  ok: true,
  already: false,
  appointment: {
    clientName: "Ana",
    serviceName: "Corte",
    startsAt: "2031-01-01T10:00:00Z",
    ...loja,
  },
});

beforeEach(() => vi.clearAllMocks());

describe("chegada pelo QR na vitrine isolada", () => {
  it("token aceito: cabeçalho da loja do atendimento, rodapé mínimo e nada do diretório", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopSlug: "loja-qr", shopPhone: "(11) 98765-4321" }),
    );
    await montar();
    expect(await screen.findByText("Chegada confirmada")).toBeTruthy();
    expect(screen.getByRole("banner").textContent).toContain("Loja QR");
    expect(hrefs()).toEqual(
      expect.arrayContaining(["/loja-qr", "tel:+5511987654321", "/termos", "/politica"]),
    );
    for (const h of hrefs()) expect(h).not.toMatch(DIRETORIO);
    expect(fns.checkin).toHaveBeenCalledWith({ data: { token: "token-do-qr-123" } });
  }, 180_000);

  it("loja de Manaus: a hora do atendimento é a de lá", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopTimezone: "America/Manaus" }),
    );
    await montar();
    expect(await screen.findByText(/01\/01\/2031 às 06:00/)).toBeTruthy();
  }, 180_000);

  it("slug fora do formato: mostra o nome, mas não vira link", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopSlug: "//evil.com", shopPhone: null }),
    );
    await montar();
    await screen.findByText("Chegada confirmada");
    expect(screen.getByRole("banner").textContent).toContain("Loja QR");
    expect(hrefs()).toEqual(["/termos", "/politica"]);
  }, 180_000);

  it("slug reservado (página fixa do site): não vira link", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopSlug: "login", shopPhone: null }),
    );
    await montar();
    await screen.findByText("Chegada confirmada");
    expect(hrefs()).toEqual(["/termos", "/politica"]);
  }, 180_000);

  it("leitura da loja falhou: confirma a chegada sem cabeçalho de loja nenhuma", async () => {
    fns.checkin.mockResolvedValue(atendimento({ shopName: "", shopSlug: null, shopPhone: null }));
    await montar();
    await screen.findByText("Chegada confirmada");
    expect(screen.queryByRole("banner")).toBeNull();
    expect(hrefs()).toEqual(["/termos", "/politica"]);
  }, 180_000);

  it("carregando e erro: só o rodapé mínimo, sem cabeçalho", async () => {
    let resolver: (v: unknown) => void = () => {};
    fns.checkin.mockReturnValue(new Promise((r) => (resolver = r)));
    await montar();
    expect(screen.getByText("Confirmando sua chegada…")).toBeTruthy();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.getByText(/Agendamento por/)).toBeTruthy();
    resolver({ ok: false, error: "not_found" });
    expect(await screen.findByText("Este link de chegada não vale mais")).toBeTruthy();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(hrefs()).toEqual(["/termos", "/politica"]);
  }, 180_000);

  // o link só é dado como vencido quando venceu: na queda de rede e na falta desfeita ele ainda serve
  it.each([
    ["not_found", "Este link de chegada não vale mais", "Agendamento não encontrado."],
    ["encerrado", "Este link de chegada não vale mais", /já foi encerrado/],
    ["em_falta", "Não foi possível registrar a chegada", /marcado como falta/],
    ["fora_do_horario", "Fora do horário de chegada", /a partir de 30 minutos antes do horário/],
    [new Error("Failed to fetch"), "Não foi possível registrar a chegada", AVISO_SEM_CONEXAO],
    [
      new Error("internal_error"),
      "Não foi possível registrar a chegada",
      "Não foi possível registrar a chegada agora. Tente de novo.",
    ],
  ])('recusa %s: o título diz o que houve, sem "check-in"', async (erro, titulo, texto) => {
    if (erro instanceof Error) fns.checkin.mockRejectedValue(erro);
    else fns.checkin.mockResolvedValue({ ok: false, error: erro });
    await montar();
    expect(await screen.findByRole("heading", { name: titulo })).toBeTruthy();
    expect(screen.getByText(texto)).toBeTruthy();
    expect(screen.getByRole("main").textContent).not.toMatch(/check-?in|\bloja\b/i);
  });

  it("aberto de novo: diz que a chegada já estava registrada", async () => {
    fns.checkin.mockResolvedValue({ ...atendimento({ shopName: "Studio QR" }), already: true });
    await montar();
    expect(await screen.findByRole("heading", { name: "Chegada já registrada" })).toBeTruthy();
  });

  it("cancelado: mantém a identidade da loja e o rodapé", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopSlug: "loja-qr", shopPhone: null }),
    );
    fns.cancelar.mockResolvedValue({ ok: true });
    await montar();
    fireEvent.click(await screen.findByText("Preciso cancelar este agendamento"));
    fireEvent.click(screen.getByRole("button", { name: "Sim, cancelar" }));
    expect(await screen.findByText("Agendamento cancelado")).toBeTruthy();
    expect(screen.getByRole("banner").textContent).toContain("Loja QR");
    for (const h of hrefs()) expect(h).not.toMatch(DIRETORIO);
  }, 180_000);

  it("cancelar dentro da janela de cobrança: mostra o motivo do /horario e não cancela", async () => {
    fns.checkin.mockResolvedValue(
      atendimento({ shopName: "Loja QR", shopSlug: "loja-qr", shopPhone: null }),
    );
    fns.cancelar.mockResolvedValue({ ok: false, error: "janela" });
    await montar();
    fireEvent.click(await screen.findByText("Preciso cancelar este agendamento"));
    fireEvent.click(screen.getByRole("button", { name: "Sim, cancelar" }));
    expect(await screen.findByText(PORQUE_NAO_CANCELA.janela)).toBeTruthy();
    expect(screen.queryByText("Agendamento cancelado")).toBeNull();
    // o que fazer: cancelar pela conta (com a taxa à vista) ou falar com a loja
    expect(screen.getByRole("link", { name: "Entrar na minha conta" }).getAttribute("href")).toBe(
      "/app",
    );
    // a loja sem telefone: não aponta para um topo sem contato
    expect(
      screen.getByText("Fale com a empresa pelos canais que você já usa com ela."),
    ).toBeTruthy();
    // e não volta a oferecer "Sim, cancelar", que daria a mesma recusa
    expect(screen.queryByRole("button", { name: "Sim, cancelar" })).toBeNull();
  }, 180_000);

  it.each(["pago_online", "iniciado"] as const)(
    "recusa por %s: o motivo e falar com a loja, sem o caminho da conta",
    async (motivo) => {
      fns.checkin.mockResolvedValue(
        atendimento({ shopName: "Loja QR", shopSlug: "loja-qr", shopPhone: "61999990000" }),
      );
      fns.cancelar.mockResolvedValue({ ok: false, error: motivo });
      await montar();
      fireEvent.click(await screen.findByText("Preciso cancelar este agendamento"));
      fireEvent.click(screen.getByRole("button", { name: "Sim, cancelar" }));
      expect(await screen.findByText(PORQUE_NAO_CANCELA[motivo])).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Entrar na minha conta" })).toBeNull();
      expect(screen.getByText("Os contatos da empresa estão no topo da página.")).toBeTruthy();
    },
    180_000,
  );
});
