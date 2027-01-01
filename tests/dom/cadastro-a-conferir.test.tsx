import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const banco = vi.hoisted(() => ({ fichas: [] as unknown[], erro: null as unknown }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => Promise.resolve({ data: banco.fichas, error: banco.erro }) },
}));

import { CadastroAConferir } from "@/components/app/cadastro-a-conferir";

const CONTA = "11111111-2222-4333-8444-555555555555";
const TITULO = "Há registros anteriores que ainda não aparecem";
const resposta = () => new Promise((ok) => setTimeout(ok, 30));

afterEach(() => {
  cleanup();
  banco.fichas = [];
  banco.erro = null;
});

describe("aviso de cadastro a confirmar", () => {
  it("avisa quando há ficha fechada, sem dizer o estabelecimento", async () => {
    banco.fichas = [{ id: "c1", shop_id: "loja-1", aberta: false }];
    render(<CadastroAConferir userId={CONTA} />);
    expect(await screen.findByText(TITULO)).toBeTruthy();
    expect(screen.getByRole("note").textContent).not.toContain("loja-1");
  });

  it("não aparece com as fichas abertas", async () => {
    banco.fichas = [{ id: "c1", shop_id: "loja-1", aberta: true }];
    render(<CadastroAConferir userId={CONTA} />);
    await resposta();
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it("não aparece quando a leitura falha nem sem conta", async () => {
    banco.erro = { message: "rede" };
    render(<CadastroAConferir userId={CONTA} />);
    render(<CadastroAConferir userId={undefined} />);
    await resposta();
    expect(screen.queryByText(TITULO)).toBeNull();
  });
});
