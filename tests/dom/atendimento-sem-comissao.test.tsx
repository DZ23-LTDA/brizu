import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import {
  MeusAtendimentosSemComissao,
  SemComissaoDoEstabelecimento,
} from "@/components/comissoes/sem-comissao";
import { fraseDaComissao } from "@/lib/financeiro/sem-comissao";

const atendimento = (mudar = {}) => ({
  atendimento: "a1",
  dia: "20/12/2026 10:00",
  servico: "Corte",
  base_centavos: 5000,
  motivo: "servico_zero",
  pode_pedir: true,
  pedidos: [] as unknown[],
  ...mudar,
});
const pedido = (mudar = {}) => ({
  id: 7,
  profissional: "Ana",
  dia: "20/12/2026 10:00",
  servico: "Corte",
  base_centavos: 5000,
  motivo: "servico_zero",
  sugestao_centavos: 2000,
  texto: "combinamos 40%",
  aberto_em: "21/12/2026",
  ...mudar,
});
const responder = (leituras: Record<string, unknown>) =>
  rpc.mockImplementation((nome: string) =>
    Promise.resolve({ data: leituras[nome] ?? { ok: true }, error: null }),
  );
const chamadas = (nome: string) => rpc.mock.calls.filter(([n]) => n === nome);

afterEach(() => {
  cleanup();
  rpc.mockReset();
});

describe("atendimentos sem comissão do profissional", () => {
  it("mostra o motivo e pede; sem valor não há botão", async () => {
    responder({
      brizu_sem_comissao_minhas: {
        total: 60,
        itens: [
          atendimento(),
          atendimento({
            atendimento: "a2",
            motivo: "sem_preco",
            base_centavos: 0,
            pode_pedir: false,
          }),
        ],
      },
    });
    render(<MeusAtendimentosSemComissao loja="loja-a" />);
    expect(await screen.findByText("O serviço está com 0% de comissão")).toBeInTheDocument();
    expect(screen.getByText("O atendimento foi concluído sem preço")).toBeInTheDocument();
    expect(screen.getByText(/Mostrando os 2 mais novos de 60/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Deveria ter comissão" }));
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveTextContent("Não escreva dados de clientes.");
    fireEvent.change(within(dialogo).getByRole("textbox"), { target: { value: "combinado" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar" }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_pedir_comissao", {
        _appointment_id: "a1",
        _texto: "combinado",
      }),
    );
    // a lista é lida de novo
    await waitFor(() => expect(chamadas("brizu_sem_comissao_minhas")).toHaveLength(2));
  });

  it("pedido em aberto pode ser retirado; o respondido mostra a explicação", async () => {
    responder({
      brizu_retirar_pedido_de_comissao: true,
      brizu_sem_comissao_minhas: {
        total: 1,
        itens: [
          atendimento({
            pode_pedir: false,
            pedidos: [
              {
                id: 5,
                situacao: "mantido",
                texto: null,
                aberto_em: "20/12/2026",
                resposta: "cortesia",
                respondido_em: "21/12/2026",
                respondido_por: "Marta",
              },
              {
                id: 6,
                situacao: "aberto",
                texto: "Apagado",
                aberto_em: "22/12/2026",
                resposta: null,
                respondido_em: null,
                respondido_por: null,
              },
            ],
          }),
        ],
      },
    });
    render(<MeusAtendimentosSemComissao loja="loja-a" />);
    expect(
      await screen.findByText("Mantido sem comissão em 21/12/2026, por Marta: cortesia"),
    ).toBeInTheDocument();
    // o cadastro do cliente foi anonimizado: o pedido segue aberto, e a tela diz que o texto saiu
    expect(
      screen.getByText("Pedida em 22/12/2026: texto apagado por privacidade"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retirar pedido" }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_retirar_pedido_de_comissao", { _pedido_id: 6 }),
    );
  });

  it("nada a mostrar: nenhum quadro vazio; falha: avisa e tenta de novo", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "caiu" } });
    rpc.mockResolvedValue({ data: { total: 0, itens: [] }, error: null });
    const { container } = render(<MeusAtendimentosSemComissao loja="loja-a" />);
    await screen.findByText("Não foi possível ver os atendimentos sem comissão.");
    fireEvent.click(screen.getByRole("button", { name: /tentar/i }));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});

describe("atendimentos sem comissão do estabelecimento", () => {
  const abrir = async (p = pedido()) => {
    const onMudou = vi.fn();
    responder({
      brizu_sem_comissao_da_loja: {
        por_motivo: [{ motivo: "servico_zero", quantos: 12 }],
        pedidos: [p],
      },
    });
    render(<SemComissaoDoEstabelecimento loja="loja-a" onMudou={onMudou} />);
    expect(await screen.findByText("12")).toBeInTheDocument();
    // a primeira vista é por motivo, sem nome de ninguém
    expect(screen.queryByText("Ana")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver 1 pedido à espera de resposta" }));
    expect(screen.getByText("Ana")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Responder" }));
    return { onMudou, dialogo: await screen.findByRole("dialog") };
  };

  it("cria com o valor sugerido, só depois de explicar", async () => {
    const { onMudou, dialogo } = await abrir();
    expect(within(dialogo).getByLabelText("Valor da comissão (R$)")).toHaveValue("20,00");
    const criar = within(dialogo).getByRole("button", { name: "Criar comissão" });
    expect(criar).toBeDisabled();
    fireEvent.change(within(dialogo).getByLabelText("Explique a decisão"), {
      target: { value: "certo" },
    });
    fireEvent.click(criar);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_responder_pedido_de_comissao", {
        _pedido_id: 7,
        _resposta: "certo",
        _centavos: 2000,
      }),
    );
    await waitFor(() => expect(onMudou).toHaveBeenCalled());
  });

  it("mantém sem comissão, e a recusa do banco aparece na janela", async () => {
    const { onMudou, dialogo } = await abrir(pedido({ sugestao_centavos: null }));
    expect(within(dialogo).getByLabelText("Valor da comissão (R$)")).toHaveValue("");
    fireEvent.change(within(dialogo).getByLabelText("Explique a decisão"), {
      target: { value: "cortesia" },
    });
    expect(within(dialogo).getByRole("button", { name: "Criar comissão" })).toBeDisabled();
    rpc.mockResolvedValueOnce({ data: { ok: false, code: "ja_respondido" }, error: null });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Manter sem comissão" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "Este pedido já foi respondido ou retirado.",
    );
    expect(onMudou).not.toHaveBeenCalled();
    expect(chamadas("brizu_responder_pedido_de_comissao")[0][1]._centavos).toBeUndefined();
  });

  it("atendimento que já tem comissão só pode ser encerrado", async () => {
    const { dialogo } = await abrir(pedido({ base_centavos: null, motivo: null }));
    expect(within(dialogo).queryByRole("button", { name: "Criar comissão" })).toBeNull();
    expect(
      within(dialogo).getByRole("button", { name: "Manter sem comissão" }),
    ).toBeInTheDocument();
  });
});

describe("a frase embaixo da comissão do serviço", () => {
  it.each([
    [0, [40], "Com 0%, este serviço não gera comissão para ninguém."],
    [30, [40], "Vale para qualquer profissional que fizer este serviço."],
    [undefined, null, "Vazio: usa o percentual de cada profissional."],
    [undefined, [40, 40], "Vazio: usa o percentual de cada profissional (40%)."],
    [undefined, [30, 45.5], "Vazio: usa o percentual de cada profissional (de 30% a 45,5%)."],
    [
      undefined,
      [0, 40],
      "Vazio: usa o percentual de cada profissional. Quem está com 0% não recebe comissão.",
    ],
    [
      undefined,
      [0, 0],
      "Ninguém da equipe tem percentual: vazio, este serviço não vai gerar comissão.",
    ],
  ])("%s com a equipe em %s", (percentual, equipe, frase) => {
    expect(fraseDaComissao(percentual, equipe)).toBe(frase);
  });
});
