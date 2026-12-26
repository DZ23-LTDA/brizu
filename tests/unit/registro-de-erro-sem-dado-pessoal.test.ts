import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64 (LGPD): error_logs guardava a mensagem e a pilha do erro como vieram. O banco e o JSON.parse citam na
 * mensagem o valor recusado, que pode ser o telefone ou a frase de um cliente. A máscara fica em reportError,
 * que é quem grava: um chamador novo não precisa lembrar dela.
 */
const gravar = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: gravar }) },
}));

import { reportError } from "@/lib/infra/observability.server";

async function gravado(erro: unknown, extra?: Record<string, unknown>) {
  await reportError("prova", erro, { extra });
  const linha = gravar.mock.calls[0]?.[0] as { message: string; stack: string | null };
  const console_ = JSON.stringify(vi.mocked(console.error).mock.calls);
  return { ...linha, tudo: JSON.stringify(linha) + console_ };
}

beforeEach(() => {
  gravar.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("registro de erro sem dado pessoal", () => {
  it.each([
    ["telefone só com dígitos", "numero 5561981110006 recusado", "5561981110006"],
    ["telefone com pontuação", "numero +55 (61) 98111-0006 recusado", "98111-0006"],
    ["CPF com pontuação", "documento 123.456.789-09 recusado", "456.789"],
    ["CPF só com dígitos", "documento 12345678909 recusado", "12345678909"],
    ["e-mail", "falha ao enviar para maria.teste@exemplo.com.br", "maria.teste"],
    [
      "frase de cliente citada pelo JSON.parse",
      `Unexpected token 'O', "Oi, sou a Maria e quero marcar" is not valid JSON`,
      "Maria",
    ],
    ["uma palavra só, em minúscula", `Unexpected token 'm', "maria" is not valid JSON`, "maria"],
    [
      "frase com aspas e linhas dentro",
      `Unexpected token 'O', "Oi "tudo" bem?\nsou a Maria" is not valid JSON`,
      "tudo",
    ],
    [
      "linha do banco com o comentário em duas linhas",
      "Failing row contains (1, quero (hoje)\nassinado: Maria, corte)",
      "Maria",
    ],
    ["valor citado pelo banco", 'invalid input syntax for type uuid: "maria"', "maria"],
    [
      "linha citada pelo banco",
      "null value violates not-null constraint; Failing row contains (1, Maria (tia), corte)",
      "Maria",
    ],
    ["chave citada pelo banco", "Key (name)=(Maria Teste) already exists", "Maria"],
  ])("%s não chega ao banco nem ao log", async (_caso, mensagem, dado) => {
    const { tudo } = await gravado(new Error(mensagem));
    expect(tudo).not.toContain(dado);
  });

  it("mensagem com várias linhas também sai da pilha, que guarda só por onde o erro passou", async () => {
    const { stack, tudo } = await gravado(new Error("Oi\nsou a Maria\n  at minha casa às 10"));
    expect(stack).toMatch(/registro-de-erro-sem-dado-pessoal\.test\.ts:\d+:\d+/);
    expect(stack).not.toContain("Maria");
    expect(stack).not.toContain("minha casa");
    expect(tudo).toContain("prova");
  });

  it("nome, telefone e texto passados no contexto não são gravados", async () => {
    const { tudo } = await gravado(new Error("x"), {
      nome: "Maria",
      phone: "(61) 98111-0006",
      mensagem: { text: "quero marcar às dez" },
      aviso: "ligar para 61 98111-0006",
    });
    for (const dado of ["Maria", "98111", "quero marcar"]) expect(tudo).not.toContain(dado);
  });

  it("texto longo é cortado sem deixar escapar o que estava entre aspas, e sem travar", async () => {
    const inicio = Date.now();
    const { message } = await gravado(new Error(`falhou: "sou a Maria ${'"('.repeat(200_000)}`));
    expect(message).toBe("falhou: [texto longo]");
    expect(Date.now() - inicio).toBeLessThan(2000);
  });

  it("o que explica o erro continua legível", async () => {
    const id = "3f2b8c1a-0d4e-4f6a-9b7c-1a2b3c4d5e6f";
    const { message } = await gravado(
      new Error(`duplicate key value violates unique constraint "clients_phone_key" na loja ${id}`),
    );
    expect(message).toContain('"clients_phone_key"');
    expect(message).toContain(id);
    gravar.mockClear();
    expect(
      (await gravado(new Error("Cannot read properties of undefined (reading 'id')"))).message,
    ).toBe("Cannot read properties of undefined (reading 'id')");
  });
});
