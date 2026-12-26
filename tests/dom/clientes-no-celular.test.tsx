// Clientes em 390 px: o que o navegador de teste não mede (largura, toque) foi
// conferido no Chromium; aqui fica o que impede o conserto de ser desfeito.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
}));
const loja = vi.hoisted(() => ({ id: "loja-a" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: loja, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const grupo = { id: "g1", name: "VIP da casa", description: "Vêm toda semana", active: true };
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    order: () => consulta,
    range: () => Promise.resolve({ data: [grupo], error: null, count: 1 }),
  };
  return { supabase: { from: () => consulta } };
});

import { NewClientDialog } from "@/components/admin/new-client-dialog";

const { Route } = await import("@/routes/_authenticated/admin/grupos");
const Grupos = (Route as unknown as { options: { component: ComponentType } }).options.component;

afterEach(cleanup);

describe("cadastro de cliente", () => {
  it("cada campo tem o nome que o leitor de tela anuncia", () => {
    render(<NewClientDialog shopId="loja-a" onCreated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Novo cliente" }));

    expect(screen.getByRole("textbox", { name: "Nome" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Telefone" })).toBeInTheDocument();
  });

  it("o X de fechar aumenta a área de toque sem mudar o desenho", () => {
    render(<NewClientDialog shopId="loja-a" onCreated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Novo cliente" }));

    expect(screen.getByRole("button", { name: "Fechar janela" })).toHaveClass(
      "any-pointer-coarse:after:-inset-[14px]",
    );
  });
});

describe("cadastros no celular", () => {
  it("no cartão cada célula traz o rótulo em texto, e só no celular", async () => {
    render(<Grupos />);
    const nome = await screen.findByRole("cell", { name: /VIP da casa/ });

    expect(screen.getByRole("table")).toHaveClass("max-md:block");
    expect(nome).toHaveClass("max-md:text-base");
    expect(nome).toHaveTextContent(/^VIP da casa$/);
    // os botões dizem de qual registro são, sem mudar o nome deles
    expect(screen.getByRole("button", { name: "Editar registro" })).toHaveAccessibleDescription(
      "VIP da casa",
    );
    expect(screen.getByRole("button", { name: "Excluir registro" })).toHaveAccessibleDescription(
      "VIP da casa",
    );
    const rotulo = screen.getByRole("cell", { name: /Vêm toda semana/ }).querySelector("span");
    expect(rotulo).toHaveTextContent("Descrição");
    expect(rotulo).toHaveClass("md:hidden");
    expect(screen.getByRole("columnheader", { name: "Descrição" }).closest("thead")).toHaveClass(
      "max-md:hidden",
    );
  });
});
