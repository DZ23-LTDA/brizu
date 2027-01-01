/**
 * E-mail da vigia (20261124003660): um só, com todas as rotinas paradas ainda não avisadas, para a super
 * administração. O que não saiu volta à fila do banco; falha de leitura não passa por "nada a enviar".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const papeis = vi.hoisted(() => vi.fn());
const conta = vi.hoisted(() => vi.fn());
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc,
    from: () => ({ select: () => ({ eq: papeis }) }),
    auth: { admin: { getUserById: conta } },
  },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail }));

import { enviarAvisosDaVigia } from "@/lib/plataforma/vigia-das-rotinas.server";

const PARADAS = [
  {
    aviso_id: "e1",
    nome: "brizu-lembretes",
    titulo: "Lembretes",
    perde: "Clientes deixam de receber lembretes.",
    terminou_em: null,
  },
  {
    aviso_id: "e2",
    nome: "brizu-blog",
    titulo: "Blog",
    perde: "Publicações <não> saem.",
    terminou_em: "2026-12-31T12:10:00Z",
  },
];
const respostas = (reservar: unknown) =>
  rpc.mockImplementation(async (fn: string) =>
    fn === "brizu_rotinas_reservar_email" ? reservar : { data: [], error: null },
  );
const chamadas = () => rpc.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  rpc.mockReset();
  papeis.mockReset().mockResolvedValue({ data: [{ user_id: "a" }, { user_id: "b" }], error: null });
  conta.mockReset().mockImplementation(async (id: string) => ({
    data: { user: { email: `${id}@teste.invalid` } },
  }));
  sendEmail.mockReset().mockResolvedValue({ ok: true });
});

describe("e-mail da vigia das rotinas", () => {
  it("confere antes de reservar, e sem parada nova não manda nada", async () => {
    respostas({ data: [], error: null });
    expect(await enviarAvisosDaVigia()).toEqual({ rotinas: 0, enviados: 0 });
    expect(chamadas()).toEqual(["brizu_rotinas_situacao", "brizu_rotinas_reservar_email"]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("manda um e-mail por pessoa, com todas as paradas e o texto escapado", async () => {
    respostas({ data: PARADAS, error: null });
    expect(await enviarAvisosDaVigia()).toEqual({ rotinas: 2, enviados: 2 });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    const envio = sendEmail.mock.calls[0]![0];
    expect(envio.to).toBe("a@teste.invalid");
    expect(envio.text).toContain("/platform/notifications#rotinas");
    expect(envio.text).toContain("Lembretes: Clientes deixam de receber lembretes.");
    expect(envio.text).toContain("nunca");
    expect(envio.text).toContain("31/12/2026, 09:10");
    expect(envio.html).toContain("Publicações &lt;não&gt; saem.");
    expect(chamadas()).not.toContain("brizu_rotinas_devolver_email");
    // só depois do envio, e pela identidade do atraso (confirmação velha não vale para o seguinte)
    expect(rpc).toHaveBeenCalledWith("brizu_rotinas_email_enviado", { _avisos: ["e1", "e2"] });
  });

  it("quem falhou de passagem faz a fila voltar, com a mesma chave para quem já recebeu não receber de novo", async () => {
    respostas({ data: PARADAS, error: null });
    sendEmail.mockImplementation(async ({ to }: { to: string }) =>
      to.startsWith("b@") ? { ok: false, status: 503 } : { ok: true },
    );
    await expect(enviarAvisosDaVigia()).rejects.toThrow();
    await expect(enviarAvisosDaVigia()).rejects.toThrow();
    expect(chamadas()).not.toContain("brizu_rotinas_email_enviado");
    expect(chamadas()).toContain("brizu_rotinas_devolver_email");
    const chaves = sendEmail.mock.calls.map((c) => c[0].chaveDeIdempotencia as string);
    expect(chaves[0]).toBeTruthy();
    expect(chaves[2]).toBe(chaves[0]);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("endereço recusado de vez não prende a fila de quem recebeu", async () => {
    respostas({ data: PARADAS, error: null });
    sendEmail.mockImplementation(async ({ to }: { to: string }) =>
      to.startsWith("b@") ? { ok: false, status: 422 } : { ok: true },
    );
    expect(await enviarAvisosDaVigia()).toEqual({ rotinas: 2, enviados: 1 });
    expect(chamadas()).toContain("brizu_rotinas_email_enviado");
  });

  it.each([
    ["o provedor recusa", () => sendEmail.mockResolvedValue({ ok: false })],
    ["o envio estoura", () => sendEmail.mockRejectedValue(new Error("rede"))],
    ["não há super administração", () => papeis.mockResolvedValue({ data: [], error: null })],
    ["a leitura dos papéis falha", () => papeis.mockResolvedValue({ data: null, error: {} })],
  ])("devolve à fila quando %s", async (_caso, preparar) => {
    respostas({ data: PARADAS, error: null });
    preparar();
    await expect(enviarAvisosDaVigia()).rejects.toThrow();
    expect(rpc).toHaveBeenCalledWith("brizu_rotinas_devolver_email", { _avisos: ["e1", "e2"] });
  });

  it("falha ao reservar é erro, não fila vazia", async () => {
    respostas({ data: null, error: { message: "x" } });
    await expect(enviarAvisosDaVigia()).rejects.toThrow();
  });
});
