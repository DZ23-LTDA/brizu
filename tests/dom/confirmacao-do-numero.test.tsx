import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const banco = vi.hoisted(() => ({
  chamadas: [] as string[],
  numero: null as unknown,
  falha: false,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      banco.chamadas.push(nome);
      if (nome !== "brizu_confirmar_numero_da_ficha")
        return Promise.resolve({ data: banco.numero, error: null });
      return Promise.resolve(
        banco.falha
          ? { data: null, error: { message: "sem_permissao" } }
          : { data: { a_conferir: false, tem_pacote: true }, error: null },
      );
    },
  },
}));

import { ConfirmacaoDoNumero } from "@/components/admin/confirmacao-do-numero";

const montar = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmacaoDoNumero fichaId="f1" />
    </QueryClientProvider>,
  );
const botao = () => screen.getByRole("button", { name: "Confirmar cadastro" });

afterEach(() => {
  cleanup();
  banco.chamadas = [];
  banco.numero = null;
  banco.falha = false;
});

describe("conferir identidade na ficha", () => {
  it("só confirma depois de marcar que conferiu, e some ao gravar", async () => {
    banco.numero = { a_conferir: true, tem_pacote: true };
    montar();
    expect(await screen.findByText("Conferir identidade")).toBeTruthy();
    expect(screen.getByText(/ele não é descontado sozinho/)).toBeTruthy();
    expect((botao() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(botao());
    await waitFor(() => expect(screen.queryByText("Conferir identidade")).toBeNull());
    expect(banco.chamadas).toContain("brizu_confirmar_numero_da_ficha");
  });

  it("número que saiu da conta: diz que nada vai a ele e que os horários continuam", async () => {
    banco.numero = { a_conferir: true, tem_pacote: false, saiu: true };
    montar();
    const texto = await screen.findByText(/saiu da conta do cliente/);
    expect(texto.textContent).toContain("nenhum lembrete, comprovante ou cobrança");
    expect(texto.textContent).toContain("Os horários marcados continuam");
  });

  it("recusa do banco vira aviso e a conferência continua na tela", async () => {
    banco.numero = { a_conferir: true, tem_pacote: false };
    banco.falha = true;
    montar();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(botao());
    expect((await screen.findByRole("alert")).textContent).toContain("Não deu para gravar");
    expect(screen.queryByText(/não é descontado/)).toBeNull();
  });

  it("não aparece para ficha liberada nem para quem não edita", async () => {
    montar();
    await new Promise((ok) => setTimeout(ok, 30));
    expect(screen.queryByText("Conferir identidade")).toBeNull();
  });
});
