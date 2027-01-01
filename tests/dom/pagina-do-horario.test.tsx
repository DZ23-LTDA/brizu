import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Página /horario#t=…: estados, motivos e ações só depois de um toque. */
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: object) => o }));
const chamar = vi.fn();
vi.mock("@/lib/link-do-horario", async (original) => ({
  ...(await original<typeof import("@/lib/link-do-horario")>()),
  chamarLink: (...a: unknown[]) => chamar(...a),
}));

const { PaginaDoHorario } = await import("@/components/horario/pagina-do-horario");

const TOKEN = "tokentokentokentokentokentokentoken";
const horario = {
  loja: "Barbearia Dom",
  slug: "dom",
  telefone: "61999990000",
  whatsapp: null,
  endereco: "Rua 1",
  bairro: null,
  cidade: "Brasília",
  uf: "DF",
  fuso: "America/Sao_Paulo",
  servico: "Corte",
  profissional: "Mateo",
  inicio: "2099-01-02T16:00:00Z",
  fim: "2099-01-02T16:30:00Z",
  confirmado: false,
  pode_confirmar: true,
  nao_cancela: null,
  nao_remarca: null,
  pago_online_centavos: 0,
  em_contestacao: false,
};
const abrir = async (extra: object = {}, hash = `#t=${TOKEN}`) => {
  window.history.replaceState(null, "", `/horario${hash}`);
  chamar.mockResolvedValueOnce({ situacao: "ok", horario: { ...horario, ...extra } });
  render(<PaginaDoHorario />);
  await act(async () => new Promise((ok) => setTimeout(ok, 0)));
};
const tocar = async (nome: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }));
  });
};

describe("página do horário", () => {
  beforeEach(() => {
    chamar.mockReset();
  });
  afterEach(cleanup);

  it("abrir só lê: mostra o horário, sem agir", async () => {
    await abrir();
    expect(chamar.mock.calls).toEqual([["ver", TOKEN]]);
    expect(screen.getByRole("heading").textContent).toContain("02 de janeiro");
    expect(screen.getByText("Corte com Mateo")).toBeTruthy();
    expect(screen.getByText("Rua 1, Brasília, DF")).toBeTruthy();
    const conversa = screen.getByRole("link", { name: "Falar com o estabelecimento" });
    expect(conversa.getAttribute("href")).toContain("https://wa.me/5561999990000?text=");
  });

  it("cliente de São Paulo com horário em Manaus: vê a hora da loja e a do aparelho", async () => {
    const aparelho = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      timeZone: "America/Sao_Paulo",
    } as Intl.ResolvedDateTimeFormatOptions);
    try {
      await abrir({ fuso: "America/Manaus" });
      expect(screen.getByRole("heading").textContent).toMatch(/12:00, horário de Manaus$/);
      expect(screen.getByText("13:00 no seu aparelho")).toBeTruthy();
    } finally {
      aparelho.mockRestore();
    }
  });

  it("traz Como chegar e Salvar no calendário, com o endereço e o horário da loja", async () => {
    await abrir();
    const mapa = screen.getByRole("link", { name: /como chegar/i });
    expect(mapa.getAttribute("href")).toContain("google.com/maps/dir");
    expect(decodeURIComponent(mapa.getAttribute("href")!)).toContain("Rua 1, Brasília, DF");
    const ics = screen.getByRole("link", { name: "Salvar no calendário" });
    const arquivo = decodeURIComponent(ics.getAttribute("href")!);
    expect(arquivo).toContain("DTSTART:20990102T160000Z");
    expect(arquivo).toContain("SUMMARY:Corte com Mateo");
    expect(arquivo).toContain("LOCATION:Rua 1\\, Brasília\\, DF");
    expect(screen.getByRole("link", { name: /google agenda/i }).getAttribute("href")).toContain(
      "calendar.google.com",
    );
  });

  it("loja sem endereço: sem Como chegar, mas o calendário continua", async () => {
    await abrir({ endereco: null, cidade: null, uf: null });
    expect(screen.queryByRole("link", { name: /como chegar/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Salvar no calendário" })).toBeTruthy();
  });

  describe("avisar atraso", () => {
    afterEach(() => vi.useRealTimers());
    const hoje = async (extra: object = {}) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2099-01-02T12:00:00Z"));
      await abrir(extra);
    };

    it("no dia do horário e com WhatsApp da loja: abre a conversa com a mensagem pronta", async () => {
      await hoje();
      const link = screen.getByRole("link", { name: /avisar que vou atrasar/i });
      const href = link.getAttribute("href")!;
      expect(href).toContain("https://wa.me/5561999990000?text=");
      expect(decodeURIComponent(href)).toContain("meu horário das 13:00");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      // só a loja e o horário: nada do cliente na mensagem
      expect(decodeURIComponent(href)).not.toMatch(/@|\d{8,}\s*$/);
    });

    it("em outro dia: sem o botão", async () => {
      await abrir();
      expect(screen.queryByRole("link", { name: /avisar que vou atrasar/i })).toBeNull();
    });

    it("WhatsApp de contato preenchido: é ele, e não o telefone fixo", async () => {
      await hoje({ telefone: "6133334444", whatsapp: "(61) 98888-0000" });
      const aviso = screen.getByRole("link", { name: /avisar que vou atrasar/i });
      expect(aviso.getAttribute("href")).toContain("https://wa.me/5561988880000?");
      const conversa = screen.getByRole("link", { name: /falar com o estabelecimento/i });
      expect(conversa.getAttribute("href")).toContain("https://wa.me/5561988880000?");
    });

    it("WhatsApp de contato que não é celular: vale o telefone", async () => {
      await hoje({ whatsapp: "6133334444" });
      const aviso = screen.getByRole("link", { name: /avisar que vou atrasar/i });
      expect(aviso.getAttribute("href")).toContain("https://wa.me/5561999990000?");
    });

    it("loja sem WhatsApp (só fixo): sem o botão", async () => {
      await hoje({ telefone: "6133334444" });
      expect(screen.queryByRole("link", { name: /avisar que vou atrasar/i })).toBeNull();
    });
  });

  it("toque repetido enquanto o pedido não volta não vira segundo pedido", async () => {
    await abrir();
    chamar.mockReturnValue(new Promise(() => {}));
    const botao = screen.getByRole("button", { name: "Vou comparecer" });
    await act(async () => {
      botao.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      botao.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(chamar).toHaveBeenCalledTimes(2); // o "ver" e um só "confirmar"
  });

  it("motivo que esta versão da página não conhece: ainda explica o que fazer", async () => {
    await abrir({ nao_cancela: "motivo_novo" });
    expect(screen.getByText(/fale com o estabelecimento\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
  });

  it("cancelar pede confirmação antes", async () => {
    await abrir();
    await tocar("Cancelar horário");
    expect(chamar).toHaveBeenCalledTimes(1);
    chamar.mockResolvedValueOnce({ situacao: "cancelado" });
    await tocar("Cancelar horário");
    expect(chamar.mock.calls[1]).toEqual(["cancelar", TOKEN]);
    expect(screen.getByRole("heading", { name: "Horário cancelado" })).toBeTruthy();
  });

  it.each([
    ["janela", /cobra taxa/],
    ["pago_online", /tem um pagamento online/],
    ["iniciado", /já começou/],
    ["loja_indisponivel", /^Para cancelar este horário, fale com o estabelecimento/],
  ])("%s: explica o motivo, sem botão de cancelar", async (motivo, texto) => {
    await abrir({ nao_cancela: motivo });
    expect(screen.getByText(texto)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
    expect(screen.getByRole("link", { name: "Falar com o estabelecimento" })).toBeTruthy();
  });

  it("com valor pago online: mostra o valor e o contato, sem cancelar nem remarcar", async () => {
    await abrir({
      nao_cancela: "pago_online",
      nao_remarca: "pago_online",
      pago_online_centavos: 2500,
    });
    expect(screen.getByText(/Você pagou R\$\s25,00 online/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remarcar" })).toBeNull();
    expect(screen.getByRole("link", { name: "Falar com o estabelecimento" })).toBeTruthy();
  });

  it("pagamento em andamento, sem valor confirmado: avisa sem inventar valor", async () => {
    await abrir({ nao_cancela: "pago_online", nao_remarca: "pago_online" });
    expect(screen.getByText(/tem um pagamento online/)).toBeTruthy();
    expect(screen.queryByText(/Você pagou/)).toBeNull();
  });

  it("pagamento contestado: texto próprio, sem cancelar", async () => {
    await abrir({
      nao_cancela: "pago_online",
      nao_remarca: "pago_online",
      em_contestacao: true,
    });
    expect(screen.getByText(/foi contestado no cartão/)).toBeTruthy();
    expect(screen.queryByText(/tem um pagamento online/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar horário" })).toBeNull();
  });

  it("recusado e sem telefone cadastrado: diz o que fazer", async () => {
    await abrir({ nao_cancela: "pago_online", telefone: null, whatsapp: null });
    expect(screen.getByText(/não cadastrou telefone/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Falar|Ligar/ })).toBeNull();
  });

  it("cancelar sem nada pago: o diálogo diz que não há cobrança", async () => {
    await abrir();
    await tocar("Cancelar horário");
    expect(screen.getByRole("alertdialog").textContent).toContain("Cancelamento sem cobrança.");
  });

  it("a regra mudou depois de aberto: mostra o motivo novo", async () => {
    await abrir();
    await tocar("Cancelar horário");
    chamar
      .mockResolvedValueOnce({ situacao: "recusado", motivo: "janela" })
      .mockResolvedValueOnce({ situacao: "ok", horario: { ...horario, nao_cancela: "janela" } });
    await tocar("Cancelar horário");
    expect(screen.getByText(/cobra taxa/)).toBeTruthy();
  });

  it("confirmar presença", async () => {
    await abrir();
    chamar.mockResolvedValueOnce({
      situacao: "ok",
      horario: { ...horario, confirmado: true, pode_confirmar: false },
    });
    await tocar("Vou comparecer");
    expect(chamar.mock.calls[1]).toEqual(["confirmar", TOKEN]);
    expect(screen.getByText("Presença confirmada. Até lá!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Vou comparecer" })).toBeNull();
  });

  it("loja com telefone fixo: oferece ligar, sem WhatsApp quebrado", async () => {
    await abrir({ telefone: "6133330000", nao_cancela: "janela" });
    expect(screen.queryByRole("link", { name: "Falar com o estabelecimento" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Ligar para o estabelecimento" }).getAttribute("href"),
    ).toBe("tel:+556133330000");
  });

  it.each(["", "#t=curto"])("endereço %j: link não vale, sem chamar o servidor", async (hash) => {
    window.history.replaceState(null, "", `/horario${hash}`);
    render(<PaginaDoHorario />);
    expect(await screen.findByRole("heading", { name: "Este link não vale mais" })).toBeTruthy();
    expect(chamar).not.toHaveBeenCalled();
  });

  it("falha de rede: oferece tentar de novo", async () => {
    window.history.replaceState(null, "", `/horario#t=${TOKEN}`);
    chamar.mockRejectedValueOnce(new Error("rede"));
    render(<PaginaDoHorario />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    chamar.mockResolvedValueOnce({ situacao: "ok", horario });
    await tocar("Tentar de novo");
    expect(screen.getByText("Corte com Mateo")).toBeTruthy();
  });
});

describe("página do horário: remarcar", () => {
  beforeEach(() => {
    chamar.mockReset();
  });
  afterEach(cleanup);

  const LIVRE = { inicio: "2099-01-02T17:00:00Z", rotulo: "14:00" };
  const abrirEscolha = async () => {
    await abrir();
    chamar.mockResolvedValueOnce({ situacao: "horarios", horarios: [LIVRE] });
    await tocar("Remarcar");
  };

  it("busca o dia do horário, confirma antes de gravar e mostra o horário novo", async () => {
    await abrirEscolha();
    expect(chamar.mock.calls[1]).toEqual(["horarios", TOKEN, { dia: "2099-01-02" }]);
    await tocar("14:00");
    expect(chamar).toHaveBeenCalledTimes(2);
    chamar.mockResolvedValueOnce({ situacao: "ok", horario: { ...horario, inicio: LIVRE.inicio } });
    await tocar("Remarcar");
    expect(chamar.mock.calls[2]).toEqual(["remarcar", TOKEN, { inicio: LIVRE.inicio }]);
    expect(screen.getByText("Horário remarcado. Até lá!")).toBeTruthy();
    expect(screen.getByRole("heading").textContent).toContain("14:00");
    expect(screen.queryByText("Escolha o novo horário")).toBeNull();
  });

  it("horário ocupado nesse meio: avisa e busca de novo", async () => {
    await abrirEscolha();
    await tocar("14:00");
    chamar.mockResolvedValueOnce({ situacao: "recusado", motivo: "slot_taken" });
    chamar.mockResolvedValueOnce({ situacao: "horarios", horarios: [] });
    await tocar("Remarcar");
    expect(screen.getByRole("alert").textContent).toContain("acabou de ser ocupado");
    expect(screen.getByText("Sem horários livres nesta data.")).toBeTruthy();
  });

  it("troca de data depressa: resposta atrasada não vale, e a confirmação mostra o dia certo", async () => {
    await abrir();
    let atrasada!: (v: unknown) => void;
    chamar.mockReturnValueOnce(new Promise((ok) => (atrasada = ok)));
    await tocar("Remarcar");
    chamar.mockResolvedValueOnce({
      situacao: "horarios",
      horarios: [{ inicio: "2099-01-03T18:00:00Z", rotulo: "15:00" }],
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Nova data"), { target: { value: "2099-01-03" } });
    });
    await act(async () => atrasada({ situacao: "horarios", horarios: [LIVRE] }));
    expect(screen.queryByRole("button", { name: "14:00" })).toBeNull();
    await tocar("15:00");
    expect(screen.getByRole("alertdialog").textContent).toContain("03/01/2099 às 15:00");
  });

  it("última remarcação do link: o sucesso ainda é avisado", async () => {
    await abrirEscolha();
    await tocar("14:00");
    chamar.mockResolvedValueOnce({
      situacao: "ok",
      horario: { ...horario, inicio: LIVRE.inicio, nao_remarca: "limite" },
    });
    await tocar("Remarcar");
    expect(screen.getByText("Horário remarcado. Até lá!")).toBeTruthy();
  });

  it("link que morreu nesse meio: tela de link inválido", async () => {
    await abrir();
    chamar.mockResolvedValueOnce({ situacao: "invalido" });
    await tocar("Remarcar");
    expect(screen.getByRole("heading", { name: "Este link não vale mais" })).toBeTruthy();
  });

  it.each([
    ["janela", /para remarcar, fale com o estabelecimento/],
    ["limite", /já foi remarcado duas vezes/],
  ])("%s só na remarcação: explica e ainda deixa cancelar", async (motivo, texto) => {
    await abrir({ nao_remarca: motivo });
    expect(screen.getByText(texto)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remarcar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancelar horário" })).toBeTruthy();
  });
});
