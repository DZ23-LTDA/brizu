/**
 * ConfirmarAcao: o diálogo que substitui o confirm() do navegador. Cobre o que a pessoa vê e faz:
 * o texto diz o que vai acontecer; o foco abre no Cancelar; Escape e Cancelar não chamam a ação;
 * confirmar chama a ação uma vez só, mesmo com clique duplo; o botão fica desabilitado enquanto a
 * ação roda; erro da ação mantém o diálogo aberto com a mensagem e deixa tentar de novo.
 */
import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

afterEach(cleanup);

function montar(
  sobre: Partial<React.ComponentProps<typeof ConfirmarAcao>> & {
    onConfirmar: () => void | Promise<unknown>;
  },
) {
  const onFechar = vi.fn();
  render(
    <ConfirmarAcao
      aberto
      onFechar={onFechar}
      titulo="Remover bloqueio?"
      descricao="O bloqueio de 10:00 às 12:00 da Ana deixa de existir."
      rotuloConfirmar="Remover bloqueio"
      {...sobre}
    />,
  );
  return { onFechar };
}

describe("ConfirmarAcao", () => {
  it("mostra o título e a descrição do que vai acontecer, com o foco no Cancelar", async () => {
    montar({ onConfirmar: vi.fn() });
    const dialogo = await screen.findByRole("alertdialog", { name: "Remover bloqueio?" });
    expect(dialogo).toHaveTextContent("O bloqueio de 10:00 às 12:00 da Ana deixa de existir.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus());
  });

  it("cancelar não chama a ação e fecha", async () => {
    const onConfirmar = vi.fn();
    const { onFechar } = montar({ onConfirmar });
    await userEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(onConfirmar).not.toHaveBeenCalled();
    expect(onFechar).toHaveBeenCalledTimes(1);
  });

  it("Escape cancela: não chama a ação e fecha", async () => {
    const onConfirmar = vi.fn();
    const { onFechar } = montar({ onConfirmar });
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    expect(onConfirmar).not.toHaveBeenCalled();
    expect(onFechar).toHaveBeenCalledTimes(1);
  });

  it("confirmar chama a ação e fecha quando ela termina", async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined);
    const { onFechar } = montar({ onConfirmar });
    await userEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    expect(onConfirmar).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onFechar).toHaveBeenCalledTimes(1));
  });

  it("enquanto a ação roda o botão fica desabilitado, o clique duplo não repete e nada fecha", async () => {
    let terminar: () => void = () => {};
    const onConfirmar = vi.fn(() => new Promise<void>((ok) => (terminar = ok)));
    const { onFechar } = montar({ onConfirmar });
    const botao = await screen.findByRole("button", { name: "Remover bloqueio" });
    await userEvent.dblClick(botao);
    expect(onConfirmar).toHaveBeenCalledTimes(1);
    expect(botao).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(onFechar).not.toHaveBeenCalled();
    terminar();
    await waitFor(() => expect(onFechar).toHaveBeenCalledTimes(1));
  });

  it("erro da ação mantém o diálogo aberto com a mensagem e deixa tentar de novo", async () => {
    const onConfirmar = vi
      .fn()
      .mockRejectedValueOnce(new Error("Falha de rede. Tente de novo."))
      .mockResolvedValueOnce(undefined);
    const { onFechar } = montar({ onConfirmar });
    await userEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/\S/);
    expect(onFechar).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    const botao = screen.getByRole("button", { name: "Remover bloqueio" });
    expect(botao).toBeEnabled();
    await userEvent.click(botao);
    await waitFor(() => expect(onFechar).toHaveBeenCalledTimes(1));
    expect(onConfirmar).toHaveBeenCalledTimes(2);
  });

  it("erro com mensagem pronta aparece como está; mensagemDoErro própria vale sobre o padrão", async () => {
    const onConfirmar = vi
      .fn()
      .mockRejectedValueOnce(new ErroComMensagemPronta("A lista mudou de loja. Confira."))
      .mockRejectedValueOnce(new Error("interno"));
    montar({
      onConfirmar,
      mensagemDoErro: (e) => (e instanceof ErroComMensagemPronta ? e.message : "Texto da tela."),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A lista mudou de loja. Confira.");
    await userEvent.click(screen.getByRole("button", { name: "Remover bloqueio" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Texto da tela."));
  });

  it("um formatador de erro que falha não deixa o diálogo preso", async () => {
    const onConfirmar = vi.fn().mockRejectedValue(null);
    const { onFechar } = montar({
      onConfirmar,
      mensagemDoErro: () => {
        throw new Error("formatador quebrou");
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível concluir");
    expect(screen.getByRole("button", { name: "Remover bloqueio" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    expect(onFechar).toHaveBeenCalledTimes(1);
  });

  it("se o pai fecha durante a ação e reabre, o resultado antigo não mexe no diálogo novo", async () => {
    let terminar: () => void = () => {};
    const onConfirmar = vi.fn(() => new Promise<void>((ok) => (terminar = ok)));
    const onFechar = vi.fn();
    function Pai() {
      const [aberto, setAberto] = useState(true);
      return (
        <>
          <button onClick={() => setAberto((a) => !a)}>alternar</button>
          <ConfirmarAcao
            aberto={aberto}
            onFechar={() => {
              onFechar();
              setAberto(false);
            }}
            titulo="Remover?"
            descricao="d"
            rotuloConfirmar="Remover"
            onConfirmar={onConfirmar}
          />
        </>
      );
    }
    render(<Pai />);
    await userEvent.click(await screen.findByRole("button", { name: "Remover" }));
    // o pai fecha (troca de loja) e reabre enquanto a ação antiga ainda roda
    await userEvent.click(screen.getByText("alternar", { selector: "button" }), {
      pointerEventsCheck: 0,
    });
    await userEvent.click(screen.getByText("alternar", { selector: "button" }), {
      pointerEventsCheck: 0,
    });
    const novo = await screen.findByRole("button", { name: "Remover" });
    expect(novo).toBeEnabled();
    terminar();
    await new Promise((r) => setTimeout(r, 20));
    expect(onFechar).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("a confirmação não destrutiva usa o botão padrão e rótulos próprios", async () => {
    montar({
      onConfirmar: vi.fn(),
      destrutiva: false,
      rotuloConfirmar: "Continuar",
      rotuloCancelar: "Voltar",
    });
    expect(await screen.findByRole("button", { name: "Continuar" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Voltar" })).toBeInTheDocument();
  });
});
