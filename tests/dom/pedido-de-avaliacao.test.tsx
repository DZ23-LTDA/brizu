// @vitest-environment jsdom
// "Pedir avaliação de novo" no detalhe do atendimento concluído: a marca vira "Pedido de avaliação em
// [data]" para todo papel; o botão é só da gestão; a confirmação avisa que o cliente pode já ter
// recebido; cada recusa tem texto claro; o clique duplo não manda duas vezes.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pedir: vi.fn(),
  ok: vi.fn(),
  erro: vi.fn(),
  aviso: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/barber-notifications.functions", () => ({
  sendPostServiceSurvey: (a: unknown) => mocks.pedir(a),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.ok, error: mocks.erro, warning: mocks.aviso },
}));

const { PedidoDeAvaliacao } = await import("@/components/agenda/pedido-de-avaliacao");
const { desfechoDoPedido: desfecho, textoDoErroDoPedido } =
  await import("@/lib/agenda/pedir-avaliacao-de-novo");
const { textoDoRamo } = await import("@/lib/loja/ramos");
const desfechoDoPedido = (r: Parameters<typeof desfecho>[0], ramo = "salao") =>
  desfecho(r, textoDoRamo([ramo]));

const MARCA = "2026-12-24T15:00:00Z"; // 12:00 em São Paulo

beforeEach(() => {
  mocks.pedir.mockReset().mockResolvedValue({ sent: true });
  mocks.ok.mockReset();
  mocks.erro.mockReset();
  mocks.aviso.mockReset();
});
afterEach(cleanup);

function montar(extra: Partial<React.ComponentProps<typeof PedidoDeAvaliacao>> = {}) {
  const onPedido = vi.fn();
  render(
    <PedidoDeAvaliacao
      appointmentId="ag-1"
      status="completed"
      pedidoEm={MARCA}
      podePedirDeNovo
      fuso="America/Sao_Paulo"
      onPedido={onPedido}
      {...extra}
    />,
  );
  return { onPedido };
}

describe("quem vê o quê", () => {
  it("a marca aparece como 'Pedido de avaliação em [data]' (nunca 'enviado')", () => {
    montar({ podePedirDeNovo: false });
    expect(screen.getByText("Pedido de avaliação em 24/12/2026 às 12:00")).toBeTruthy();
    expect(screen.queryByText(/enviad/i)).toBeNull();
  });

  it("recepção e profissional (sem o direito) leem a data e NÃO veem o botão", () => {
    montar({ podePedirDeNovo: false });
    expect(screen.queryByRole("button", { name: /pedir avaliação de novo/i })).toBeNull();
  });

  it("dona, administrador e gerente (com o direito) veem o botão", () => {
    montar();
    expect(screen.getByRole("button", { name: "Pedir avaliação de novo" })).toBeTruthy();
  });

  it("sem marca ou atendimento não concluído, nada aparece", () => {
    const a = render(
      <PedidoDeAvaliacao
        fuso="America/Sao_Paulo"
        appointmentId="ag-1"
        status="completed"
        pedidoEm={null}
        podePedirDeNovo
      />,
    );
    expect(a.container.innerHTML).toBe("");
    a.unmount();
    const b = render(
      <PedidoDeAvaliacao
        fuso="America/Sao_Paulo"
        appointmentId="ag-1"
        status="confirmed"
        pedidoEm={MARCA}
        podePedirDeNovo
      />,
    );
    expect(b.container.innerHTML).toBe("");
  });
});

describe("pedir de novo", () => {
  it("a confirmação avisa que o cliente pode já ter recebido; só então o servidor é chamado", async () => {
    const { onPedido } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toMatch(/pode já ter recebido/i);
    expect(mocks.pedir).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Pedir de novo" }));
    await waitFor(() => expect(onPedido).toHaveBeenCalled());
    expect(mocks.pedir).toHaveBeenCalledWith({ data: { appointmentId: "ag-1", reenviar: true } });
    expect(mocks.ok).toHaveBeenCalledWith("Pedido de avaliação enviado.");
  });

  it("'Não pedir' fecha sem chamar o servidor", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Não pedir" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.pedir).not.toHaveBeenCalled();
  });

  it("clique duplo no confirmar manda UM pedido só", async () => {
    let liberar: (v: unknown) => void = () => {};
    mocks.pedir.mockReset().mockReturnValue(new Promise((r) => (liberar = r)));
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    await screen.findByRole("alertdialog");
    const confirmar = screen.getByRole("button", { name: "Pedir de novo" });
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    expect(mocks.pedir).toHaveBeenCalledTimes(1);
    await act(async () => liberar({ sent: true }));
  });

  it("entrega incerta: aviso (não 'enviado') pedindo conferir com o cliente", async () => {
    mocks.pedir.mockReset().mockResolvedValue({ sent: false, skipped: "send_error" });
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Pedir de novo" }));
    await waitFor(() =>
      expect(mocks.aviso).toHaveBeenCalledWith(
        expect.stringMatching(/confira com o cliente antes/),
      ),
    );
    expect(mocks.ok).not.toHaveBeenCalled();
  });

  it("recusa do servidor (sem permissão) vira texto claro", async () => {
    mocks.pedir
      .mockReset()
      .mockRejectedValue(new Error("forbidden: only the shop management resends"));
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Pedir de novo" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Só a dona, o administrador e o gerente podem pedir a avaliação de novo.",
      ),
    );
  });
});

describe("resposta perdida", () => {
  it("erro de rede: avisa para conferir a data e a tela relê a marca", async () => {
    mocks.pedir.mockReset().mockRejectedValue(new Error("fetch failed"));
    const { onPedido } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Pedir avaliação de novo" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Pedir de novo" }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls[0]![0])).toMatch(/Confira a data do pedido/);
    await waitFor(() => expect(onPedido).toHaveBeenCalledTimes(1));
  });
});

describe("textos das recusas", () => {
  it.each([
    ["no_phone", /não tem telefone/i],
    ["invalid_phone", /formato que o WhatsApp aceita/i],
    ["opt_out", /pediu para não receber/i],
    ["envio_bloqueado", /pediu para não receber/i],
    ["not_connected", /WhatsApp do estabelecimento não está conectado/i],
    ["provider_unreachable", /Não foi possível falar com o WhatsApp/i],
    ["status_check_failed", /Não foi possível falar com o WhatsApp/i],
    ["shop_not_found", /Não foi possível falar com o WhatsApp/i],
    ["no_instance", /WhatsApp do estabelecimento não está conectado/i],
    ["no_client", /não tem ficha de cliente/i],
    ["not_completed", /ainda não foi concluído/i],
    ["already_sent", /já foi feito agora há pouco/i],
    ["portao_indisponivel", /não foi possível conferir/i],
  ])("%s", (motivo, texto) => {
    const d = desfechoDoPedido({ sent: false, skipped: motivo });
    expect(d.tipo).toBe("nao_enviado");
    expect(d.texto).toMatch(texto);
  });

  it("numa clínica diz paciente", () => {
    expect(desfechoDoPedido({ skipped: "opt_out" }, "clinica").texto).toBe(
      "O paciente pediu para não receber mensagens.",
    );
  });

  it("motivo desconhecido e resposta vazia nunca viram 'enviado'", () => {
    expect(desfechoDoPedido({ skipped: "coisa_nova" }).tipo).toBe("nao_enviado");
    expect(desfechoDoPedido({}).tipo).toBe("nao_enviado");
    expect(desfechoDoPedido(null).tipo).toBe("nao_enviado");
    expect(desfechoDoPedido({ sent: true }).tipo).toBe("enviado");
  });

  it("resposta perdida (rede) não convida a repetir sem conferir", () => {
    expect(textoDoErroDoPedido(new Error("fetch failed"))).toMatch(/Confira a data do pedido/);
    expect(textoDoErroDoPedido("x")).toMatch(/Confira a data do pedido/);
  });
});
