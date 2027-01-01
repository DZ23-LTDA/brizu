import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Quem não tem conta: a página /lgpd (código no celular) e o pedido no balcão, pela ficha.

const mocks = vi.hoisted(() => ({
  enviar: vi.fn(),
  pedir: vi.fn(),
  buscar: vi.fn(),
  registrar: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/lgpd/pedido-sem-conta.functions", () => ({
  enviarCodigoDeExclusao: mocks.enviar,
  pedirExclusaoPeloTelefone: mocks.pedir,
}));
vi.mock("@/lib/lgpd/pedidos.functions", () => ({
  FALHA_PEDIDO: "Não conseguimos registrar agora. Tente de novo em instantes.",
  registrarPedidoNoBalcao: mocks.registrar,
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({ searchBarberCatalog: mocks.buscar }));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));

import { PedidoNoBalcao } from "@/components/lgpd/pedido-no-balcao";
import { PedirSemConta } from "@/components/lgpd/pedir-sem-conta";

const APAGAR = { tipo: "exclusao_na_loja" };
const LOJA = { slug: "salao-da-ana", nome: "Salão da Ana" };
const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));

async function pedirCodigo() {
  fireEvent.change(screen.getByLabelText("Celular com DDD"), {
    target: { value: "(11) 97777-0001" },
  });
  clicar("Enviar código");
}
async function confirmar() {
  fireEvent.change(await screen.findByLabelText("Código recebido"), {
    target: { value: "123456" },
  });
  clicar("Confirmar pedido");
}

beforeEach(() => {
  for (const f of Object.values(mocks)) f.mockReset();
  mocks.enviar.mockResolvedValue({ ok: true });
  mocks.pedir.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("PedirSemConta", () => {
  it("do link da página: celular, código e a resposta que não diz se há cadastro", async () => {
    render(<PedirSemConta inicial={LOJA} />);
    expect(screen.getByText("Salão da Ana")).toBeTruthy();
    await pedirCodigo();
    await confirmar();
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "Número confirmado. Se houver cadastro com ele nesse estabelecimento, o pedido foi enviado e a resposta deve chegar em até 15 dias. Por segurança, não informamos aqui se o cadastro existe.",
    );
    // o envio do código não leva o estabelecimento
    expect(mocks.enviar).toHaveBeenCalledWith({
      data: { phone: "(11) 97777-0001", turnstileToken: undefined },
    });
    expect(mocks.pedir).toHaveBeenCalledWith({
      data: { slug: "salao-da-ana", phone: "(11) 97777-0001", code: "123456", pedido: APAGAR },
    });
  });

  it("corrigir: só envia o código depois de marcar o que está errado", async () => {
    render(<PedirSemConta inicial={LOJA} />);
    fireEvent.click(screen.getByLabelText("Corrigir um dado"));
    fireEvent.change(screen.getByLabelText("Celular com DDD"), {
      target: { value: "(11) 97777-0001" },
    });
    const enviar = screen.getByRole("button", { name: "Enviar código" });
    expect(enviar).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("E-mail"));
    fireEvent.click(enviar);
    await confirmar();
    await screen.findByRole("status");
    expect(mocks.pedir.mock.calls[0][0].data.pedido).toEqual({
      tipo: "correcao",
      campos: ["email"],
    });
  });

  it("telefone novo é provado por um código próprio antes de o pedido seguir", async () => {
    render(<PedirSemConta inicial={LOJA} />);
    fireEvent.click(screen.getByLabelText("Corrigir um dado"));
    fireEvent.click(screen.getByLabelText("Nome"));
    fireEvent.click(screen.getByLabelText("Telefone"));
    fireEvent.change(screen.getByLabelText("Nome: como deve ficar?"), {
      target: { value: " Ana Lima " },
    });
    fireEvent.change(screen.getByLabelText("Telefone: como deve ficar?"), {
      target: { value: "(11) 96666-0002" },
    });
    await pedirCodigo();
    fireEvent.change(await screen.findByLabelText("Código recebido"), {
      target: { value: "123456" },
    });
    clicar("Continuar");
    fireEvent.change(await screen.findByLabelText("Código recebido no número novo"), {
      target: { value: "654321" },
    });
    expect(screen.getByText("Enviamos um código para o número novo.")).toBeTruthy();
    expect(mocks.enviar.mock.calls[1][0].data).toMatchObject({
      phone: "(11) 96666-0002",
      para: "numero_novo",
    });
    expect(mocks.pedir).not.toHaveBeenCalled();
    clicar("Confirmar pedido");
    await screen.findByText(/Número confirmado/);
    expect(mocks.pedir.mock.calls[0][0].data).toMatchObject({
      code: "123456",
      comoFicar: { nome: "Ana Lima", telefone: "(11) 96666-0002", codigoDoTelefone: "654321" },
    });
  });

  it("e-mail não pede valor novo: a página diz que só dá para retirar", () => {
    render(<PedirSemConta inicial={LOJA} />);
    fireEvent.click(screen.getByLabelText("Corrigir um dado"));
    fireEvent.click(screen.getByLabelText("E-mail"));
    expect(
      screen.getByText("Posso retirar o e-mail errado. Para usar outro, crie sua conta com ele."),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/E-mail: como deve ficar/)).toBeNull();
  });

  it("busca: escolhe da lista, sem perfil que ninguém assumiu", async () => {
    mocks.buscar.mockResolvedValue({
      items: [
        { slug: "sem-dono", name: "Sem Dono", claim_state: "UNCLAIMED" },
        { slug: "salao-da-ana", name: "Salão da Ana", city: "Campinas", claim_state: "VERIFIED" },
      ],
    });
    render(<PedirSemConta inicial={null} />);
    expect(
      screen.getByText("Não achou? Abra a página do estabelecimento ou peça direto a ele."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Estabelecimento"), { target: { value: "ana" } });
    fireEvent.click(await screen.findByRole("button", { name: /Salão da Ana/ }));
    expect(screen.queryByText("Sem Dono")).toBeNull();
    expect(screen.getByRole("button", { name: "Trocar" })).toBeTruthy();
  });

  it("falha na busca é dita, nunca vira 'não achou'", async () => {
    mocks.buscar.mockRejectedValue(new Error("x"));
    render(<PedirSemConta inicial={null} />);
    fireEvent.change(screen.getByLabelText("Estabelecimento"), { target: { value: "ana" } });
    expect(await screen.findByText("Não foi possível buscar agora. Tente de novo.")).toBeTruthy();
  });

  it("número errado nem chega ao servidor", async () => {
    render(<PedirSemConta inicial={LOJA} />);
    fireEvent.change(screen.getByLabelText("Celular com DDD"), { target: { value: "123" } });
    clicar("Enviar código");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Use um telefone do Brasil com DDD.",
    );
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it.each([
    ["limite", "Muitas tentativas. Espere 10 minutos."],
    ["falha", "Não foi possível enviar o código agora. Tente de novo."],
  ])("envio recusado (%s)", async (motivo, texto) => {
    mocks.enviar.mockResolvedValue({ ok: false, motivo });
    render(<PedirSemConta inicial={LOJA} />);
    await pedirCodigo();
    expect((await screen.findByRole("alert")).textContent).toBe(texto);
  });

  it("código errado: avisa e deixa voltar para pedir outro", async () => {
    mocks.pedir.mockResolvedValue({ ok: false, motivo: "codigo" });
    render(<PedirSemConta inicial={LOJA} />);
    await pedirCodigo();
    await confirmar();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Código inválido ou vencido. Peça outro.",
    );
    clicar("Voltar");
    expect(screen.getByRole("button", { name: "Enviar código" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PedidoNoBalcao", () => {
  const abrir = () => {
    render(<PedidoNoBalcao fichaId="f1" />);
    clicar("Registrar pedido sobre os dados");
  };

  it("só registra depois de dizer como conferiu", async () => {
    mocks.registrar.mockResolvedValue({
      resultado: "criado",
      id: "p1",
      prazoEm: "2027-01-11T12:00:00Z",
    });
    abrir();
    expect(screen.getByRole("button", { name: "Registrar pedido" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByLabelText("Vi um documento com foto"));
    clicar("Registrar pedido");
    expect(
      await screen.findByText("Pedido registrado. Prazo para responder: 11/01/2027."),
    ).toBeTruthy();
    expect(mocks.registrar).toHaveBeenCalledWith({
      data: { fichaId: "f1", conferencia: "documento", pedido: APAGAR },
    });
  });

  it("trocar o telefone tira a opção de quem só falou pelo número", async () => {
    mocks.registrar.mockResolvedValue({
      resultado: "criado",
      id: "p1",
      prazoEm: "2027-01-11T12:00:00Z",
    });
    abrir();
    fireEvent.click(screen.getByLabelText("Corrigir um dado"));
    fireEvent.click(screen.getByLabelText("Nome"));
    fireEvent.click(screen.getByLabelText("Falei com ela pelo número cadastrado"));
    const registrar = screen.getByRole("button", { name: "Registrar pedido" });
    expect(registrar).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByLabelText("Telefone"));
    expect(screen.queryByLabelText("Falei com ela pelo número cadastrado")).toBeNull();
    expect(registrar).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("Pessoalmente, já conheço"));
    fireEvent.click(registrar);
    await screen.findByText(/Pedido registrado/);
    expect(mocks.registrar).toHaveBeenCalledWith({
      data: {
        fichaId: "f1",
        conferencia: "pessoalmente",
        pedido: { tipo: "correcao", campos: ["nome", "telefone"] },
      },
    });
  });

  it("já aberto, e falha com nova tentativa", async () => {
    mocks.registrar
      .mockRejectedValueOnce(new Error("duplicate key"))
      .mockResolvedValueOnce({ resultado: "ja_aberto", prazoEm: "2027-01-11T12:00:00Z" });
    abrir();
    fireEvent.click(screen.getByLabelText("Pessoalmente, já conheço"));
    clicar("Registrar pedido");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Não conseguimos registrar/);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Registrar pedido" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    clicar("Registrar pedido");
    expect(
      await screen.findByText("Já existe um pedido aberto deste tipo para esta pessoa."),
    ).toBeTruthy();
  });
});
