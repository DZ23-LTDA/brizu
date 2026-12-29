import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OrigemDaComissao } from "@/components/comissoes/origem-da-comissao";
import {
  HistoricoDaComissao,
  QuestionarComissao,
  ResponderComissao,
} from "@/components/comissoes/questionamento";
import type { Comissao, Questionamento } from "@/lib/financeiro/comissoes";

const pergunta = (mudar: Partial<Questionamento> = {}): Questionamento => ({
  id: 1,
  situacao: "aberto",
  motivo: "valor",
  texto: null,
  aberto_em: "20/12/2026",
  resposta: null,
  respondido_em: null,
  respondido_por: null,
  antes_centavos: null,
  depois_centavos: null,
  desfeito: false,
  ...mudar,
});
const comissao = (mudar: Partial<Comissao> = {}): Comissao => ({
  id: "c1",
  situacao: "pending",
  centavos: 2000,
  atendimento: null,
  criada_em: "19/12/2026 10:00",
  paga_em: null,
  pacote: null,
  clube: null,
  servico_da_comanda: null,
  devolvida: null,
  desfeita: false,
  cancelada_porque: null,
  devolvido_centavos: null,
  diferenca_de: null,
  pode_questionar: true,
  questionamentos: [],
  ...mudar,
});

afterEach(() => {
  cleanup();
  rpc.mockReset();
});

describe("o motivo do cancelamento", () => {
  it("a cancelada diz por quê, sem falar em dinheiro devolvido", () => {
    const { container } = render(
      <OrigemDaComissao
        comissao={comissao({ situacao: "canceled", cancelada_porque: "atendimento_desfeito" })}
      />,
    );
    expect(container).toHaveTextContent(/^O atendimento foi desfeito\.$/);
  });
});

describe("a comissão do serviço da comanda", () => {
  it("diz o serviço, o percentual e o valor cobrado, e fala da comanda na devolução", () => {
    const { container } = render(
      <OrigemDaComissao
        comissao={comissao({
          servico_da_comanda: { nome: "Barba", base_centavos: 5000, percentual: 40 },
          devolvido_centavos: 700,
        })}
      />,
    );
    expect(container).toHaveTextContent(/Barba na comanda: 40% de R\$\s50,00/);
    expect(container).toHaveTextContent(/R\$\s7,00 devolvidos ao cliente nesta comanda\./);
  });
});

describe("serviço devolvido", () => {
  const devolvida = { motivo: "cliente voltou", em: "28/12/2026" };

  it("depois que a dona tratou, o lembrete do dinheiro devolvido sai", () => {
    const { container } = render(
      <OrigemDaComissao
        comissao={comissao({ situacao: "paid", devolvida, devolvido_centavos: 700 })}
      />,
    );
    expect(container).toHaveTextContent(
      /^Serviço devolvido, valor passou ao saldo em 28\/12\/2026: cliente voltou$/,
    );
  });

  it("não oferece corrigir, mas a pergunta aberta ainda pode ser respondida", () => {
    const base = comissao({ situacao: "paid", devolvida });
    const { rerender } = render(<ResponderComissao comissao={base} onMudou={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <ResponderComissao comissao={{ ...base, questionamentos: [pergunta()] }} onMudou={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Responder" }));
    expect(screen.getByRole("button", { name: "Manter o valor" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Corrigir" })).toBeNull();
    expect(screen.queryByLabelText(/Valor certo/)).toBeNull();
  });
});

describe("questionar a própria comissão", () => {
  it("envia motivo e texto; 'outro motivo' exige explicação", async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    const onMudou = vi.fn();
    render(<QuestionarComissao comissao={comissao()} onMudou={onMudou} />);
    fireEvent.click(screen.getByRole("button", { name: "Não concordo" }));
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveTextContent("Não escreva dados de clientes.");
    fireEvent.change(within(dialogo).getByLabelText("O que está errado?"), {
      target: { value: "outro" },
    });
    const enviar = within(dialogo).getByRole("button", { name: "Enviar" });
    expect(enviar).toBeDisabled();
    fireEvent.change(within(dialogo).getByLabelText("Explique"), {
      target: { value: "Faltou a barba" },
    });
    fireEvent.click(enviar);
    await waitFor(() => expect(onMudou).toHaveBeenCalledTimes(1));
    expect(rpc.mock.calls).toEqual([
      [
        "brizu_questionar_comissao",
        { _commission_id: "c1", _motivo: "outro", _texto: "Faltou a barba" },
      ],
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("recusa do banco e queda da rede aparecem no diálogo, com o texto ainda lá", async () => {
    rpc
      .mockResolvedValueOnce({ data: { ok: false, code: "limite" }, error: null })
      .mockResolvedValueOnce({ data: null, error: new TypeError("Failed to fetch") });
    const onMudou = vi.fn();
    render(<QuestionarComissao comissao={comissao()} onMudou={onMudou} />);
    fireEvent.click(screen.getByRole("button", { name: "Não concordo" }));
    const texto = await screen.findByLabelText(/Explique/);
    fireEvent.change(texto, { target: { value: "Era 25" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/respondida duas vezes/);
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/Failed to fetch/);
    expect(texto).toHaveValue("Era 25");
    expect(onMudou).not.toHaveBeenCalled();
  });

  it("em aberto, só retira; se já foi respondida, diz isso", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    render(
      <QuestionarComissao
        comissao={comissao({ pode_questionar: false, questionamentos: [pergunta({ id: 9 })] })}
        onMudou={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Não concordo" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retirar questionamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/já foi respondido/);
    expect(rpc).toHaveBeenCalledWith("brizu_retirar_questionamento", { _questionamento_id: 9 });
  });

  it("fora do prazo ou do limite não há botão", () => {
    const { container } = render(
      <QuestionarComissao comissao={comissao({ pode_questionar: false })} onMudou={vi.fn()} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("histórico da comissão", () => {
  it("o texto apagado pela privacidade não parece erro, e a pergunta aberta continua respondível", () => {
    const aberta = comissao({ questionamentos: [pergunta({ motivo: "outro", texto: "Apagado" })] });
    const respondida = pergunta({
      situacao: "mantida",
      texto: "Apagado",
      resposta: "Apagado",
      respondido_em: "21/12/2026",
      respondido_por: "Rosa",
    });
    const { container } = render(
      <>
        <HistoricoDaComissao comissao={aberta} />
        <HistoricoDaComissao comissao={comissao({ questionamentos: [respondida] })} />
        <OrigemDaComissao
          comissao={comissao({
            situacao: "paid",
            devolvida: { motivo: "Apagado", em: "22/12/2026" },
          })}
        />
        <ResponderComissao comissao={aberta} onMudou={vi.fn()} />
      </>,
    );
    const texto = container.textContent!.replace(/\s/g, " ");
    expect(texto).toContain("Outro motivo. texto apagado por privacidade");
    expect(texto).toContain("Valor mantido em 21/12/2026, por Rosa: texto apagado por privacidade");
    expect(texto).toContain("em 22/12/2026: texto apagado por privacidade");
    expect(texto).not.toContain("Apagado");
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });

  it("diz a pergunta, a decisão, quem, quando e se ainda vale; texto com HTML é só texto", () => {
    const resposta = { respondido_em: "21/12/2026", respondido_por: "Rosa" };
    const { container } = render(
      <HistoricoDaComissao
        comissao={comissao({
          questionamentos: [
            pergunta({ texto: "<b>25</b>", situacao: "mantida", resposta: "Confere", ...resposta }),
            pergunta({
              id: 2,
              motivo: null,
              situacao: "corrigida",
              resposta: "Era 25",
              antes_centavos: 2000,
              depois_centavos: 2500,
              desfeito: true,
              ...resposta,
            }),
            pergunta({ id: 3, situacao: "encerrado", desfeito: true }),
          ],
        })}
      />,
    );
    const texto = container.textContent!.replace(/\s/g, " ");
    expect(texto).toContain("Questionada em 20/12/2026: O valor está errado. <b>25</b>");
    expect(container.querySelector("b")).toBeNull();
    expect(texto).toContain("Valor mantido em 21/12/2026, por Rosa: Confere");
    expect(texto).toContain("Corrigida de R$ 20,00 para R$ 25,00 em 21/12/2026, por Rosa: Era 25");
    expect(texto).toContain("esta correção não vale mais");
    expect(texto).toContain("O atendimento foi desfeito antes da resposta.");
    expect(texto).not.toMatch(/undefined|null/);
  });
});
