// Onde o foco termina nos fluxos REAIS que empilham avisos (com os componentes do produto, não com uma tela de
// brinquedo), na ordem ruim: o aviso seguinte monta ANTES de o Radix devolver o foco do anterior. Relógio falso
// para soltar os temporizadores de propósito (ver devolver-foco-sobreposto.test.tsx).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-role", () => ({ useRoles: () => ({ roles: ["owner"], loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    active: { kind: "admin", role: "owner", shopId: "loja-nova" },
    loading: false,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const { ConfirmarConflitoGoogle } = await import("@/components/agenda/confirmar-conflito-google");
const { ConfirmarAcao } = await import("@/components/ui/confirmar-acao");
const { Dialog, DialogContent, DialogDescription, DialogTitle } =
  await import("@/components/ui/dialog");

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
        <ConfirmarAcao
          aberto
          onFechar={() => {}}
          titulo="Esquenta"
          descricao="Texto"
          rotuloConfirmar="Ok"
          onConfirmar={() => {}}
        />
      </DialogContent>
    </Dialog>,
  );
} finally {
  cleanup();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome });

function tocar(elemento: HTMLElement) {
  act(() => {
    elemento.focus();
    fireEvent.click(elemento);
  });
}

function soltarTemporizadores() {
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

describe("agenda: aviso de fora do expediente e depois o conflito do Google, sobre o novo agendamento", () => {
  // o que o Confirmar deixa para o teste soltar: o segundo aviso, pedido logo depois de o primeiro fechar
  let reabrir: (() => void) | null = null;
  beforeEach(() => {
    reabrir = null;
  });
  function Agenda() {
    const [dialogo, setDialogo] = useState(false);
    const [motivo, setMotivo] = useState<"expediente" | "google" | null>(null);
    return (
      <>
        <button type="button" onClick={() => setDialogo(true)}>
          Novo agendamento
        </button>
        <Dialog open={dialogo} onOpenChange={setDialogo}>
          <DialogContent>
            <DialogTitle>Novo agendamento</DialogTitle>
            <DialogDescription>Texto</DialogDescription>
            <button type="button" onClick={() => setMotivo("expediente")}>
              Marcar
            </button>
          </DialogContent>
          <ConfirmarConflitoGoogle
            aberto={motivo !== null}
            acao="marcar"
            motivo={motivo ?? undefined}
            onCancelar={() => setMotivo(null)}
            onConfirmar={() => {
              // como a agenda: fecha este aviso e a repetição volta com o do Google logo em seguida
              setMotivo(null);
              reabrir = () => setMotivo("google");
            }}
          />
        </Dialog>
      </>
    );
  }

  it("Voltar no segundo aviso: o foco fica no botão Marcar, dentro do diálogo de baixo", () => {
    render(<Agenda />);
    tocar(botao("Novo agendamento"));
    soltarTemporizadores();
    const marcar = botao("Marcar");
    tocar(marcar);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    tocar(botao("Marcar mesmo assim"));
    // o Radix ainda não devolveu o foco do 1º aviso (temporizador na fila): o 2º monta antes disso
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => reabrir?.());
    soltarTemporizadores();
    expect(screen.getByText(/agenda do Google do profissional/)).toBeTruthy();
    tocar(botao("Voltar"));
    soltarTemporizadores();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(marcar);
  });

  it("Esc no segundo aviso: o foco também fica no botão Marcar", () => {
    render(<Agenda />);
    tocar(botao("Novo agendamento"));
    soltarTemporizadores();
    const marcar = botao("Marcar");
    tocar(marcar);
    tocar(botao("Marcar mesmo assim"));
    // o Radix ainda não devolveu o foco do 1º aviso (temporizador na fila): o 2º monta antes disso
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => reabrir?.());
    soltarTemporizadores();
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    soltarTemporizadores();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(marcar);
  });
});

describe("ConfirmarAcao sobre um diálogo (convite, Acessos, remoções)", () => {
  function Tela({ aoConfirmar }: { aoConfirmar: () => Promise<void> }) {
    const [dialogo, setDialogo] = useState(false);
    const [pergunta, setPergunta] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setDialogo(true)}>
          Abrir
        </button>
        <Dialog open={dialogo} onOpenChange={setDialogo}>
          <DialogContent>
            <DialogTitle>Acessos</DialogTitle>
            <DialogDescription>Texto</DialogDescription>
            <button type="button" onClick={() => setPergunta(true)}>
              Revogar
            </button>
          </DialogContent>
        </Dialog>
        <ConfirmarAcao
          aberto={pergunta}
          onFechar={() => setPergunta(false)}
          titulo="Revogar acesso?"
          descricao="Texto"
          rotuloConfirmar="Revogar acesso"
          onConfirmar={aoConfirmar}
        />
      </>
    );
  }

  it("Cancelar: o foco volta ao botão Revogar, dentro do diálogo de baixo", () => {
    render(<Tela aoConfirmar={async () => {}} />);
    tocar(botao("Abrir"));
    soltarTemporizadores();
    const revogar = botao("Revogar");
    tocar(revogar);
    tocar(botao("Cancelar"));
    soltarTemporizadores();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(revogar);
  });

  it("Confirmar (assíncrono): ao dar certo, o aviso fecha e o foco volta ao botão Revogar", async () => {
    render(<Tela aoConfirmar={async () => {}} />);
    tocar(botao("Abrir"));
    soltarTemporizadores();
    const revogar = botao("Revogar");
    tocar(revogar);
    await act(async () => {
      botao("Revogar acesso").focus();
      fireEvent.click(botao("Revogar acesso"));
    });
    soltarTemporizadores();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(revogar);
  });
});
