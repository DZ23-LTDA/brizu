// Aviso sobre aviso: o foco termina no diálogo de baixo, qualquer que seja a ORDEM entre a montagem do segundo
// aviso e a devolução de foco do primeiro (que o Radix faz num setTimeout(0)). Os dois timers disputavam: se o
// segundo aviso montava antes da devolução, a origem guardada era o <body> e o foco ia para o <body> ao fechar
// (quem usa teclado ou leitor de tela perdia o lugar). Aqui a ordem é CONTROLADA, não sorteada: relógio falso e
// cada temporizador solto de propósito, na ordem boa e na ordem ruim.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/**
 * Esquenta a primeira montagem do Radix (diálogo e aviso), que é a mais cara, FORA do prazo de qualquer teste (como o
 * import da tela fica no topo dos outros arquivos): sem isso o primeiro `it` pagava sozinho o custo a frio.
 */
try {
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Esquenta</DialogTitle>
        <DialogDescription>Texto</DialogDescription>
        <AlertDialog open>
          <AlertDialogContent>
            <AlertDialogTitle>Esquenta</AlertDialogTitle>
            <AlertDialogDescription>Texto</AlertDialogDescription>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>,
  );
} finally {
  cleanup();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // um teste que não renderiza a Tela não pode herdar os controles da anterior
  const naoRenderizada = () => {
    throw new Error("a Tela não foi renderizada");
  };
  ctrl.aviso = naoRenderizada;
  ctrl.salvarVisivel = naoRenderizada;
  ctrl.salvar = naoRenderizada;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** O que a Tela deixa para o teste mexer: o aviso aberto agora e o botão "Salvar" da tela de baixo. */
const ctrl: {
  aviso: (texto: string | null) => void;
  salvarVisivel: (visivel: boolean) => void;
  /** trava o "Salvar" (fieldset desabilitado) ou o esconde só por CSS, sem tirá-lo da página */
  salvar: (como: ComoFica) => void;
} = { aviso: () => {}, salvarVisivel: () => {}, salvar: () => {} };

type ComoFica = "normal" | "fieldset" | "display" | "visibility" | "classe" | "ancestral";

function Tela() {
  const [dialogo, setDialogo] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [salvar, setSalvar] = useState(true);
  const [como, setComo] = useState<ComoFica>("normal");
  ctrl.aviso = setAviso;
  ctrl.salvarVisivel = setSalvar;
  ctrl.salvar = setComo;
  return (
    <>
      <button type="button" onClick={() => setDialogo(true)}>
        Novo
      </button>
      <Dialog open={dialogo} onOpenChange={setDialogo}>
        <DialogContent>
          <DialogTitle>Novo agendamento</DialogTitle>
          <DialogDescription>Texto</DialogDescription>
          <button type="button">Cancelar tudo</button>
          {salvar ? (
            <fieldset
              disabled={como === "fieldset"}
              style={como === "ancestral" ? { display: "none" } : undefined}
            >
              <button
                type="button"
                className={como === "classe" ? "escondido" : undefined}
                style={
                  como === "display"
                    ? { display: "none" }
                    : como === "visibility"
                      ? { visibility: "hidden" }
                      : undefined
                }
                onClick={() => setAviso("Fora do expediente")}
              >
                Salvar
              </button>
            </fieldset>
          ) : null}
        </DialogContent>
        <AlertDialog open={aviso !== null} onOpenChange={(aberto) => !aberto && setAviso(null)}>
          <AlertDialogContent>
            <AlertDialogTitle>{aviso}</AlertDialogTitle>
            <AlertDialogDescription>Texto</AlertDialogDescription>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction>Confirmar</AlertDialogAction>
          </AlertDialogContent>
        </AlertDialog>
      </Dialog>
    </>
  );
}

/** Dá o foco e clica, como quem usa teclado (o fireEvent sozinho não move o foco). */
function tocar(elemento: HTMLElement) {
  act(() => {
    elemento.focus();
    fireEvent.click(elemento);
  });
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });

/** Solta os temporizadores que já estão na fila (um lote), sem criar novos prazos. */
function soltarTemporizadores() {
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

/** Abre o diálogo de baixo e deixa o foco em "Salvar", que é de onde o primeiro aviso é aberto. */
function abrirDialogoDeBaixo() {
  render(<Tela />);
  tocar(botao("Novo"));
  soltarTemporizadores();
  const salvar = botao("Salvar");
  act(() => salvar.focus());
  return salvar;
}

/** Fecha o aviso que está aberto, clicando em Voltar, e solta a devolução de foco do Radix. */
function voltar() {
  tocar(botao("Voltar"));
  soltarTemporizadores();
}

describe("aviso sobre aviso: o foco termina no diálogo de baixo, nas duas ordens", () => {
  it("ordem boa: a devolução do primeiro aviso acontece ANTES de o segundo montar", () => {
    const salvar = abrirDialogoDeBaixo();
    tocar(salvar);
    tocar(botao("Confirmar"));
    act(() => ctrl.aviso(null));
    soltarTemporizadores(); // o Radix devolve o foco do 1º aviso ao Salvar
    expect(document.activeElement).toBe(salvar);
    act(() => ctrl.aviso("Conflito com o Google"));
    voltar();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(salvar);
  });

  it("ordem ruim: o segundo aviso monta ANTES de o Radix devolver o foco do primeiro", () => {
    const salvar = abrirDialogoDeBaixo();
    tocar(salvar);
    tocar(botao("Confirmar"));
    act(() => ctrl.aviso(null));
    // a devolução do 1º ainda está na fila: é exatamente a corrida
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(document.activeElement).toBe(document.body);
    act(() => ctrl.aviso("Conflito com o Google"));
    soltarTemporizadores();
    voltar();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(salvar);
  });

  it("três avisos em sequência, cada um montando antes da devolução do anterior", () => {
    const salvar = abrirDialogoDeBaixo();
    tocar(salvar);
    for (const texto of ["Segundo aviso", "Terceiro aviso"]) {
      tocar(botao("Confirmar"));
      act(() => ctrl.aviso(null));
      act(() => ctrl.aviso(texto));
    }
    soltarTemporizadores();
    expect(screen.getByRole("alertdialog", { name: "Terceiro aviso" })).toBeTruthy();
    voltar();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(salvar);
  });

  it("aviso fechado com Esc, na ordem ruim: o foco também fica no diálogo de baixo", () => {
    const salvar = abrirDialogoDeBaixo();
    tocar(salvar);
    tocar(botao("Confirmar"));
    act(() => ctrl.aviso(null));
    act(() => ctrl.aviso("Conflito com o Google"));
    soltarTemporizadores();
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    soltarTemporizadores();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(salvar);
  });

  it("origem removida da tela enquanto o aviso estava aberto: o foco vai ao último foco do diálogo de baixo", () => {
    const salvar = abrirDialogoDeBaixo();
    const outro = botao("Cancelar tudo");
    act(() => outro.focus());
    act(() => salvar.focus());
    tocar(salvar);
    // o botão que abriu o aviso sai da tela com o aviso aberto
    act(() => ctrl.salvarVisivel(false));
    expect(salvar.isConnected).toBe(false);
    voltar();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(outro);
  });

  it("aviso sem diálogo por baixo e sem origem útil: nada muda, fica o padrão do Radix (o <body>)", () => {
    render(<Tela />);
    // só o aviso, sem o diálogo de baixo: abre direto, com o foco no <body>
    act(() => ctrl.aviso("Aviso solto"));
    soltarTemporizadores();
    voltar();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  // o "Salvar" (origem do aviso) deixa de poder receber foco com o aviso aberto, SEM sair da página: o foco tem de
  // ir ao último foco do diálogo de baixo ("Cancelar tudo"), não ficar no <body> por um focus() que não pega
  it.each<[string, ComoFica]>([
    ["dentro de um <fieldset disabled>", "fieldset"],
    ["com display: none", "display"],
    ["com visibility: hidden", "visibility"],
    ["escondido por classe de uma folha de estilo", "classe"],
    ["com um ancestral display: none", "ancestral"],
  ])(
    "origem %s com o aviso aberto: o foco vai ao último foco do diálogo de baixo",
    (_nome, como) => {
      const estilo = document.createElement("style");
      estilo.textContent = ".escondido { display: none; }";
      document.head.appendChild(estilo);
      try {
        const salvar = abrirDialogoDeBaixo();
        const outro = botao("Cancelar tudo");
        act(() => outro.focus());
        act(() => salvar.focus());
        tocar(salvar);
        act(() => ctrl.salvar(como));
        expect(salvar.isConnected).toBe(true);
        voltar();
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(document.activeElement).toBe(outro);
      } finally {
        estilo.remove();
      }
    },
  );

  // o caminho NATIVO (o jsdom não tem checkVisibility): uma função injetada diz que o "Salvar" não aparece e o teste
  // confere as opções passadas (as duas chaves: a nova e a do primeiro lançamento) e o desvio para o último foco
  it("com checkVisibility nativo dizendo que a origem não aparece: o foco vai ao último foco do diálogo de baixo", () => {
    const espia = vi.fn(function (this: HTMLElement) {
      return this.textContent !== "Salvar";
    });
    Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
      value: espia,
      configurable: true,
    });
    try {
      const salvar = abrirDialogoDeBaixo();
      const outro = botao("Cancelar tudo");
      act(() => outro.focus());
      act(() => salvar.focus());
      tocar(salvar);
      voltar();
      expect(espia).toHaveBeenCalledWith({ visibilityProperty: true, checkVisibilityCSS: true });
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(outro);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "checkVisibility");
    }
  });
});
