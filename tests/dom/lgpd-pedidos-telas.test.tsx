import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pedidos LGPD (F2 e F3): o cartão "Seus dados nas lojas" do cliente e a
// página "Pedidos LGPD" do painel. Estados: carregando, vazio, erro com tentar
// de novo, sem permissão; o cliente vê "recebido, a loja tem até dd/mm"; a loja
// apaga os dados (confirmando com a palavra digitada) ou recusa com motivo.

const mocks = vi.hoisted(() => ({
  meus: vi.fn(),
  pedir: vi.fn(),
  cancelar: vi.fn(),
  listar: vi.fn(),
  recusar: vi.fn(),
  anonimizar: vi.fn(),
  abrirCorrecao: vi.fn(),
  corrigir: vi.fn(),
  prazo: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: unknown) => o,
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/lgpd/pedidos.functions", () => ({
  meusPedidosLgpd: mocks.meus,
  pedirExclusaoNaLoja: mocks.pedir,
  cancelarPedidoLgpd: mocks.cancelar,
  listarPedidosLgpdDaLoja: mocks.listar,
  recusarPedidoLgpd: mocks.recusar,
  anonimizarFichaLgpd: mocks.anonimizar,
  abrirCorrecaoLgpd: mocks.abrirCorrecao,
  atenderCorrecaoLgpd: mocks.corrigir,
  FALHA_PEDIDO: "Não conseguimos registrar agora. Tente de novo em instantes.",
  PALAVRA_DE_CONFIRMACAO: "ANONIMIZAR",
  SEM_PERMISSAO: "Você não tem permissão para isso.",
}));
vi.mock("@/lib/lgpd/prazos.functions", () => ({ prazoDosRegistrosTecnicos: mocks.prazo }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: { id: "loja-1" } }) }));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, info: mocks.info },
}));

import { CartaoDadosNasLojas } from "@/components/conta/cartao-dados-nas-lojas";
import { Route } from "@/routes/_authenticated/admin/pedidos-lgpd";

const PaginaDaLoja = (Route as unknown as { component: ComponentType }).component;

const aberto = {
  id: "p1",
  situacao: "aberto" as const,
  pedido_em: "2026-12-15T12:00:00Z",
  prazo_em: "2026-12-30T12:00:00Z",
  respondido_em: null,
  motivo_recusa: null,
  tipo: "exclusao_na_loja",
};

beforeEach(() => {
  for (const f of Object.values(mocks)) f.mockReset();
  // prazo dos registros técnicos aprovado pela dona: 60 meses
  mocks.prazo.mockResolvedValue(60);
  // relógio fixo: os prazos dos exemplos (30/12/2026) não vencem com o tempo
  vi.useFakeTimers({ now: new Date("2026-12-16T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CartaoDadosNasLojas", () => {
  it("carregando, depois vazio", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.meus.mockReturnValue(new Promise((r) => (soltar = r)));
    render(<CartaoDadosNasLojas />);
    expect(screen.getByText(/Carregando seus estabelecimentos/)).toBeTruthy();
    soltar([]);
    await waitFor(() => expect(screen.getByText(/ainda não tem cadastro/)).toBeTruthy());
  });

  it("erro com tentar de novo", async () => {
    mocks.meus.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce([]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() =>
      expect(screen.getByText(/Não conseguimos carregar seus estabelecimentos/)).toBeTruthy(),
    );
    // nome próprio: no /app/perfil há outros cartões com "Tentar de novo"
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Carregar de novo" }));
    await waitFor(() => expect(screen.getByText(/ainda não tem cadastro/)).toBeTruthy());
  });

  it("pedido aberto: 'recebido, a loja tem até dd/mm' e cancelar", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [aberto] }]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() => expect(screen.getByText("Barbearia Um")).toBeTruthy());
    expect(
      screen.getByText("Pedido recebido. A loja tem até 30/12/2026 para responder."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar pedido" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /apagar meus dados/i })).toBeNull();
    expect(screen.queryByText(/anonimiz|foram apagados|serão apagados/i)).toBeNull();
  });

  it("pedir: confirma antes, envia a ficha e recarrega", async () => {
    mocks.meus
      .mockResolvedValueOnce([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [] }])
      .mockResolvedValueOnce([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [aberto] }]);
    mocks.pedir.mockResolvedValue({ resultado: "criado", id: "p1", prazoEm: aberto.prazo_em });
    render(<CartaoDadosNasLojas />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    );
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/pode manter o que a lei obriga/)).toBeTruthy();
    expect(mocks.pedir).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar pedido" }));
    await waitFor(() => expect(mocks.pedir).toHaveBeenCalledWith({ data: { fichaId: "f1" } }));
    await waitFor(() => expect(screen.getByText(/Pedido recebido/)).toBeTruthy());
    expect(mocks.sucesso).toHaveBeenCalledWith(expect.stringContaining("30/12/2026"));
  });

  it("recusado mostra o motivo e deixa pedir de novo", async () => {
    mocks.meus.mockResolvedValue([
      {
        ficha_id: "f1",
        loja: "Barbearia Um",
        pedidos: [
          {
            ...aberto,
            situacao: "recusado",
            respondido_em: "2026-12-20T12:00:00Z",
            motivo_recusa: "Obrigação fiscal",
          },
        ],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() =>
      expect(screen.getByText("A loja recusou em 20/12/2026: Obrigação fiscal")).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    ).toBeTruthy();
  });

  it("novo pedido aberto mantém a recusa anterior visível, com o motivo", async () => {
    mocks.meus.mockResolvedValue([
      {
        ficha_id: "f1",
        loja: "Barbearia Um",
        pedidos: [
          aberto,
          {
            ...aberto,
            id: "p0",
            situacao: "recusado",
            respondido_em: "2026-12-10T12:00:00Z",
            motivo_recusa: "Obrigação fiscal",
          },
        ],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() => expect(screen.getByText(/Pedido recebido/)).toBeTruthy());
    expect(screen.getByText("Pedidos anteriores (1)")).toBeTruthy();
    expect(screen.getByText("A loja recusou em 10/12/2026: Obrigação fiscal")).toBeTruthy();
  });

  it("cancelar quando a loja já respondeu avisa sem dizer 'cancelado'", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [aberto] }]);
    mocks.cancelar.mockResolvedValue("recusado");
    render(<CartaoDadosNasLojas />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar pedido" }));
    await waitFor(() =>
      expect(mocks.info).toHaveBeenCalledWith(
        "O estabelecimento já tinha respondido a este pedido.",
      ),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("prazo vencido sem resposta: o titular vê o atraso e para onde escrever", async () => {
    mocks.meus.mockResolvedValue([
      {
        ficha_id: "f1",
        loja: "Barbearia Um",
        pedidos: [{ ...aberto, prazo_em: "2020-01-15T12:00:00Z" }],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() =>
      expect(screen.getByText(/A loja não respondeu até 15\/01\/2020/)).toBeTruthy(),
    );
    expect(screen.getByText(/contato@brizu\.com\.br/)).toBeTruthy();
  });

  it("pedido que já estava aberto avisa sem dizer 'enviado'", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [] }]);
    mocks.pedir.mockResolvedValue({ resultado: "ja_aberto", prazoEm: aberto.prazo_em });
    render(<CartaoDadosNasLojas />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Enviar pedido" }),
    );
    await waitFor(() =>
      expect(mocks.info).toHaveBeenCalledWith(
        "Já existe um pedido aberto para o seu cadastro em Barbearia Um.",
      ),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("pedido sem ficha (loja ou cadastro apagado): aparece e pode ser cancelado, sem novo pedido", async () => {
    mocks.meus.mockResolvedValue([
      { ficha_id: null, loja: "Loja que saiu", sem_cadastro: true, pedidos: [aberto] },
    ]);
    mocks.cancelar.mockResolvedValue("cancelado");
    render(<CartaoDadosNasLojas />);
    await waitFor(() => expect(screen.getByText("Loja que saiu")).toBeTruthy());
    expect(
      screen.getByText("Seu cadastro neste estabelecimento não existe mais no Brizu."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Seu cadastro nesta loja foi apagado ou passou a outra conta. Você pode encerrar este pedido.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Pedir para apagar/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar pedido" }));
    await waitFor(() => expect(mocks.cancelar).toHaveBeenCalledWith({ data: { pedidoId: "p1" } }));
  });

  it("dados apagados: diz o que fica, por quê e por quanto tempo", async () => {
    mocks.meus.mockResolvedValue([
      {
        ficha_id: null,
        loja: "Barbearia Um",
        sem_cadastro: true,
        pedidos: [{ ...aberto, situacao: "anonimizado", respondido_em: "2026-12-20T12:00:00Z" }],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() =>
      expect(screen.getByText(/A loja apagou seus dados em 20\/12\/2026\./)).toBeTruthy(),
    );
    const texto = screen.getByText(/A loja apagou seus dados/).textContent ?? "";
    expect(texto).toContain("por 5 anos");
    expect(texto).toContain("art. 16, I");
    expect(texto).toContain("consentimentos");
  });

  it("dados apagados sem prazo aprovado: não promete número", async () => {
    mocks.prazo.mockResolvedValue(null);
    mocks.meus.mockResolvedValue([
      {
        ficha_id: null,
        loja: "Barbearia Um",
        sem_cadastro: true,
        pedidos: [{ ...aberto, situacao: "anonimizado", respondido_em: "2026-12-20T12:00:00Z" }],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    const texto = (await screen.findByText(/A loja apagou seus dados/)).textContent ?? "";
    expect(texto).toContain("até o fim do prazo de guarda, que ainda está em definição");
    expect(texto).not.toMatch(/por \d+ (anos|meses)/);
  });

  it("falha ao ler o prazo não esconde os pedidos e o texto não promete número", async () => {
    mocks.prazo.mockRejectedValue(new Error("x"));
    mocks.meus.mockResolvedValue([
      {
        ficha_id: null,
        loja: "Barbearia Um",
        sem_cadastro: true,
        pedidos: [{ ...aberto, situacao: "anonimizado", respondido_em: "2026-12-20T12:00:00Z" }],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    const texto = (await screen.findByText(/A loja apagou seus dados/)).textContent ?? "";
    expect(texto).toContain("não conseguimos mostrar o prazo agora");
    expect(texto).not.toMatch(/por \d+ (anos|meses)/);
    expect(screen.queryByText(/Não conseguimos carregar seus estabelecimentos/)).toBeNull();
    // tentar de novo lê só o prazo e o texto passa a mostrar o aprovado
    mocks.prazo.mockReset();
    mocks.prazo.mockResolvedValue(60);
    fireEvent.click(screen.getByRole("button", { name: "Tentar mostrar o prazo de novo" }));
    await waitFor(() =>
      expect(screen.getByText(/A loja apagou seus dados/).textContent).toContain("por 5 anos"),
    );
    expect(mocks.meus).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Tentar mostrar o prazo de novo" })).toBeNull();
  });

  it("recusa sem motivo não deixa dois-pontos soltos", async () => {
    mocks.meus.mockResolvedValue([
      {
        ficha_id: "f1",
        loja: "Barbearia Um",
        pedidos: [{ ...aberto, situacao: "recusado", respondido_em: "2026-12-20T12:00:00Z" }],
      },
    ]);
    render(<CartaoDadosNasLojas />);
    await waitFor(() => expect(screen.getByText("A loja recusou em 20/12/2026.")).toBeTruthy());
  });

  it("erro técnico ao pedir vira frase em português (F25), nunca o texto cru", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [] }]);
    mocks.pedir.mockRejectedValue(new Error("duplicate key value violates unique constraint"));
    render(<CartaoDadosNasLojas />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Enviar pedido" }),
    );
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Não foi possível concluir o pedido. Tente de novo."),
    );
  });

  it("aparelho a confirmar: diz o que fazer e dá a saída pelo suporte", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [] }]);
    mocks.pedir.mockResolvedValue({ resultado: "confirme_o_aparelho" });
    render(<CartaoDadosNasLojas />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Enviar pedido" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Confirme este aparelho para pedir a exclusão.",
    );
    expect(screen.getByRole("link", { name: "Fale com o Brizu" })).toHaveAttribute(
      "href",
      "/contato",
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("limite do dia avisa sem quebrar", async () => {
    mocks.meus.mockResolvedValue([{ ficha_id: "f1", loja: "Barbearia Um", pedidos: [] }]);
    mocks.pedir.mockResolvedValue({ resultado: "limite" });
    render(<CartaoDadosNasLojas />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir para apagar meus dados em Barbearia Um" }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Enviar pedido" }),
    );
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("muitos pedidos")),
    );
  });
});

describe("Página Pedidos LGPD (painel)", () => {
  it("falha ao ler o prazo não esconde a fila da loja", async () => {
    mocks.prazo.mockRejectedValue(new Error("x"));
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    expect(
      within(dialogo).getByText(/Anamnese.*não conseguimos mostrar o prazo agora/),
    ).toBeTruthy();
  });

  it("a loja pode tentar ler o prazo de novo sem recarregar a fila", async () => {
    mocks.prazo.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(24);
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Tentar mostrar o prazo de novo" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Tentar mostrar o prazo de novo" })).toBeNull(),
    );
    expect(mocks.listar).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Apagar os dados" }));
    expect(within(await screen.findByRole("dialog")).getByText(/Ficam por 2 anos/)).toBeTruthy();
  });

  it("sem prazo aprovado, a confirmação de apagar não promete número", async () => {
    mocks.prazo.mockResolvedValue(null);
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    expect(
      within(dialogo).getByText(
        /Anamnese.*até o fim do prazo de guarda, que ainda está em definição/,
      ),
    ).toBeTruthy();
  });

  it("sem permissão", async () => {
    mocks.listar.mockRejectedValue(new Error("Você não tem permissão para isso."));
    render(<PaginaDaLoja />);
    await waitFor(() => expect(screen.getByText(/Só a dona, o admin ou o gerente/)).toBeTruthy());
  });

  it("vazio e erro com tentar de novo", async () => {
    mocks.listar
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValueOnce({ total: 0, pedidos: [] });
    render(<PaginaDaLoja />);
    await waitFor(() =>
      expect(screen.getByText(/Não conseguimos carregar os pedidos/)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.getByText("Nenhum pedido até agora.")).toBeTruthy());
  });

  it("aberto: recebido com prazo, 'Apagar os dados' e 'Recusar com motivo'", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    render(<PaginaDaLoja />);
    await waitFor(() => expect(screen.getByText("Ana")).toBeTruthy());
    expect(
      screen.getByText("Recebido em 15/12/2026. Prazo para responder: 30/12/2026."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recusar com motivo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apagar os dados" })).toBeTruthy();
    expect(screen.queryByText(/excluiu a conta/)).toBeNull();
  });

  it("apagar exige digitar ANONIMIZAR, avisa que não volta atrás e manda a palavra", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    mocks.anonimizar.mockResolvedValue("anonimizado");
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).getByText(/não pode ser desfeito/)).toBeTruthy();
    expect(within(dialogo).getByText(/Conversas do WhatsApp/)).toBeTruthy();
    expect(within(dialogo).getByText(/Google Contatos/)).toBeTruthy();
    expect(within(dialogo).getByText(/Anamnese, fichas técnicas.*Ficam por 5 anos/)).toBeTruthy();
    const confirmar = within(dialogo).getByRole("button", { name: "Apagar os dados" });
    const campo = within(dialogo).getByLabelText(/digite ANONIMIZAR/);
    expect(confirmar.hasAttribute("disabled")).toBe(true);
    fireEvent.change(campo, { target: { value: "anonimizar" } });
    expect(confirmar.hasAttribute("disabled")).toBe(true);
    fireEvent.change(campo, { target: { value: "ANONIMIZAR" } });
    expect(confirmar.hasAttribute("disabled")).toBe(false);
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(mocks.anonimizar).toHaveBeenCalledWith({
        data: { pedidoId: "p1", confirmacao: "ANONIMIZAR" },
      }),
    );
    expect(mocks.sucesso).toHaveBeenCalledWith(expect.stringContaining("Dados apagados"));
  });

  it("pedido de aparelho que perdeu a confirmação: nada é apagado, e a gestão lê o motivo", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    mocks.anonimizar.mockResolvedValue("aparelho_sem_confirmacao");
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getByLabelText(/digite ANONIMIZAR/), {
      target: { value: "ANONIMIZAR" },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Apagar os dados" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("Nada foi apagado")),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("apagar pedido já respondido avisa que nada foi apagado agora", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana", origem: "titular" }],
    });
    mocks.anonimizar.mockResolvedValue("ja_respondido");
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getByLabelText(/digite ANONIMIZAR/), {
      target: { value: "ANONIMIZAR" },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Apagar os dados" }));
    await waitFor(() =>
      expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining("nada foi apagado")),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("pedido aberto ao excluir a conta diz isso", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Bia", origem: "conta_excluida" }],
    });
    render(<PaginaDaLoja />);
    await waitFor(() => expect(screen.getByText(/excluiu a conta no Brizu/)).toBeTruthy());
  });

  it("respondido pela plataforma: o estabelecimento lê quem foi e a justificativa", async () => {
    const respondido = {
      ...aberto,
      situacao: "anonimizado",
      respondido_em: "2026-12-16T12:00:00Z",
      ficha_id: "f1",
      origem: "titular",
    };
    mocks.listar.mockResolvedValue({
      total: 2,
      pedidos: [
        {
          ...respondido,
          cliente: "Bia",
          pela_plataforma: true,
          plataforma_justificativa: "Conta invadida",
        },
        { ...respondido, id: "p2", cliente: "Lia", pela_plataforma: false },
      ],
    });
    render(<PaginaDaLoja />);
    const bia = (await screen.findByText("Bia")).closest("li")!;
    expect(bia.textContent).toContain(
      "Respondido pelo Brizu, porque ninguém da gestão tinha acesso. Justificativa: Conta invadida",
    );
    expect(screen.getByText("Lia").closest("li")!.textContent).not.toContain("Brizu");
  });

  const semConta = {
    ...aberto,
    ficha_id: "f1",
    cliente: "Bia",
    conferencia: null,
    outras_fichas: 0,
    atendidos: 0,
    horarios_sem_nome: 0,
  };

  it("pedido da página: só apaga depois de dizer como conferiu, e falar pelo número não serve", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [
        { ...semConta, origem: "telefone", outras_fichas: 1, atendidos: 2, horarios_sem_nome: 3 },
      ],
    });
    mocks.anonimizar.mockResolvedValue("anonimizado");
    render(<PaginaDaLoja />);
    expect(
      await screen.findByText(/O número pode ter mudado de dono: confira quem é/),
    ).toBeTruthy();
    expect(
      screen.getByText("Há outra ficha com este número. Ela não é apagada junto."),
    ).toBeTruthy();
    expect(screen.getByText(/também agenda para outras pessoas/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apagar os dados" }));
    const dialogo = await screen.findByRole("dialog");
    // antes de confirmar, no próprio diálogo: quantos horários ficam sem nome
    expect(
      within(dialogo).getByText(
        "Há 3 horários futuros marcados para elas. Eles continuam na agenda, sem o nome.",
      ),
    ).toBeTruthy();
    expect(within(dialogo).queryByLabelText(/número cadastrado/)).toBeNull();
    fireEvent.change(within(dialogo).getByLabelText(/digite ANONIMIZAR/), {
      target: { value: "ANONIMIZAR" },
    });
    const apagar = within(dialogo).getByRole("button", { name: "Apagar os dados" });
    expect(apagar.hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(dialogo).getByLabelText("Vi um documento com foto"));
    fireEvent.click(apagar);
    await waitFor(() =>
      expect(mocks.anonimizar).toHaveBeenCalledWith({
        data: { pedidoId: "p1", confirmacao: "ANONIMIZAR", conferencia: "documento" },
      }),
    );
    expect(mocks.sucesso).toHaveBeenCalledWith(
      "Resposta registrada. Avise a pessoa: ela não acompanha pelo app.",
    );
  });

  it("quem saiu da lista da ficha, mas tem um horário marcado, também aparece no aviso", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...semConta, origem: "balcao", horarios_sem_nome: 1 }],
    });
    render(<PaginaDaLoja />);
    expect(await screen.findByText(/também agenda para outras pessoas/)).toBeTruthy();
    expect(
      screen.getByText(
        "Há 1 horário futuro marcado para elas. Ele continua na agenda, sem o nome.",
      ),
    ).toBeTruthy();
  });

  it("pedido do balcão: não pergunta de novo, e a recusa não promete aviso no app", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...semConta, origem: "balcao", conferencia: "pessoalmente" }],
    });
    mocks.recusar.mockResolvedValue("recusado");
    render(<PaginaDaLoja />);
    expect(await screen.findByText(/Pedido registrado no estabelecimento/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apagar os dados" }));
    let dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).queryByText(/Como você conferiu/)).toBeNull();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Voltar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Recusar com motivo" }));
    dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).queryByText(/vê este texto no app/)).toBeNull();
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), {
      target: { value: "Processo em andamento" },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Registrar recusa" }));
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith(
        "Resposta registrada. Avise a pessoa: ela não acompanha pelo app.",
      ),
    );
  });

  describe("pedido de correção", () => {
    const correcao = { ...semConta, tipo: "correcao", origem: "balcao", conferencia: "documento" };
    const valores = { nome: "Bia", telefone: "11977770001", aniversario: "1904-05-10" };
    const abrir = async (pedido: object, lido: object) => {
      mocks.listar.mockResolvedValue({ total: 1, pedidos: [{ ...correcao, ...pedido }] });
      mocks.abrirCorrecao.mockResolvedValue({ situacao: "aberto", tem_conta: false, ...lido });
      mocks.corrigir.mockResolvedValue("atendido");
      render(<PaginaDaLoja />);
      fireEvent.click(await screen.findByRole("button", { name: "Corrigir os dados" }));
      const dialogo = await screen.findByRole("dialog");
      return {
        dialogo,
        salvar: await within(dialogo).findByRole("button", { name: "Marcar como corrigido" }),
      };
    };

    it("diz o tipo e o que foi marcado, não oferece apagar, e manda só o que mudou", async () => {
      const { dialogo, salvar } = await abrir(
        { campos: ["nome", "aniversario"] },
        { valores: { nome: valores.nome, aniversario: valores.aniversario } },
      );
      expect(screen.getByText("Correção")).toBeTruthy();
      expect(screen.getAllByText("A pessoa marcou: Nome e aniversário.")).toHaveLength(2);
      expect(screen.queryByText("Apagar os dados")).toBeNull();
      expect(within(dialogo).queryByLabelText("Telefone")).toBeNull();
      expect(within(dialogo).queryByLabelText("E-mail")).toBeNull();
      expect(within(dialogo).getByLabelText("Ano")).toHaveProperty("value", "");
      fireEvent.change(within(dialogo).getByLabelText("Nome"), { target: { value: " " } });
      fireEvent.click(salvar);
      expect((await within(dialogo).findByRole("alert")).textContent).toBe("Informe o nome.");
      expect(mocks.corrigir).not.toHaveBeenCalled();
      fireEvent.change(within(dialogo).getByLabelText("Nome"), {
        target: { value: "  Beatriz   Souza " },
      });
      fireEvent.click(salvar);
      await waitFor(() =>
        expect(mocks.corrigir).toHaveBeenCalledWith({
          data: { pedidoId: "p1", valores: { nome: "Beatriz Souza" } },
        }),
      );
      expect(mocks.sucesso).toHaveBeenCalledWith(
        "Resposta registrada. Avise a pessoa: ela não acompanha pelo app.",
      );
    });

    it("pedido da página: só grava depois de dizer como conferiu, sem a opção do telefone", async () => {
      const { dialogo, salvar } = await abrir(
        { campos: ["telefone"], origem: "telefone", conferencia: null },
        { valores: { telefone: valores.telefone } },
      );
      expect(salvar).toHaveProperty("disabled", true);
      expect(within(dialogo).queryByLabelText(/número cadastrado/)).toBeNull();
      fireEvent.click(within(dialogo).getByLabelText("Vi um documento com foto"));
      fireEvent.change(within(dialogo).getByLabelText("Telefone"), {
        target: { value: "(11) 97777-0002" },
      });
      fireEvent.click(salvar);
      await waitFor(() =>
        expect(mocks.corrigir).toHaveBeenCalledWith({
          data: {
            pedidoId: "p1",
            valores: { telefone: "(11) 97777-0002" },
            conferencia: "documento",
          },
        }),
      );
    });

    it("ficha com conta: telefone e e-mail travados, com o motivo", async () => {
      const { dialogo } = await abrir(
        { campos: ["nome", "telefone", "email"] },
        { tem_conta: true, valores: { nome: "Bia", telefone: valores.telefone, email: null } },
      );
      expect(within(dialogo).getByLabelText("Telefone")).toHaveProperty("disabled", true);
      expect(within(dialogo).getByLabelText("E-mail")).toHaveProperty("disabled", true);
      expect(within(dialogo).getByLabelText("Nome")).toHaveProperty("disabled", false);
      expect(within(dialogo).getByText(/só mudam pela conta dela/)).toBeTruthy();
    });

    it("recusa do banco fica no diálogo; abrir que falha deixa tentar de novo", async () => {
      const { dialogo, salvar } = await abrir({ campos: ["outro"] }, { valores: {} });
      expect(within(dialogo).getByText(/corrija na ficha dela antes/)).toBeTruthy();
      mocks.corrigir.mockRejectedValueOnce(
        new Error("Esse número já é de outra ficha deste estabelecimento."),
      );
      fireEvent.click(salvar);
      expect((await within(dialogo).findByRole("alert")).textContent).toBe(
        "Esse número já é de outra ficha deste estabelecimento.",
      );
      cleanup();
      mocks.abrirCorrecao.mockReset();
      mocks.abrirCorrecao
        .mockRejectedValueOnce(new Error("x"))
        .mockResolvedValueOnce({ situacao: "ja_respondido" });
      render(<PaginaDaLoja />);
      fireEvent.click(await screen.findByRole("button", { name: "Corrigir os dados" }));
      const outro = await screen.findByRole("dialog");
      expect(await within(outro).findByText("Não conseguimos abrir o pedido agora.")).toBeTruthy();
      fireEvent.click(within(outro).getByRole("button", { name: "Tentar de novo" }));
      await waitFor(() =>
        expect(mocks.info).toHaveBeenCalledWith(
          "Este pedido já tinha sido respondido ou cancelado; nada foi feito agora.",
        ),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("recusar não fala em manter os dados", async () => {
      mocks.listar.mockResolvedValue({ total: 1, pedidos: [{ ...correcao, campos: ["nome"] }] });
      render(<PaginaDaLoja />);
      fireEvent.click(await screen.findByRole("button", { name: "Recusar com motivo" }));
      expect((await screen.findByRole("dialog")).textContent).toContain(
        "Explique por que o estabelecimento não vai corrigir.",
      );
    });
  });

  it("lista cortada avisa quantos de quantos", async () => {
    mocks.listar.mockResolvedValue({
      total: 612,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana" }],
    });
    render(<PaginaDaLoja />);
    await waitFor(() =>
      expect(screen.getByText("Mostrando 1 de 612 pedidos (os abertos primeiro).")).toBeTruthy(),
    );
  });

  it("erro técnico do banco ao recusar vira frase em português (F25), nunca o texto cru", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana" }],
    });
    mocks.recusar.mockRejectedValue(new Error("new row violates row-level security policy"));
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Recusar com motivo" }));
    fireEvent.change(screen.getByLabelText(/Motivo/), {
      target: { value: "Obrigação fiscal da venda" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recusa" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Você não tem permissão para fazer isso neste estabelecimento.",
      ),
    );
  });

  it("recusar pedido que o cliente já cancelou avisa sem dizer 'registrada'", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana" }],
    });
    mocks.recusar.mockResolvedValue("ja_respondido");
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Recusar com motivo" }));
    fireEvent.change(screen.getByLabelText(/Motivo/), {
      target: { value: "Obrigação fiscal da venda" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Registrar recusa" }));
    await waitFor(() =>
      expect(mocks.info).toHaveBeenCalledWith(
        "Este pedido já tinha sido respondido ou cancelado; a recusa não foi registrada.",
      ),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("recusar exige motivo de 10 caracteres e manda o texto aparado", async () => {
    mocks.listar.mockResolvedValue({
      total: 1,
      pedidos: [{ ...aberto, ficha_id: "f1", cliente: "Ana" }],
    });
    mocks.recusar.mockResolvedValue("recusado");
    render(<PaginaDaLoja />);
    fireEvent.click(await screen.findByRole("button", { name: "Recusar com motivo" }));
    const registrar = await screen.findByRole("button", { name: "Registrar recusa" });
    const campo = screen.getByLabelText(/Motivo/);
    fireEvent.change(campo, { target: { value: "curto" } });
    expect(registrar.hasAttribute("disabled")).toBe(true);
    fireEvent.change(campo, { target: { value: "  Obrigação fiscal da venda  " } });
    expect(registrar.hasAttribute("disabled")).toBe(false);
    fireEvent.click(registrar);
    await waitFor(() =>
      expect(mocks.recusar).toHaveBeenCalledWith({
        data: { pedidoId: "p1", motivo: "Obrigação fiscal da venda" },
      }),
    );
    expect(mocks.sucesso).toHaveBeenCalled();
  });
});
