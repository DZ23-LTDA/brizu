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
  { nome: "brizu-lembretes", perde: "Clientes deixam de receber lembretes.", terminou_em: null },
  { nome: "brizu-blog", perde: "Publicações <não> saem.", terminou_em: "2026-12-31T12:10:00Z" },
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
    expect(envio.text).toContain("Clientes deixam de receber lembretes.");
    expect(envio.text).toContain("nunca");
    expect(envio.text).toContain("31/12/2026, 09:10");
    expect(envio.html).toContain("Publicações &lt;não&gt; saem.");
    expect(chamadas()).not.toContain("brizu_rotinas_devolver_email");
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
    expect(rpc).toHaveBeenCalledWith("brizu_rotinas_devolver_email", {
      _nomes: ["brizu-lembretes", "brizu-blog"],
    });
  });

  it("falha ao reservar é erro, não fila vazia", async () => {
    respostas({ data: null, error: { message: "x" } });
    await expect(enviarAvisosDaVigia()).rejects.toThrow();
  });
});
