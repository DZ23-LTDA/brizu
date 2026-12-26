import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Aviso de senha redefinida (migração 20261124002130): quem entrou por código
// numa conta que tinha senha perde a senha (mitigação do pré-sequestro). O
// banco responde true UMA vez; o app mostra o texto e o link para criar outra.

const mocks = vi.hoisted(() => ({
  resposta: { data: null as unknown, error: null as unknown },
  chamadas: [] as Array<{ nome: string; args: unknown }>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args?: unknown) => {
      mocks.chamadas.push({ nome, args });
      return Promise.resolve(mocks.resposta);
    },
  },
}));

const { AvisoSenhaRedefinida } = await import("@/components/aviso-senha-redefinida");

beforeEach(() => {
  mocks.resposta = { data: null, error: null };
  mocks.chamadas = [];
});

describe("AvisoSenhaRedefinida", () => {
  it("mostra o aviso com o link para criar nova senha quando o banco responde true", async () => {
    mocks.resposta = { data: true, error: null };
    render(<AvisoSenhaRedefinida userId="conta-a" />);
    const aviso = await screen.findByRole("status");
    expect(aviso.textContent).toContain(
      "Por segurança, sua senha foi redefinida; crie uma nova em Minha conta.",
    );
    // quem entrou por código numa conta criada por código também vê o aviso
    // (o Auth grava uma senha aleatória): a frase diz que nada precisa ser feito
    expect(aviso.textContent).toContain(
      "Se você sempre entrou por código, não precisa fazer nada.",
    );
    expect(screen.getByRole("link", { name: "Criar nova senha" }).getAttribute("href")).toBe(
      "/reset-password",
    );
    // ler não marca nada: a consulta vai sem argumento
    expect(mocks.chamadas).toEqual([{ nome: "aviso_senha_redefinida", args: undefined }]);
  });

  it("fechar esconde o aviso e marca como visto no banco", async () => {
    mocks.resposta = { data: true, error: null };
    render(<AvisoSenhaRedefinida userId="conta-a" />);
    await screen.findByRole("status");
    await userEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.chamadas.at(-1)).toEqual({
      nome: "aviso_senha_redefinida",
      args: { _marcar_visto: true },
    });
  });

  it("montar duas vezes (StrictMode) não consome o aviso", async () => {
    mocks.resposta = { data: true, error: null };
    const { unmount } = render(<AvisoSenhaRedefinida userId="conta-a" />);
    unmount();
    render(<AvisoSenhaRedefinida userId="conta-a" />);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(mocks.chamadas.every((c) => c.args === undefined)).toBe(true);
  });

  it("não mostra nada quando o banco responde false (já mostrado ou conta com senha)", async () => {
    mocks.resposta = { data: false, error: null };
    render(<AvisoSenhaRedefinida userId="conta-a" />);
    await waitFor(() => expect(mocks.chamadas).toHaveLength(1));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("não mostra nada quando a consulta falha", async () => {
    mocks.resposta = { data: null, error: { message: "falhou" } };
    render(<AvisoSenhaRedefinida userId="conta-a" />);
    await waitFor(() => expect(mocks.chamadas).toHaveLength(1));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
