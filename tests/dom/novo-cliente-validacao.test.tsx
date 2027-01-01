import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ salvar: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/clientes/clients-quick-create", () => ({
  findOrCreateClientByPhone: mocks.salvar,
}));
vi.mock("@/hooks/use-texto-do-ramo", async () => {
  const { textoDoRamo } = await import("@/lib/loja/ramos");
  return { useTextoDoRamo: () => textoDoRamo(["clinica"]) };
});

import { NewClientDialog } from "@/components/admin/new-client-dialog";

function abrir() {
  render(<NewClientDialog shopId="loja-a" />);
  fireEvent.click(screen.getByRole("button", { name: "+ Novo paciente" }));
  return {
    nome: screen.getByRole("textbox", { name: "Nome" }),
    telefone: screen.getByRole("textbox", { name: "Telefone" }),
    salvar: screen.getByRole("button", { name: "Salvar" }),
  };
}

beforeEach(() => {
  mocks.salvar.mockReset().mockResolvedValue({ id: "1", name: "Ana", phone: "x", reused: false });
});
afterEach(cleanup);

describe("validação na hora do cadastro", () => {
  it("abre sem erro nenhum na tela", () => {
    const { nome, telefone } = abrir();
    expect(nome).not.toHaveAttribute("aria-invalid");
    expect(telefone).not.toHaveAttribute("aria-invalid");
    expect(screen.getByText("Inclua DDD + número")).toBeInTheDocument();
  });

  it("salvar vazio não grava, aponta os dois campos e foca o primeiro", () => {
    const { nome, telefone, salvar } = abrir();
    fireEvent.click(salvar);
    expect(mocks.salvar).not.toHaveBeenCalled();
    expect(nome).toHaveAttribute("aria-invalid", "true");
    expect(nome).toHaveAccessibleDescription("Informe o nome do paciente.");
    expect(telefone).toHaveAccessibleDescription("Use um telefone do Brasil com DDD.");
    expect(nome).toHaveFocus();
  });

  it("telefone errado aparece ao sair do campo, e não a cada tecla", () => {
    const { telefone } = abrir();
    fireEvent.change(telefone, { target: { value: "0011" } });
    expect(telefone).not.toHaveAttribute("aria-invalid");
    fireEvent.blur(telefone);
    expect(telefone).toHaveAttribute("aria-invalid", "true");
  });

  it("11 dígitos inválidos avisam sem esperar (antes dizia 'Telefone OK')", () => {
    const { telefone } = abrir();
    fireEvent.change(telefone, { target: { value: "00000000000" } });
    expect(telefone).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("Telefone OK")).toBeNull();
  });

  it("colado com o 55 não vira outro número", () => {
    const { telefone } = abrir();
    fireEvent.change(telefone, { target: { value: "+55 91 98888-7777" } });
    expect(telefone).toHaveValue("(91) 98888-7777");
    expect(screen.getByText("Telefone OK")).toBeInTheDocument();
  });

  it("fixo colado com o +55 também perde só o país", () => {
    const { telefone } = abrir();
    fireEvent.change(telefone, { target: { value: "+55 11 3333-4444" } });
    expect(telefone).toHaveValue("(11) 3333-4444");
  });

  it("número do DDD 55 sem o país fica como está", () => {
    const { telefone } = abrir();
    fireEvent.change(telefone, { target: { value: "55991234567" } });
    expect(telefone).toHaveValue("(55) 99123-4567");
  });

  it("válido grava ao enviar o formulário (Enter)", async () => {
    const { nome, telefone } = abrir();
    fireEvent.change(nome, { target: { value: "Ana" } });
    fireEvent.change(telefone, { target: { value: "61999990000" } });
    fireEvent.submit(nome.closest("form")!);
    await waitFor(() =>
      expect(mocks.salvar).toHaveBeenCalledWith({
        shopId: "loja-a",
        name: "Ana",
        phone: "(61) 99999-0000",
      }),
    );
  });
});
