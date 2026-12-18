// WCAG 2.4.3: ao fechar um diálogo, alerta ou folha, o foco volta ao botão que o
// abriu. O Radix só faz isso com um gatilho (DialogTrigger); quase todo diálogo
// do produto abre por um botão comum. Vale para os três componentes de base: as
// telas herdam o comportamento, sem remendo próprio.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

afterEach(cleanup);

type Primitivo = {
  nome: string;
  /** o conteúdo aberto; `fechar` é o botão de fechar da própria tela */
  tela: (fechar: () => void) => ReactNode;
  Raiz: React.ComponentType<{
    open?: boolean;
    onOpenChange?: (aberto: boolean) => void;
    children: ReactNode;
  }>;
  gatilho: ReactNode;
  /** rótulo do botão de fechar que o primitivo oferece */
  botaoDeFechar: string;
};

const primitivos: Primitivo[] = [
  {
    nome: "Dialog",
    Raiz: Dialog,
    gatilho: <DialogTrigger>Abrir com gatilho</DialogTrigger>,
    tela: (fechar) => (
      <DialogContent>
        <DialogTitle>Diálogo</DialogTitle>
        <DialogDescription>Texto</DialogDescription>
        <DialogClose onClick={fechar}>Fechar tela</DialogClose>
      </DialogContent>
    ),
    botaoDeFechar: "Fechar tela",
  },
  {
    nome: "AlertDialog",
    Raiz: AlertDialog,
    gatilho: <AlertDialogTrigger>Abrir com gatilho</AlertDialogTrigger>,
    tela: (fechar) => (
      <AlertDialogContent>
        <AlertDialogTitle>Alerta</AlertDialogTitle>
        <AlertDialogDescription>Texto</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={fechar}>Cancelar</AlertDialogCancel>
          <AlertDialogAction>Confirmar</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    ),
    botaoDeFechar: "Cancelar",
  },
  {
    nome: "Sheet",
    Raiz: Sheet,
    gatilho: <SheetTrigger>Abrir com gatilho</SheetTrigger>,
    tela: (fechar) => (
      <SheetContent>
        <SheetTitle>Folha</SheetTitle>
        <SheetDescription>Texto</SheetDescription>
        <SheetClose onClick={fechar}>Fechar tela</SheetClose>
      </SheetContent>
    ),
    botaoDeFechar: "Fechar tela",
  },
];

/** Aberto por um botão comum que muda um estado, como as telas do produto. */
function SemGatilho({ p }: { p: Primitivo }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}>
        Abrir sem gatilho
      </button>
      <p.Raiz open={aberto} onOpenChange={setAberto}>
        {p.tela(() => setAberto(false))}
      </p.Raiz>
    </>
  );
}

describe.each(primitivos)("foco devolvido: $nome", (p) => {
  it("sem gatilho, Esc: o foco volta ao botão que abriu", async () => {
    const usuario = userEvent.setup();
    render(<SemGatilho p={p} />);
    const abrir = screen.getByRole("button", { name: "Abrir sem gatilho" });
    abrir.focus();
    await usuario.keyboard("{Enter}");
    await screen.findByRole(p.nome === "AlertDialog" ? "alertdialog" : "dialog");
    expect(document.activeElement).not.toBe(abrir);
    await usuario.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(abrir);
  });

  it("sem gatilho, botão de fechar: o foco volta ao botão que abriu", async () => {
    const usuario = userEvent.setup();
    render(<SemGatilho p={p} />);
    const abrir = screen.getByRole("button", { name: "Abrir sem gatilho" });
    abrir.focus();
    await usuario.keyboard("{Enter}");
    await usuario.click(await screen.findByRole("button", { name: p.botaoDeFechar }));
    await expect.poll(() => document.activeElement).toBe(abrir);
  });

  it("com gatilho de verdade: o foco volta ao gatilho", async () => {
    const usuario = userEvent.setup();
    render(
      <p.Raiz>
        {p.gatilho}
        {p.tela(() => {})}
      </p.Raiz>,
    );
    const abrir = screen.getByRole("button", { name: "Abrir com gatilho" });
    abrir.focus();
    await usuario.keyboard("{Enter}");
    await screen.findByRole(p.nome === "AlertDialog" ? "alertdialog" : "dialog");
    await usuario.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(abrir);
  });

  it("o botão que abriu saiu da página: não dá erro nem rouba o foco", async () => {
    const usuario = userEvent.setup();
    function Some() {
      const [mostra, setMostra] = useState(true);
      const [aberto, setAberto] = useState(false);
      return (
        <>
          {mostra && (
            <button
              type="button"
              onClick={() => {
                setAberto(true);
                setMostra(false);
              }}
            >
              Abrir e sumir
            </button>
          )}
          <p.Raiz open={aberto} onOpenChange={setAberto}>
            {p.tela(() => setAberto(false))}
          </p.Raiz>
        </>
      );
    }
    render(<Some />);
    const abrir = screen.getByRole("button", { name: "Abrir e sumir" });
    abrir.focus();
    await usuario.keyboard("{Enter}");
    await screen.findByRole(p.nome === "AlertDialog" ? "alertdialog" : "dialog");
    await usuario.keyboard("{Escape}");
    await expect
      .poll(() => screen.queryByRole(p.nome === "AlertDialog" ? "alertdialog" : "dialog"))
      .toBeNull();
    expect(document.contains(abrir)).toBe(false);
  });
});

describe("foco devolvido: casos de borda", () => {
  // o diálogo controlado fica na tela e é reaberto: cada abertura guarda o seu
  // botão (o conteúdo é desmontado ao fechar)
  it.each(primitivos)("$nome reaberto por outro botão: o foco volta ao último", async (p) => {
    const usuario = userEvent.setup();
    function Tela() {
      const [aberto, setAberto] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            Primeiro
          </button>
          <button type="button" onClick={() => setAberto(true)}>
            Segundo
          </button>
          <p.Raiz open={aberto} onOpenChange={setAberto}>
            {p.tela(() => setAberto(false))}
          </p.Raiz>
        </>
      );
    }
    render(<Tela />);
    for (const nome of ["Primeiro", "Segundo", "Primeiro"]) {
      const botao = screen.getByRole("button", { name: nome });
      botao.focus();
      await usuario.keyboard("{Enter}");
      await screen.findByRole(p.nome === "AlertDialog" ? "alertdialog" : "dialog");
      await usuario.keyboard("{Escape}");
      await expect.poll(() => document.activeElement).toBe(botao);
    }
  });

  // Safari: o clique não dá foco ao botão; o foco segue no campo usado antes
  it("com gatilho e clique que não move o foco: volta ao gatilho, não ao campo", async () => {
    const usuario = userEvent.setup();
    render(
      <>
        <input aria-label="Busca" />
        <Dialog>
          <DialogTrigger>Novo</DialogTrigger>
          <DialogContent>
            <DialogTitle>Diálogo</DialogTitle>
            <DialogDescription>Texto</DialogDescription>
          </DialogContent>
        </Dialog>
      </>,
    );
    screen.getByRole("textbox", { name: "Busca" }).focus();
    const gatilho = screen.getByRole("button", { name: "Novo" });
    fireEvent.click(gatilho);
    await screen.findByRole("dialog");
    await usuario.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(gatilho);
  });

  // com autoFocus o Radix não dispara onOpenAutoFocus: a origem é guardada antes
  it("campo com autoFocus dentro do diálogo: o foco volta a quem abriu", async () => {
    const usuario = userEvent.setup();
    function Tela() {
      const [aberto, setAberto] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            Abrir
          </button>
          <Dialog open={aberto} onOpenChange={setAberto}>
            <DialogContent>
              <DialogTitle>Diálogo</DialogTitle>
              <DialogDescription>Texto</DialogDescription>
              <input aria-label="Nome" autoFocus />
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Tela />);
    const abrir = screen.getByRole("button", { name: "Abrir" });
    abrir.focus();
    await usuario.keyboard("{Enter}");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Nome");
    await usuario.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(abrir);
  });

  it("preventDefault em onCloseAutoFocus da tela vale", async () => {
    const usuario = userEvent.setup();
    function Tela() {
      const [aberto, setAberto] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            Abrir
          </button>
          <button type="button">Destino da tela</button>
          <Dialog open={aberto} onOpenChange={setAberto}>
            <DialogContent
              onCloseAutoFocus={(evento) => {
                evento.preventDefault();
                screen.getByRole("button", { name: "Destino da tela" }).focus();
              }}
            >
              <DialogTitle>Diálogo</DialogTitle>
              <DialogDescription>Texto</DialogDescription>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Tela />);
    screen.getByRole("button", { name: "Abrir" }).focus();
    await usuario.keyboard("{Enter}");
    await screen.findByRole("dialog");
    await usuario.keyboard("{Escape}");
    await expect
      .poll(() => document.activeElement)
      .toBe(screen.getByRole("button", { name: "Destino da tela" }));
  });
});

// Agenda: os avisos de "fora do expediente" e de conflito abrem um depois do
// outro, por cima do diálogo de novo agendamento. O clique tem de chegar ao
// aviso e, ao fechar, o foco volta para dentro do diálogo de baixo. O travamento
// do clique no navegador é coberto por tests/e2e/agenda-expediente.spec.ts (o
// jsdom não reproduz a animação de saída).
describe("foco devolvido: alerta empilhado sobre um diálogo", () => {
  function Tela() {
    const [dialogo, setDialogo] = useState(false);
    const [aviso, setAviso] = useState<string | null>(null);
    return (
      <>
        <button type="button" onClick={() => setDialogo(true)}>
          Novo
        </button>
        <Dialog open={dialogo} onOpenChange={setDialogo}>
          <DialogContent>
            <DialogTitle>Novo agendamento</DialogTitle>
            <DialogDescription>Texto</DialogDescription>
            <button type="button" onClick={() => setAviso("Fora do expediente")}>
              Salvar
            </button>
          </DialogContent>
          <AlertDialog open={aviso !== null} onOpenChange={(aberto) => !aberto && setAviso(null)}>
            <AlertDialogContent>
              <AlertDialogTitle>{aviso}</AlertDialogTitle>
              <AlertDialogDescription>Texto</AlertDialogDescription>
              <AlertDialogCancel>Voltar</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setAviso(null);
                  setTimeout(() => setAviso("Conflito com o Google"), 0);
                }}
              >
                Confirmar
              </AlertDialogAction>
            </AlertDialogContent>
          </AlertDialog>
        </Dialog>
      </>
    );
  }

  it("dois avisos seguidos e Voltar: o clique chega e o foco fica no diálogo de baixo", async () => {
    const usuario = userEvent.setup();
    render(<Tela />);
    await usuario.click(screen.getByRole("button", { name: "Novo" }));
    const salvar = await screen.findByRole("button", { name: "Salvar" });
    await usuario.click(salvar);
    await usuario.click(await screen.findByRole("button", { name: "Confirmar" }));
    await screen.findByText("Conflito com o Google");
    // o userEvent recusa o clique se o aviso estiver com pointer-events: none
    await usuario.click(screen.getByRole("button", { name: "Voltar" }));
    await expect.poll(() => screen.queryByRole("alertdialog")).toBeNull();
    const dialogo = screen.getByRole("dialog", { name: "Novo agendamento" });
    await expect.poll(() => dialogo.contains(document.activeElement)).toBe(true);
  });
});
