// @vitest-environment jsdom
// A coluna da fila: não conseguir ler o nome não pode virar "Cliente não encontrado".
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  resposta: { data: null, error: null } as { data: unknown; error: unknown },
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    maybeSingle: () => Promise.resolve(banco.resposta),
  };
  return { supabase: { from: () => consulta } };
});
vi.mock("@/hooks/use-texto-do-ramo", () => ({ useTextoDoRamo: () => (texto: string) => texto }));

import { NomeDoCliente } from "@/components/admin/nome-do-cliente";

afterEach(cleanup);

describe("NomeDoCliente", () => {
  it("mostra o nome lido", async () => {
    banco.resposta = { data: { name: "Maria Silva" }, error: null };
    render(<NomeDoCliente shopId="loja" clientId="a" />);
    expect(await screen.findByText("Maria Silva")).toBeTruthy();
  });

  it("sem linha: a ficha não existe", async () => {
    banco.resposta = { data: null, error: null };
    render(<NomeDoCliente shopId="loja" clientId="b" />);
    expect(await screen.findByText("Cliente não encontrado")).toBeTruthy();
  });

  it("erro de leitura: diz que está indisponível, não que não existe", async () => {
    banco.resposta = { data: null, error: { message: "falhou" } };
    render(<NomeDoCliente shopId="loja" clientId="c" />);
    expect(await screen.findByText("Nome indisponível agora")).toBeTruthy();
    expect(screen.queryByText("Cliente não encontrado")).toBeNull();
  });
});
