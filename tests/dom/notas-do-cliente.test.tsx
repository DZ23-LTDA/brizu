import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MinhaNota } from "@/lib/fiscal/baixar-nota";

// R66, fatia 4: as notas fiscais no histórico do cliente.
const f = vi.hoisted(() => ({ lerMinhasNotas: vi.fn(), baixarNota: vi.fn() }));
vi.mock("@/lib/fiscal/baixar-nota", () => f);

const { NotasDoHorario, OutrasNotas } = await import("@/components/app/notas-do-cliente");
const { useMinhasNotas } = await import("@/hooks/use-minhas-notas");

const NOTA: MinhaNota = {
  id: "n1",
  agendamento_id: "ag-1",
  estabelecimento: "Studio Bela Forma",
  numero: "123",
  dia_do_servico: "2026-12-26",
  estado: "emitida",
  tem_xml: true,
  tem_pdf: true,
};

function Tela({ usuario }: { usuario?: string }) {
  const { notas } = useMinhasNotas(usuario);
  return (
    <>
      <div data-testid="cartao">
        <NotasDoHorario notas={notas} agendamentoId="ag-1" />
      </div>
      <OutrasNotas notas={notas} mostrados={["ag-1"]} />
    </>
  );
}
const assentar = () => act(async () => void (await new Promise((ok) => setTimeout(ok, 20))));

beforeEach(() => f.lerMinhasNotas.mockReset());

describe("notas fiscais do cliente", () => {
  it("a nota do horário fica no cartão dele, com os dois arquivos", async () => {
    f.lerMinhasNotas.mockResolvedValue([NOTA]);
    render(<Tela usuario="u1" />);
    await waitFor(() =>
      expect(screen.getByTestId("cartao").textContent).toContain("Nota fiscal nº 123"),
    );
    expect(screen.getByRole("button", { name: "Baixar nota (PDF)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Baixar nota (XML)" })).toBeTruthy();
    expect(screen.queryByText("Outras notas fiscais")).toBeNull();
  });

  it("atendimento sem horário marcado, ou fora da lista: em Outras notas, com o estabelecimento e o dia", async () => {
    f.lerMinhasNotas.mockResolvedValue([
      { ...NOTA, agendamento_id: null, numero: null },
      { ...NOTA, id: "n2", agendamento_id: "ag-velho", estado: "cancelada" },
    ]);
    render(<Tela usuario="u1" />);
    expect(await screen.findByRole("heading", { name: "Outras notas fiscais" })).toBeTruthy();
    expect(screen.getByTestId("cartao").textContent).toBe("");
    expect(screen.getByText("Nota fiscal (número não disponível)")).toBeTruthy();
    expect(screen.getByText("Nota fiscal nº 123, cancelada")).toBeTruthy();
    expect(screen.getAllByText("Serviço de 26/12/2026")).toHaveLength(2);
  });

  it("trocou de conta: as notas da anterior somem na hora, e a resposta atrasada dela não volta", async () => {
    let atrasada: (n: MinhaNota[]) => void = () => {};
    f.lerMinhasNotas
      .mockReturnValueOnce(new Promise((ok) => (atrasada = ok)))
      .mockResolvedValueOnce([]);
    const { container, rerender } = render(<Tela usuario="u1" />);
    rerender(<Tela usuario="u2" />);
    atrasada([NOTA]);
    await assentar();
    expect(container.textContent).toBe("");
  });
});

describe("reler as notas (puxar para atualizar)", () => {
  function montar() {
    let hook!: ReturnType<typeof useMinhasNotas>;
    function Sonda({ usuario }: { usuario: string }) {
      hook = useMinhasNotas(usuario);
      return <p data-testid="quantas">{hook.notas.length}</p>;
    }
    const tela = render(<Sonda usuario="u1" />);
    return { tela, Sonda, ler: () => hook };
  }
  const quantas = () => screen.getByTestId("quantas").textContent;

  it("traz a nota nova sem esvaziar a tela, e a falha mantém o que havia", async () => {
    f.lerMinhasNotas.mockResolvedValueOnce([NOTA]);
    const { ler } = montar();
    await waitFor(() => expect(quantas()).toBe("1"));

    let responder!: (n: MinhaNota[] | null) => void;
    f.lerMinhasNotas.mockReturnValueOnce(new Promise((ok) => (responder = ok)));
    let fim!: Promise<boolean>;
    act(() => {
      fim = ler().atualizar();
    });
    expect(quantas()).toBe("1");
    await act(async () => responder([NOTA, { ...NOTA, id: "n2" }]));
    expect(await fim).toBe(true);
    expect(quantas()).toBe("2");

    f.lerMinhasNotas.mockResolvedValueOnce(null);
    await act(async () => {
      fim = ler().atualizar();
    });
    expect(await fim).toBe(false);
    expect(quantas()).toBe("2");
    expect(ler().falhou).toBe(true);
  });

  it("trocando de conta, a nota da anterior some na hora", async () => {
    f.lerMinhasNotas.mockResolvedValueOnce([NOTA]);
    const { tela, Sonda } = montar();
    await waitFor(() => expect(quantas()).toBe("1"));
    f.lerMinhasNotas.mockReturnValueOnce(new Promise(() => {}));
    tela.rerender(<Sonda usuario="u2" />);
    expect(quantas()).toBe("0");
  });
});
