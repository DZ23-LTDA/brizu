// @vitest-environment jsdom
/** Recibo da comanda (itens 1.112 e 1.277): uma leitura só, sem recibo quando ela falha, e o arquivo PDF. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: banco.rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ReciboDaComanda } from "@/components/comandas/recibo-da-comanda";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { textoDoRecibo, type ComandaDoRecibo } from "@/lib/financeiro/recibo-da-comanda";
import { textoDoRamo } from "@/lib/loja/ramos";

const BAIXANDO = "O PDF está sendo baixado. Se não aparecer nos arquivos baixados, toque de novo.";
const ID = "abcdef12-0000-4000-8000-000000000000";
const COMANDA = {
  id: ID,
  closed_at: "2026-12-20T15:00:00Z",
  total_cents: 5000,
  discount_cents: 1000,
  pago_online_cents: 2000,
  payment_method: "pix",
  profissional: "Bia",
};
const DADOS = {
  estabelecimento: "Salão da Bia",
  razao_social: "Bia Beleza Ltda",
  cnpj: "11222333000181",
  fuso: "America/Sao_Paulo",
  cliente: "Ana",
  pacote: null,
  comanda: COMANDA,
  itens: [{ name: "Corte", quantity: 1, total_cents: 6000, unit_price_cents: 6000 }],
  formas: [],
  gorjetas: [],
  devolucoes: [],
  estornado_cents: 0,
  em_andamento_cents: 0,
};

const responde = (mudancas: Record<string, unknown> = {}) =>
  banco.rpc.mockResolvedValue({ data: { ...DADOS, ...mudancas }, error: null });

function abrir(ramos: string[] = []) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RamosDaTelaProvider value={ramos}>
        <ReciboDaComanda comandaId={ID} podeConfigurar acesso="u:owner" />
      </RamosDaTelaProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recibo" }));
}
const texto = () => (screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ");
async function aberto() {
  const janela = await screen.findByRole("dialog");
  await within(janela).findByText("Total");
  return janela;
}

beforeEach(() => {
  responde();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
  document.documentElement.removeAttribute("data-app-nativo");
  window.localStorage.clear();
});

describe("recibo da comanda", () => {
  it("os itens somam o subtotal, e com mais de um aparece o preço de cada", async () => {
    responde({
      comanda: { ...COMANDA, total_cents: 9800 },
      itens: [
        { name: "Corte", quantity: 1, total_cents: 6000, unit_price_cents: 6000 },
        { name: "Pomada", quantity: 12, total_cents: 4800, unit_price_cents: 400 },
      ],
    });
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("SubtotalR$ 108,00");
    expect(t).toContain("12× Pomada12× R$ 4,00R$ 48,00");
    expect(t).not.toContain("1× R$ 60,00");
    expect(banco.rpc).toHaveBeenCalledWith("brizu_cupom_da_comanda", { _comanda_id: ID });
  });

  it("várias formas: uma linha por forma, e a marca do banco nunca aparece", async () => {
    responde({
      comanda: { ...COMANDA, payment_method: "varias" },
      formas: [
        { forma: "pix", centavos: 2000 },
        { forma: "cash", centavos: 1000 },
      ],
    });
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("Pago no local (PIX)R$ 20,00Pago no local (Dinheiro)R$ 10,00");
    expect(t).not.toContain("varias");
  });

  it("formas que não fecham com o pago no local não aparecem", async () => {
    responde({
      comanda: { ...COMANDA, payment_method: "varias" },
      formas: [{ forma: "pix", centavos: 999 }],
    });
    abrir();
    await aberto();
    expect(texto()).toContain("Pago no localR$ 30,00");
    expect(texto()).not.toContain("9,99");
    expect(texto()).not.toContain("varias");
  });

  it("gorjeta: linha própria depois do total, devolvida com menos, total intacto", async () => {
    responde({
      gorjetas: [
        { nome: "Bia", centavos: 1000, forma: "pix", devolvida: false },
        { nome: "Ana", centavos: 500, forma: "cash", devolvida: true },
      ],
    });
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("TotalR$ 50,00");
    expect(t).toContain("Gorjeta para Bia (PIX)R$ 10,00");
    expect(t).toContain("Gorjeta devolvida (Ana)- R$ 5,00menos R$ 5,00");
    expect(t).toContain("A gorjeta não faz parte do valor do serviço.");
  });

  it("mostra itens, desconto, total, o que foi online e no local, e que não é nota fiscal", async () => {
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("Salão da Bia");
    expect(t).toContain("Comanda #abcdef12, fechada em 20/12/2026 às 12:00");
    expect(t).toContain("Cliente: Ana");
    expect(t).toContain("Atendimento com Bia");
    expect(t).toContain("1× CorteR$ 60,00");
    expect(t).toContain("SubtotalR$ 60,00Desconto- R$ 10,00menos R$ 10,00TotalR$ 50,00");
    expect(t).toContain("Pago pela internetR$ 20,00Pago no local (PIX)R$ 30,00");
    expect(t).not.toContain("Gorjeta");
    expect(t).toMatch(/Emitido em .* Não é nota fiscal\./);
  });

  it("na clínica, a janela, o papel e o texto enviado dizem paciente; o nome da pessoa não muda", async () => {
    responde({ cliente: "Ana Cliente" });
    abrir(["clinica"]);
    await aberto();
    expect(texto()).toContain("Imprima ou envie ao paciente.");
    expect(document.getElementById("cupom-impressao")?.textContent).toContain(
      "Paciente: Ana Cliente",
    );
    const comanda: ComandaDoRecibo = {
      id: ID,
      agendamentoId: null,
      fechadaEm: null,
      cliente: "Ana Cliente",
      profissional: null,
      itens: [],
      totalCentavos: 0,
      descontoCentavos: 0,
      pagoOnlineCentavos: 0,
      forma: null,
    };
    const enviado = textoDoRecibo({
      estabelecimento: "Clínica",
      comanda,
      linhas: [],
      fechamento: null,
      emissao: "Emitido hoje",
      doRamo: textoDoRamo(["clinica"]),
    });
    expect(enviado).toContain("Paciente: Ana Cliente");
  });

  it("mostra a situação de agora: devolvido, estornado e devolução pedida", async () => {
    responde({
      devolucoes: [{ centavos: 700, forma: "cash" }],
      estornado_cents: 500,
      em_andamento_cents: 300,
    });
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("Devolvido no local (Dinheiro)- R$ 7,00menos R$ 7,00");
    expect(t).toContain(
      "Estornado pela internet- R$ 5,00menos R$ 5,00Devolução pela internet pedidaR$ 3,00",
    );
  });

  it("sessão de pacote: o serviço sai com R$ 0,00 e o nome do pacote, sem mudar o total", async () => {
    responde({ pacote: { servico: "Barba", pacote: "Dez barbas" } });
    abrir();
    await aberto();
    const t = texto();
    expect(t).toContain("1× Barba, pago pelo pacote Dez barbasR$ 0,00");
    expect(t).toContain("SubtotalR$ 60,00Desconto- R$ 10,00menos R$ 10,00TotalR$ 50,00");
  });

  it("falha na leitura: não há recibo nem botão para gerar o papel", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    abrir();
    await screen.findByText(/o recibo não foi gerado/);
    expect(texto()).not.toContain("Total");
    expect(screen.queryByRole("button", { name: /Imprimir|PDF/ })).toBeNull();
    expect(document.getElementById("cupom-impressao")).toBeNull();
  });

  it("acesso que não abre esta comanda: diz por quê, sem valores", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: null });
    abrir();
    await screen.findByText(/não abre o recibo desta comanda/);
    expect(texto()).not.toContain("Total");
    expect(screen.queryByRole("button", { name: /PDF/ })).toBeNull();
  });

  it("sem conexão: diz que espera a conexão, em vez de girar, e não chama o banco", async () => {
    onlineManager.setOnline(false);
    abrir();
    await screen.findByText(/Você está sem conexão/);
    expect(screen.queryByText(/Montando o recibo/)).toBeNull();
    expect(banco.rpc).not.toHaveBeenCalled();
  });

  it("sem CNPJ a linha some do papel, e só fora dele vem o lembrete", async () => {
    responde({ razao_social: null, cnpj: null });
    abrir();
    await aberto();
    const papel = document.getElementById("cupom-impressao")?.textContent ?? "";
    expect(papel).not.toMatch(/CNPJ|Razão social|Não informado/);
    expect(texto()).toContain("Cadastre o CNPJ em Configurações");
  });

  it("40 itens: o papel inteiro sai fora da janela, na bobina escolhida, com largura e altura", async () => {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 960,
    });
    responde({
      itens: Array.from({ length: 40 }, (_, i) => ({
        name: `Item ${i + 1}`,
        quantity: 1,
        total_cents: 100,
      })),
    });
    abrir();
    const janela = await aberto();
    fireEvent.change(within(janela).getByLabelText("Papel"), { target: { value: "58" } });
    const papel = document.getElementById("cupom-impressao") as HTMLElement;
    expect(janela.contains(papel)).toBe(false);
    expect(papel.textContent).toContain("1× Item 40");
    expect(papel.textContent).toContain("Não é nota fiscal.");
    expect(papel.querySelector("style")?.textContent).toContain("size: 58mm 260mm; margin: 0;");
    expect(window.localStorage.getItem("brizu:papel-do-cupom")).toBe("58");
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  });

  it("aparelho em que imprimir não faz nada: avisa para compartilhar o PDF", async () => {
    window.print = vi.fn();
    abrir();
    const janela = await aberto();
    fireEvent.click(within(janela).getByRole("button", { name: /Imprimir/ }));
    await screen.findByText(/use Compartilhar PDF/, undefined, { timeout: 3000 });
  });
});

describe("arquivo PDF do recibo", () => {
  const cliques: { nome: string }[] = [];
  const arquivos: Blob[] = [];
  beforeEach(() => {
    cliques.length = 0;
    arquivos.length = 0;
    URL.createObjectURL = vi.fn((b: Blob) => {
      arquivos.push(b);
      return "blob:prova";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      cliques.push({ nome: this.download });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const lerArquivo = (b: Blob) =>
    new Promise<string>((ok) => {
      const leitor = new FileReader();
      leitor.onload = () => ok(String(leitor.result));
      leitor.readAsText(b, "latin1");
    });
  const botao = async (nome: string) => within(await aberto()).getByRole("button", { name: nome });
  const comCompartilhar = (share: () => Promise<void>, canShare = () => true) => {
    const chamada = vi.fn(share);
    vi.stubGlobal("navigator", { onLine: true, share: chamada, canShare });
    return chamada;
  };

  it("baixar: PDF no papel escolhido, com nome sem dado de ninguém", async () => {
    abrir();
    const janela = await aberto();
    fireEvent.change(within(janela).getByLabelText("Papel"), { target: { value: "80" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Baixar PDF" }));
    expect(cliques).toEqual([{ nome: "cupom-abcdef12.pdf" }]);
    const pdf = await lerArquivo(arquivos[0]!);
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("/Courier");
    expect(pdf).not.toContain("/Helvetica");
    expect(toast.success).toHaveBeenCalledWith(BAIXANDO);
  });

  it("compartilhar: entrega o arquivo ao aparelho e não baixa nada", async () => {
    const share = comCompartilhar(async () => {});
    abrir();
    fireEvent.click(await botao("Compartilhar PDF"));
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const dados = share.mock.calls[0] as unknown as [{ files: File[] }];
    expect(dados[0].files[0]!.name).toBe("cupom-abcdef12.pdf");
    expect(dados[0].files[0]!.type).toBe("application/pdf");
    expect(cliques).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("aparelho que não compartilha arquivo: baixa e avisa", async () => {
    const share = comCompartilhar(
      async () => {},
      () => false,
    );
    abrir();
    fireEvent.click(await botao("Compartilhar PDF"));
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        `Este aparelho não compartilha arquivos. ${BAIXANDO}`,
      ),
    );
    expect(share).not.toHaveBeenCalled();
    expect(cliques).toHaveLength(1);
  });

  it("fechar a janela de compartilhar: não baixa nem reclama", async () => {
    const share = comCompartilhar(async () => {
      throw Object.assign(new Error("fechou"), { name: "AbortError" });
    });
    abrir();
    fireEvent.click(await botao("Compartilhar PDF"));
    await vi.waitFor(() => expect(share).toHaveBeenCalled());
    expect(cliques).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("compartilhar falhou: baixa e avisa", async () => {
    comCompartilhar(async () => {
      throw new Error("negado");
    });
    abrir();
    fireEvent.click(await botao("Compartilhar PDF"));
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`Não foi possível compartilhar. ${BAIXANDO}`),
    );
    expect(cliques).toHaveLength(1);
  });

  it("no aplicativo sem compartilhar arquivo: não finge que salvou", async () => {
    document.documentElement.setAttribute("data-app-nativo", "1");
    abrir();
    fireEvent.click(await botao("Baixar PDF"));
    fireEvent.click(await botao("Compartilhar PDF"));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(toast.error).toHaveBeenCalledWith(
      "No aplicativo ainda não dá para salvar o PDF. Abra o Brizu no navegador.",
    );
    expect(cliques).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("se o arquivo não puder ser gerado, avisa", async () => {
    URL.createObjectURL = vi.fn(() => {
      throw new Error("sem memória");
    });
    abrir();
    fireEvent.click(await botao("Baixar PDF"));
    expect(toast.error).toHaveBeenCalledWith("Não foi possível gerar o PDF. Tente de novo.");
  });
});
