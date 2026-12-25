import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// B11.4 — tela de volta da Stripe: nada diz "pago" sem o servidor; Pix pendente
// aparece como aguardando; cancelado oferece tentar de novo, que reabre o Checkout.
const busca = vi.hoisted(() => ({ valor: {} as Record<string, string | undefined> }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => busca.valor,
  }),
  Link: ({ children }: { children?: ReactNode }) => <a href="#x">{children}</a>,
}));

const api = vi.hoisted(() => ({
  consultar: vi.fn(),
  reserva: { ate: null as string | null },
  pedir: vi.fn(),
  token: vi.fn(),
  guardar: vi.fn(),
}));
// G6, item 8: a tela consulta situação e prazo da reserva juntos, pelo mesmo token
vi.mock("@/lib/financeiro/reserva-do-pagamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/reserva-do-pagamento")>()),
  consultarPagamentoEReserva: async (t: string) => ({
    situacao: await api.consultar(t),
    reservadoAte: api.reserva.ate,
  }),
}));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  consultarPagamento: (t: string) => api.consultar(t),
  pedirPagamento: (t: string) => api.pedir(t),
  lerToken: (p?: string | null) => api.token(p),
  guardarToken: (...a: unknown[]) => api.guardar(...a),
}));

const assign = vi.fn();

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const mod = await import("@/routes/agendamento.pagamento");
const Pagina = (mod.Route as unknown as { options: { component: ComponentType } }).options
  .component;

async function montar() {
  render(<Pagina />);
}

beforeEach(() => {
  vi.clearAllMocks();
  busca.valor = {};
  api.reserva.ate = null;
  api.token.mockReturnValue("v1.tok.sig");
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
});

describe("tela /agendamento/pagamento", () => {
  it("G6 item 8: pendente com reserva mostra até que horas e quanto falta", async () => {
    busca.valor = { p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pendente");
    const ate = new Date(Date.now() + 12 * 60_000 + 5_000);
    api.reserva.ate = ate.toISOString();
    await montar();
    const hora = ate.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    expect(
      await screen.findByText(new RegExp(`reservado até ${hora} \\(faltam 1[23] minutos\\)`)),
    ).toBeTruthy();
    expect(screen.queryByText(/por pouco tempo/)).toBeNull();
    // a reserva é a do token da chave ?p= desta URL
    expect(api.token).toHaveBeenCalledWith("99999999-9999-4999-8999-999999999999");
  }, 180_000);

  it("G6 item 8: resposta atrasada do ?p= anterior não pinta a reserva do ?p= atual", async () => {
    const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    api.token.mockImplementation((p?: string | null) => (p ? `tok-${p}` : null));
    const ateA = new Date(Date.now() + 30 * 60_000);
    const ateB = new Date(Date.now() + 10 * 60_000 + 5_000);
    let soltarA!: () => void;
    api.consultar.mockImplementation((t: string) =>
      t === `tok-${A}`
        ? new Promise((ok) => {
            soltarA = () => {
              api.reserva.ate = ateA.toISOString();
              ok("pendente");
            };
          })
        : Promise.resolve("pendente"),
    );
    busca.valor = { p: A };
    const { rerender } = render(<Pagina />);
    // a URL muda para B antes de A responder
    busca.valor = { p: B };
    api.reserva.ate = ateB.toISOString();
    rerender(<Pagina />);
    const horaB = ateB.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    expect(await screen.findByText(new RegExp(`reservado até ${horaB}`))).toBeTruthy();
    // A responde por último: a tela continua com a reserva de B
    soltarA();
    await new Promise((r) => setTimeout(r, 50));
    const horaA = ateA.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    expect(screen.queryByText(new RegExp(`reservado até ${horaA}`))).toBeNull();
    expect(screen.getByText(new RegExp(`reservado até ${horaB}`))).toBeTruthy();
  }, 180_000);

  it("G6 item 8: reserva já vencida ao abrir: diz que acabou, sem prometer reserva", async () => {
    busca.valor = { p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pendente");
    api.reserva.ate = new Date(Date.now() - 60_000).toISOString();
    await montar();
    expect(await screen.findByText(/O prazo da reserva deste horário acabou/)).toBeTruthy();
    expect(screen.queryByText(/fica reservado/)).toBeNull();
  }, 180_000);

  it("G6 item 8: do mesmo token, a consulta antiga que chega por último não volta o estado", async () => {
    busca.valor = { status: "ok", p: "99999999-9999-4999-8999-999999999999" };
    let chamada = 0;
    let soltarAntiga!: () => void;
    api.consultar.mockImplementation(() => {
      chamada += 1;
      if (chamada === 1) return Promise.resolve("aguardando");
      if (chamada === 2) return new Promise((ok) => (soltarAntiga = () => ok("aguardando")));
      return Promise.resolve("pago");
    });
    await montar();
    // a consulta automática (2ª) fica pendurada; o "Atualizar" (3ª) responde pago
    await waitFor(() => expect(chamada).toBe(2), { timeout: 20_000 });
    fireEvent.click(await screen.findByRole("button", { name: /atualizar/i }));
    expect(await screen.findByText("Pagamento confirmado")).toBeTruthy();
    soltarAntiga();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Pagamento confirmado")).toBeTruthy();
    expect(screen.queryByText("Aguardando a confirmação do Pix")).toBeNull();
  }, 180_000);

  it("G6 item 8: sem reserva conhecida, texto genérico (nenhum prazo inventado)", async () => {
    busca.valor = { p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pendente");
    await montar();
    expect(
      await screen.findByText(/^Conclua o pagamento para garantir o agendamento\.$/),
    ).toBeTruthy();
    expect(screen.queryByText(/reservado/)).toBeNull();
    expect(screen.queryByText(/reservado até/)).toBeNull();
  }, 180_000);

  it("pago (confirmado pelo servidor): 'Pagamento confirmado'", async () => {
    busca.valor = { status: "ok", p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pago");
    await montar();
    expect(await screen.findByText("Pagamento confirmado")).toBeTruthy();
    expect(api.token).toHaveBeenCalledWith("99999999-9999-4999-8999-999999999999");
    // quem pagou sem conta tem o comprovante na própria tela
    expect(screen.getByRole("button", { name: "Comprovante do pagamento" })).toBeTruthy();
  }, 180_000);

  it("pendente: nada de comprovante (ainda não há dinheiro recebido)", async () => {
    busca.valor = { status: "cancelado", p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pendente");
    await montar();
    await screen.findByText("Pagamento não concluído");
    expect(screen.queryByRole("button", { name: "Comprovante do pagamento" })).toBeNull();
  }, 180_000);

  describe("calendário depois de pagar o sinal", () => {
    const P = "99999999-9999-4999-8999-999999999999";
    const guardar = async () => {
      const { guardarCompromissoDoPagamento } =
        await import("@/lib/financeiro/pagamento-agendamento");
      guardarCompromissoDoPagamento(
        {
          id: "a1",
          titulo: "Massagem com Ana — Spa Lua",
          inicio: "2099-01-02T16:00:00.000Z",
          fim: "2099-01-02T17:00:00.000Z",
          local: "Rua 1, Brasília, DF",
          detalhes: "Massagem com Ana. Agendado pelo Brizu.",
          fuso: "America/Sao_Paulo",
        },
        "v1.tok.sig",
        P,
      );
    };
    beforeEach(() => window.sessionStorage.clear());

    it("pago, com o horário guardado: Salvar no calendário, Google Agenda e Como chegar", async () => {
      busca.valor = { status: "ok", p: P };
      api.consultar.mockResolvedValue("pago");
      await guardar();
      await montar();
      const ics = await screen.findByRole("link", { name: "Salvar no calendário" });
      const arquivo = decodeURIComponent(ics.getAttribute("href")!);
      expect(arquivo).toContain("SUMMARY:Massagem com Ana — Spa Lua");
      expect(arquivo).toContain("DTSTART:20990102T160000Z");
      expect(screen.getByRole("link", { name: /google agenda/i })).toBeTruthy();
      expect(
        decodeURIComponent(
          screen.getByRole("link", { name: /como chegar/i }).getAttribute("href")!,
        ),
      ).toContain("Rua 1, Brasília, DF");
    });

    it("horário adulterado na sessão (quebra de linha no id ou no fuso): descartado, sem calendário", async () => {
      busca.valor = { status: "ok", p: P };
      api.consultar.mockResolvedValue("pago");
      await guardar();
      const chave = Object.keys(window.sessionStorage).find((k) => k.includes("compromisso:p:"))!;
      const bruto = JSON.parse(window.sessionStorage.getItem(chave)!);
      window.sessionStorage.setItem(chave, JSON.stringify({ ...bruto, id: "a1\r\nX-INJETADO:1" }));
      window.sessionStorage.setItem(
        chave.replace(`:p:${P}`, ":t:v1.tok.sig"),
        JSON.stringify({ ...bruto, fuso: "America/Sao_Paulo\r\nX-INJETADO:1" }),
      );
      await montar();
      expect(await screen.findByText("Pagamento confirmado")).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Salvar no calendário" })).toBeNull();
    });

    it("pago sem o horário guardado (outro navegador): sem calendário, nada inventado", async () => {
      busca.valor = { status: "ok", p: P };
      api.consultar.mockResolvedValue("pago");
      await montar();
      expect(await screen.findByText("Pagamento confirmado")).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Salvar no calendário" })).toBeNull();
    });

    it("ainda pendente: nada de calendário, a reserva pode cair", async () => {
      busca.valor = { status: "pendente", p: P };
      api.consultar.mockResolvedValue("pendente");
      await guardar();
      await montar();
      await screen.findByText(/pagamento pendente/i);
      expect(screen.queryByRole("link", { name: "Salvar no calendário" })).toBeNull();
    });
  });

  it("Pix aguardando: nunca diz pago", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValue("aguardando");
    await montar();
    expect(await screen.findByText("Aguardando a confirmação do Pix")).toBeTruthy();
    expect(screen.queryByText("Pagamento confirmado")).toBeNull();
  }, 180_000);

  it("cancelado: 'Tentar pagar de novo' reabre o Checkout da Stripe", async () => {
    busca.valor = { status: "cancelado" };
    api.consultar.mockResolvedValue("pendente");
    api.pedir.mockResolvedValue({
      tipo: "checkout",
      url: "https://checkout.stripe.com/c/pay/cs_1",
      pagamentoId: "p",
      valorCentavos: 100,
    });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /tentar pagar de novo/i }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_1"),
    );
    // a volta da Stripe traz ?p=<pagamento novo>: o token tem de estar nessa chave
    expect(api.guardar).toHaveBeenCalledWith("v1.tok.sig", "p");
  }, 180_000);

  it("URL que não é da Stripe não é seguida", async () => {
    busca.valor = { status: "cancelado" };
    api.consultar.mockResolvedValue("pendente");
    api.pedir.mockResolvedValue({
      tipo: "checkout",
      url: "https://checkout.stripe.com.golpe.example/x",
      pagamentoId: "p",
      valorCentavos: 100,
    });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /tentar pagar de novo/i }));
    await screen.findByRole("alert");
    expect(assign).not.toHaveBeenCalled();
  }, 180_000);

  it("ambiente de testes com Stripe de produção bloqueada: mensagem clara", async () => {
    busca.valor = { status: "pendente", motivo: "stripe_producao_bloqueada" };
    api.consultar.mockResolvedValue("sem_cobranca");
    await montar();
    expect(await screen.findByText(/desativado neste ambiente de testes/i)).toBeTruthy();
  }, 180_000);

  it("contestado: nunca diz pago", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValue("contestado");
    await montar();
    expect(await screen.findByText("Pagamento contestado")).toBeTruthy();
    expect(screen.queryByText("Pagamento confirmado")).toBeNull();
  }, 180_000);

  it("limite de consultas (429): mantém a tela e oferece Atualizar", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValueOnce("aguardando").mockRejectedValue(new Error("LIMITE"));
    await montar();
    expect(await screen.findByText("Aguardando a confirmação do Pix")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /atualizar/i }));
    expect(await screen.findByText(/muitas consultas seguidas/i)).toBeTruthy();
    // a situação conhecida continua na tela
    expect(screen.getByText("Aguardando a confirmação do Pix")).toBeTruthy();
  }, 180_000);

  it("loja sem cobrança online: avisa que é no local e some o botão", async () => {
    busca.valor = { status: "pendente", motivo: "tentar_de_novo" };
    api.consultar.mockResolvedValue("sem_cobranca");
    api.pedir.mockResolvedValue({ tipo: "sem_cobranca" });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /pagar agora/i }));
    expect(await screen.findByText(/o pagamento é feito no local/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /pagar agora/i })).toBeNull();
  }, 180_000);

  it("sem o token nesta sessão: explica que precisa do mesmo navegador", async () => {
    api.token.mockReturnValue(null);
    await montar();
    expect(await screen.findByText("Abra o pagamento pelo mesmo navegador")).toBeTruthy();
    expect(api.consultar).not.toHaveBeenCalled();
  }, 180_000);
});
