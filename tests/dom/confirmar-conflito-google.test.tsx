import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Aviso de conflito com a agenda do Google (decisão E1, migração 20261124002320), com o
// AlertDialog de verdade do Radix: o botão de confirmar também fecha o diálogo, e esse
// fechamento não pode contar como cancelamento (a grade recarregava junto com o
// movimento confirmado).

const { ConfirmarConflitoGoogle } = await import("@/components/agenda/confirmar-conflito-google");

function Tela({ onConfirmar, onCancelar }: { onConfirmar: () => void; onCancelar: () => void }) {
  const [aberto, setAberto] = useState(true);
  return (
    <ConfirmarConflitoGoogle
      aberto={aberto}
      acao="mover"
      onCancelar={() => {
        setAberto(false);
        onCancelar();
      }}
      onConfirmar={() => {
        setAberto(false);
        onConfirmar();
      }}
    />
  );
}

afterEach(cleanup);

describe("aviso de conflito com a agenda do Google", () => {
  it("mostra o aviso com as duas saídas", () => {
    render(<Tela onConfirmar={() => {}} onCancelar={() => {}} />);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("Mover mesmo assim?")).toBeTruthy();
    expect(
      screen.getByText(/Esse horário está ocupado na agenda do Google do profissional\./),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Voltar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mover mesmo assim" })).toBeTruthy();
  });

  it("confirmar chama só o confirmar (o fechamento não vira cancelamento)", () => {
    const onConfirmar = vi.fn();
    const onCancelar = vi.fn();
    render(<Tela onConfirmar={onConfirmar} onCancelar={onCancelar} />);
    fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    expect(onConfirmar).toHaveBeenCalledTimes(1);
    expect(onCancelar).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Voltar chama só o cancelar", () => {
    const onConfirmar = vi.fn();
    const onCancelar = vi.fn();
    render(<Tela onConfirmar={onConfirmar} onCancelar={onCancelar} />);
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(onCancelar).toHaveBeenCalledTimes(1);
    expect(onConfirmar).not.toHaveBeenCalled();
  });
});
