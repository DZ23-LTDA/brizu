// @vitest-environment jsdom
/** Recibo da comanda (item 1.112): situação de agora, sem recibo quando as devoluções não são lidas. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  devolucoes: vi.fn(),
  online: vi.fn(),
  emitente: vi.fn(),
  pacote: vi.fn(),
}));
vi.mock("@/lib/financeiro/sessao-de-pacote", () => ({ lerSessaoDaComanda: banco.pacote }));
vi.mock("@/lib/financeiro/emitente", () => ({ lerEmitenteDaComanda: banco.emitente }));
vi.mock("@/lib/financeiro/devolver-no-balcao", () => ({ lerDevolucoes: banco.devolucoes }));
vi.mock("@/lib/cliente/comprovante", () => ({ lerComprovantePelaEquipe: banco.online }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ReciboDaComanda } from "@/components/comandas/recibo-da-comanda";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { textoDoRecibo, type ComandaDoRecibo } from "@/lib/financeiro/recibo-da-comanda";
import { textoDoRamo } from "@/lib/loja/ramos";

const COMANDA: ComandaDoRecibo = {
  id: "abcdef12-0000-4000-8000-000000000000",
  agendamentoId: "ag-1",
  fechadaEm: "2026-12-20T15:00:00Z",
  cliente: "Ana",
  profissional: "Bia",
  itens: [{ nome: "Corte", quantidade: 1, totalCentavos: 6000 }],
  totalCentavos: 5000,
  descontoCentavos: 1000,
  pagoOnlineCentavos: 2000,
  forma: "pix",
};

const devolucao = (centavos: number, desfeitaEm: string | null = null) => ({
  id: String(centavos),
  centavos,
  forma: "cash",
  desfeitaEm,
});

function abrir(comanda = COMANDA, ramos: string[] = []) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RamosDaTelaProvider value={ramos}>
        <ReciboDaComanda
          comanda={comanda}
          podeConfigurar
          fuso="America/Sao_Paulo"
          acesso="u:owner"
        />
      </RamosDaTelaProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recibo" }));
}
const texto = () => (screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ");

beforeEach(() => {
  banco.devolucoes.mockResolvedValue({ devolucoes: [] });
  banco.pacote.mockResolvedValue(null);
  banco.online.mockResolvedValue({ ok: true, comprovantes: [] });
  banco.emitente.mockResolvedValue({
    estabelecimento: "Salão da Bia",
    razaoSocial: "Bia Beleza Ltda",
    cnpj: "11222333000181",
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("recibo da comanda", () => {
  it("os itens somam o subtotal, e com mais de um aparece o preço de cada", async () => {
    const itens = [
      { nome: "Corte", quantidade: 1, totalCentavos: 6000, unitarioCentavos: 6000 },
      { nome: "Pomada", quantidade: 12, totalCentavos: 4800, unitarioCentavos: 400 },
    ];
    abrir({ ...COMANDA, itens, totalCentavos: 9800 });
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    const soma = itens.reduce((n, i) => n + i.totalCentavos, 0);
    expect(soma).toBe(9800 + COMANDA.descontoCentavos);
    expect(t).toContain("SubtotalR$ 108,00");
    expect(t).toContain("12× Pomada12× R$ 4,00R$ 48,00");
    expect(t).not.toContain("1× R$ 60,00");
  });

  it("várias formas: uma linha por forma, e a marca do banco nunca aparece", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [],
      formas: [
        { forma: "pix", centavos: 2000 },
        { forma: "cash", centavos: 1000 },
      ],
    });
    abrir({ ...COMANDA, forma: "varias" });
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("Pago no local (PIX)R$ 20,00Pago no local (Dinheiro)R$ 10,00");
    expect(t).not.toContain("varias");
  });

  it("formas que não fecham com o pago no local não aparecem", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [],
      formas: [{ forma: "pix", centavos: 999 }],
    });
    abrir({ ...COMANDA, forma: "varias" });
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain("Pago no localR$ 30,00");
    expect(texto()).not.toContain("9,99");
  });

  it("gorjeta: linha própria depois do total, devolvida com menos, total intacto", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [],
      gorjetas: [
        { id: "g1", nome: "Bia", centavos: 1000, forma: "pix", devolvida: false, entregue: null },
        { id: "g2", nome: "Ana", centavos: 500, forma: "cash", devolvida: true, entregue: null },
      ],
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("TotalR$ 50,00");
    expect(t).toContain("Gorjeta para Bia (PIX)R$ 10,00");
    expect(t).toContain("Gorjeta devolvida (Ana)- R$ 5,00menos R$ 5,00");
    expect(t).toContain("A gorjeta não faz parte do valor do serviço.");
  });

  it("leitura sem gorjetas nem formas continua gerando o recibo, sem a nota", async () => {
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).not.toContain("Gorjeta");
  });

  it("marcada como várias e sem as formas: diz só que foi pago no local", async () => {
    abrir({ ...COMANDA, forma: "varias" });
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain("Pago no localR$ 30,00");
    expect(texto()).not.toContain("varias");
  });

  it("mostra itens, desconto, total, o que foi online e no local, e que não é nota fiscal", async () => {
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("Salão da Bia");
    expect(t).toContain("Comanda #abcdef12, fechada em 20/12/2026 às 12:00");
    expect(t).toContain("1× CorteR$ 60,00");
    expect(t).toContain("SubtotalR$ 60,00Desconto- R$ 10,00menos R$ 10,00TotalR$ 50,00");
    expect(t).toContain("Pago pela internetR$ 20,00Pago no local (PIX)R$ 30,00");
    expect(t).toMatch(/Emitido em .* Não é nota fiscal\./);
  });

  it("na clínica, a janela, o papel e o texto enviado dizem paciente; o nome da pessoa não muda", async () => {
    abrir({ ...COMANDA, cliente: "Ana Cliente" }, ["clinica"]);
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain("Imprima ou envie ao paciente.");
    expect(document.getElementById("cupom-impressao")?.textContent).toContain(
      "Paciente: Ana Cliente",
    );
    const enviado = textoDoRecibo({
      estabelecimento: "Clínica",
      comanda: { ...COMANDA, cliente: "Ana Cliente" },
      linhas: [],
      fechamento: null,
      emissao: "Emitido hoje",
      doRamo: textoDoRamo(["clinica"]),
    });
    expect(enviado).toContain("Paciente: Ana Cliente");
  });

  it("mostra a situação de agora: devolvido e estornado; devolução desfeita não entra", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [devolucao(700), devolucao(900, "2026-12-21T10:00:00Z")],
    });
    banco.online.mockResolvedValue({
      ok: true,
      comprovantes: [{ estornadoCentavos: 500, emAndamentoCentavos: 300 }],
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("Devolvido no local (Dinheiro)- R$ 7,00menos R$ 7,00");
    expect(t).not.toContain("R$ 9,00");
    expect(t).toContain(
      "Estornado pela internet- R$ 5,00menos R$ 5,00Devolução pela internet pedidaR$ 3,00",
    );
  });

  it("devolução parcial depois desfeita: some do recibo e as somas voltam às de antes", async () => {
    banco.devolucoes.mockResolvedValue({
      devolucoes: [devolucao(700, "2026-12-21T10:00:00Z")],
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).not.toContain("Devolvido");
    expect(t).toContain(
      "TotalR$ 50,00Pago pela internetR$ 20,00Pago no local (PIX)R$ 30,00Emitido em",
    );
  });

  it("sessão de pacote: o serviço sai com R$ 0,00 e o nome do pacote, sem mudar o total", async () => {
    banco.pacote.mockResolvedValue({
      servico: "Barba",
      pacote: "Dez barbas",
      sessao: 3,
      total: 10,
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("1× Barba, pago pelo pacote Dez barbasR$ 0,00");
    expect(t).toContain("SubtotalR$ 60,00Desconto- R$ 10,00menos R$ 10,00TotalR$ 50,00");
  });

  it("sem conseguir conferir o pacote, não há recibo", async () => {
    banco.pacote.mockRejectedValue(new Error("rede"));
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
  });

  it("sem conseguir ler as devoluções, não há recibo", async () => {
    banco.devolucoes.mockRejectedValue(new Error("rede"));
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(texto()).not.toContain("Total");
    expect(screen.queryByRole("button", { name: /Imprimir/ })).toBeNull();
  });

  it("pago pela internet e estornos não lidos: não há recibo", async () => {
    banco.online.mockResolvedValue({ ok: false });
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(texto()).not.toContain("Pago pela internet");
  });

  it("pago pela internet sem atendimento ligado: não há como conferir, não há recibo", async () => {
    abrir({ ...COMANDA, agendamentoId: null });
    await screen.findByText(/o recibo não foi gerado/);
    expect(banco.online).not.toHaveBeenCalled();
  });

  it("tudo no local: não consulta a internet nem fala em pagamento online", async () => {
    abrir({ ...COMANDA, pagoOnlineCentavos: 0, descontoCentavos: 0 });
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(banco.online).not.toHaveBeenCalled();
    expect(texto()).toContain("TotalR$ 50,00Pago no local (PIX)R$ 50,00");
    expect(texto()).not.toContain("pela internet");
  });

  it("sem emitente lido não há cupom", async () => {
    banco.emitente.mockRejectedValue(new Error("rede"));
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(document.getElementById("cupom-impressao")).toBeNull();
  });

  it("sem CNPJ a linha some do papel, e só fora dele vem o lembrete", async () => {
    banco.emitente.mockResolvedValue({ estabelecimento: "Salão", razaoSocial: null, cnpj: null });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const papel = document.getElementById("cupom-impressao")?.textContent ?? "";
    expect(papel).not.toMatch(/CNPJ|Razão social|Não informado/);
    expect(texto()).toContain("Cadastre o CNPJ em Configurações");
  });

  it("40 itens: o papel inteiro sai fora da janela, na bobina escolhida, com largura e altura", async () => {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 960,
    });
    abrir({
      ...COMANDA,
      itens: Array.from({ length: 40 }, (_, i) => ({
        nome: `Item ${i + 1}`,
        quantidade: 1,
        totalCentavos: 100,
      })),
    });
    const janela = await screen.findByRole("dialog");
    await within(janela).findByText("Total");
    fireEvent.change(within(janela).getByLabelText("Papel"), { target: { value: "58" } });
    const papel = document.getElementById("cupom-impressao") as HTMLElement;
    expect(janela.contains(papel)).toBe(false);
    expect(papel.textContent).toContain("1× Item 40");
    expect(papel.textContent).toContain("Não é nota fiscal.");
    expect(papel.querySelector("style")?.textContent).toContain("size: 58mm 260mm; margin: 0;");
    expect(window.localStorage.getItem("brizu:papel-do-cupom")).toBe("58");
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    window.localStorage.clear();
  });

  it("aparelho em que imprimir não faz nada: avisa para compartilhar", async () => {
    window.print = vi.fn();
    abrir();
    const janela = await screen.findByRole("dialog");
    await within(janela).findByText("Total");
    fireEvent.click(within(janela).getByRole("button", { name: /Imprimir/ }));
    await screen.findByText(/use Compartilhar/, undefined, { timeout: 3000 });
  });
});
