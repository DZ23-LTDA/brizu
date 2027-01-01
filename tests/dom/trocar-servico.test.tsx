import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Trocar só o serviço pelo detalhe do atendimento. O que muda no banco (comanda, clube, dinheiro, papéis) é provado em
// tests/sql/trocar-servico.sql; aqui, a pergunta, as recusas, a resposta perdida e os toques repetidos.

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  lista: vi.fn(),
  filtros: [] as unknown[],
  toast: vi.fn(),
  toastErro: vi.fn(),
  google: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toast, error: mocks.toastErro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          mocks.filtros.push([tabela, coluna, valor]);
          return q;
        },
        then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
          Promise.resolve(mocks.lista()).then(ok, erro),
      };
      return q;
    },
  },
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: mocks.google,
}));

const { TrocarServico } = await import("@/components/agenda/trocar-servico");
const { RamosDaTelaProvider } = await import("@/hooks/use-texto-do-ramo");

const aoTrocar = vi.fn();
const aoReler = vi.fn();
const TROCA = {
  valor_atual: 80,
  atual_a_confirmar: false,
  valor_novo: 40,
  tipo_novo: "fixo",
  muda_valor: true,
  minutos_atual: 30,
  minutos_novo: 30,
  muda_minutos: false,
  pago: 0,
};

const tela = (ramo = "barbearia", servicoAtual = "corte") => (
  <RamosDaTelaProvider value={[ramo as "barbearia"]}>
    <TrocarServico
      fuso="America/Sao_Paulo"
      appointmentId="ag-1"
      lojaId="loja-1"
      profissional={{ id: "prof-1", name: "Bia" }}
      servicoAtual={servicoAtual}
      descricao="Ana às 10:00 (Corte)"
      onTrocado={aoTrocar}
      onReler={aoReler}
    />
  </RamosDaTelaProvider>
);
const montar = (ramo?: string) => render(tela(ramo));
async function escolher(servico = "barba") {
  fireEvent.click(screen.getByRole("button", { name: "Trocar o serviço de Ana às 10:00 (Corte)" }));
  const dialogo = await screen.findByRole("dialog", { name: "Trocar o serviço" });
  fireEvent.change(await within(dialogo).findByLabelText("Novo serviço"), {
    target: { value: servico },
  });
  return dialogo;
}
const enviar = (dialogo: HTMLElement) =>
  fireEvent.click(within(dialogo).getByRole("button", { name: /^Trocar para/ }));
const responde = (data: unknown) => mocks.rpc.mockResolvedValueOnce({ data, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.filtros.length = 0;
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true, idempotente: false }, error: null });
  mocks.google.mockResolvedValue({});
  mocks.lista.mockReset().mockReturnValue({
    data: [
      { service: { id: "luzes", name: "Luzes" } },
      { service: { id: "corte", name: "Corte" } },
      { service: { id: "barba", name: "Barba" } },
    ],
    error: null,
  });
});
afterEach(cleanup);

describe("Trocar o serviço", () => {
  it("lista só os serviços ativos do profissional, sem o atual, e sem mudança de valor troca direto", async () => {
    montar();
    const dialogo = await escolher();
    expect(
      within(dialogo)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Escolha o serviço", "Barba", "Luzes"]);
    expect(mocks.filtros).toEqual([
      ["professional_services", "shop_id", "loja-1"],
      ["professional_services", "professional_id", "prof-1"],
      ["professional_services", "service.active", true],
    ]);
    enviar(dialogo);
    await waitFor(() => expect(aoTrocar).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_trocar_servico", {
      _appointment_id: "ag-1",
      _service_id: "barba",
      _servico_visto: "corte",
      _confirmar_google: false,
      _confirmar_expediente: false,
    });
    expect(mocks.toast).toHaveBeenCalledWith("Serviço trocado para Barba.", {
      description: undefined,
    });
    await waitFor(() =>
      expect(mocks.google).toHaveBeenCalledWith({ data: { appointmentId: "ag-1" } }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("valor diferente: pergunta com manter marcado e manda o que a pessoa viu", async () => {
    responde({ ok: false, code: "VALOR_DIFERENTE", troca: TROCA });
    responde({ ok: true, idempotente: false, coberto: false, pago: 20, falta: 20 });
    montar();
    enviar(await escolher());
    const pergunta = await screen.findByRole("alertdialog", { name: "Qual valor vale?" });
    expect(within(pergunta).getByText("Barba tem outro valor ou duração.")).toBeInTheDocument();
    expect(within(pergunta).getByRole("radio", { name: /^Manter/ })).toBeChecked();
    fireEvent.click(within(pergunta).getByRole("radio", { name: /^Usar/ }));
    fireEvent.click(within(pergunta).getByRole("button", { name: "Confirmar troca" }));
    await waitFor(() => expect(aoTrocar).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "brizu_trocar_servico",
      expect.objectContaining({ _valor: "usar", _visto: TROCA }),
    );
    expect(mocks.toast.mock.calls[0]![1].description).toMatch(
      /^Já pagos: R\$\s20,00\. Falta receber R\$\s20,00 no atendimento\.$/,
    );
  });

  it("já pagou mais que o novo: usar não confirma e diz o caminho; manter segue", async () => {
    responde({ ok: false, code: "VALOR_DIFERENTE", troca: { ...TROCA, pago: 60 } });
    montar("clinica");
    enviar(await escolher());
    const pergunta = await screen.findByRole("alertdialog", { name: "Qual valor vale?" });
    const confirmar = within(pergunta).getByRole("button", { name: "Confirmar troca" });
    expect(confirmar).toBeEnabled();
    fireEvent.click(within(pergunta).getByRole("radio", { name: /^Usar/ }));
    expect(confirmar).toBeDisabled();
    expect(
      within(pergunta).getByText(
        /^O paciente já pagou R\$\s60,00, mais do que o serviço novo\. Cancele e devolva/,
      ),
    ).toBeInTheDocument();
    expect(within(pergunta).queryByText(/não é automática/)).toBeNull();
  });

  it("recusa: mostra a frase, relê a grade e continua aberto", async () => {
    responde({ ok: false, code: "COMANDA_FECHADA" });
    montar();
    const dialogo = await escolher();
    enviar(dialogo);
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "A comanda já foi fechada. O serviço não pode mais ser trocado.",
    );
    expect(aoReler).toHaveBeenCalledOnce();
    expect(aoTrocar).not.toHaveBeenCalled();
  });

  it("resposta perdida: não diz que trocou nem que falhou; pede para conferir", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "Failed to fetch" } });
    montar();
    const dialogo = await escolher();
    enviar(dialogo);
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "Não foi possível confirmar a troca. Confira o atendimento antes de tentar de novo.",
    );
    expect(aoReler).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("resposta perdida e outra pessoa trocou: repetir manda o que a pessoa viu, fecha e avisa", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "Failed to fetch" } });
    responde({ ok: false, code: "OUTRA_PESSOA_MUDOU" });
    const { rerender } = montar();
    const dialogo = await escolher();
    enviar(dialogo);
    await within(dialogo).findByRole("alert");
    // a grade relida por trás já mostra o serviço que a outra pessoa pôs
    rerender(tela("barbearia", "luzes"));
    enviar(dialogo);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "brizu_trocar_servico",
      expect.objectContaining({ _service_id: "barba", _servico_visto: "corte" }),
    );
    expect(mocks.toastErro).toHaveBeenCalledWith(
      "Outra pessoa já mudou este atendimento. Confira e tente de novo.",
    );
    expect(aoTrocar).not.toHaveBeenCalled();
    // ao abrir de novo, vale o que a tela mostra agora
    await escolher();
    enviar(screen.getByRole("dialog"));
    await waitFor(() => expect(aoTrocar).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "brizu_trocar_servico",
      expect.objectContaining({ _service_id: "barba", _servico_visto: "luzes" }),
    );
  });

  it("fora do expediente: avisa e repete o mesmo pedido com a escolha do valor", async () => {
    responde({ ok: false, code: "VALOR_DIFERENTE", troca: TROCA });
    responde({ ok: false, code: "FORA_DO_EXPEDIENTE" });
    montar();
    enviar(await escolher());
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar troca" }));
    fireEvent.click(await screen.findByRole("button", { name: "Trocar mesmo assim" }));
    await waitFor(() => expect(aoTrocar).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "brizu_trocar_servico",
      expect.objectContaining({ _confirmar_expediente: true, _valor: "manter", _visto: TROCA }),
    );
  });

  it("dois toques seguidos mandam um pedido só", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.rpc.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    montar();
    const dialogo = await escolher();
    const botao = within(dialogo).getByRole("button", { name: "Trocar para Barba" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    await act(async () => soltar({ data: { ok: true, idempotente: false }, error: null }));
    expect(aoTrocar).toHaveBeenCalledOnce();
  });

  it("sem outro serviço diz o que fazer; erro na lista oferece tentar de novo", async () => {
    mocks.lista.mockReturnValueOnce({ data: null, error: { message: "caiu" } });
    montar();
    fireEvent.click(screen.getByRole("button", { name: /^Trocar o serviço/ }));
    mocks.lista.mockReturnValueOnce({
      data: [{ service: { id: "corte", name: "Corte" } }],
      error: null,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(
      await screen.findByText(
        "Bia não faz outro serviço. Ajuste os serviços no cadastro do profissional.",
      ),
    ).toBeInTheDocument();
  });
});
