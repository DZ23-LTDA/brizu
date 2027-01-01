/**
 * Envio dos avisos de exclusão (003522): o que cada resposta do provedor grava na fila, e a chave que impede o
 * e-mail em dobro. Fila, tentativas e prazos: tests/sql/avisos-de-exclusao.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), sendEmail: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.sendEmail }));

import {
  adiantarAvisosDeExclusao,
  enviarAvisosDeExclusao,
} from "@/lib/plataforma/avisos-de-exclusao.server";

const item = (id: string, tipo = "recebido") => ({ id, tipo, destino: `${id}@teste.invalid` });
const fila = (itens: unknown[]) => {
  const restantes = [...itens];
  m.rpc.mockImplementation(async (nome: string, args: { _limite: number }) =>
    nome === "brizu_avisos_de_exclusao_a_enviar"
      ? { data: restantes.splice(0, args._limite), error: null }
      : { data: true, error: null },
  );
};
const registrados = () =>
  m.rpc.mock.calls
    .filter(([nome]) => nome === "brizu_registrar_aviso_de_exclusao")
    .map(([, args]) => [args._id, args._resultado]);

beforeEach(() => vi.clearAllMocks());

describe("avisos de exclusão", () => {
  it("manda com a chave da linha e grava o enviado", async () => {
    fila([item("a1")]);
    m.sendEmail.mockResolvedValue({ ok: true });
    await enviarAvisosDeExclusao();
    expect(m.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a1@teste.invalid", chaveDeIdempotencia: "exclusao/a1" }),
    );
    expect(registrados()).toEqual([["a1", "enviado"]]);
  });

  it("a nova tentativa da mesma linha repete a chave e o corpo", async () => {
    fila([item("a1")]);
    m.sendEmail
      .mockRejectedValueOnce(new Error("resposta perdida"))
      .mockResolvedValue({ ok: true });
    await enviarAvisosDeExclusao();
    fila([item("a1")]);
    await enviarAvisosDeExclusao();
    expect(m.sendEmail.mock.calls[1]).toEqual(m.sendEmail.mock.calls[0]);
    expect(registrados()).toEqual([
      ["a1", "falhou"],
      ["a1", "enviado"],
    ]);
  });

  it.each([
    [{ ok: false, status: 500 }, "falhou"],
    [{ ok: false, status: 429 }, "falhou"],
    [{ ok: false }, "falhou"],
    [{ ok: false, status: 422 }, "recusado"],
    [{ ok: false, semEnvio: true }, "sem_envio"],
  ])("resposta %o grava %s", async (resposta, resultado) => {
    fila([item("a1")]);
    m.sendEmail.mockResolvedValue(resposta);
    await enviarAvisosDeExclusao();
    expect(registrados()).toEqual([["a1", resultado]]);
  });

  it("os dois textos dizem o que fazer se não foi a pessoa", async () => {
    fila([item("a1"), item("b2", "concluida")]);
    m.sendEmail.mockResolvedValue({ ok: true });
    await enviarAvisosDeExclusao();
    const textos = m.sendEmail.mock.calls.map(([e]) => e.text as string);
    expect(textos[0]).toContain("15 dias");
    expect(textos[0]).toContain("Desistir da exclusão");
    expect(textos.every((t) => t.includes("Se não foi você"))).toBe(true);
  });

  it("reserva um por vez, logo antes de enviar", async () => {
    fila([item("a1"), item("b2")]);
    m.sendEmail.mockResolvedValue({ ok: true });
    await enviarAvisosDeExclusao();
    expect(m.rpc.mock.calls.map(([nome]) => nome.replace("brizu_", ""))).toEqual([
      "avisos_de_exclusao_a_enviar",
      "registrar_aviso_de_exclusao",
      "avisos_de_exclusao_a_enviar",
      "registrar_aviso_de_exclusao",
      "avisos_de_exclusao_a_enviar",
    ]);
  });

  it("na ação da pessoa sai um só", async () => {
    fila([item("a1"), item("b2"), item("c3")]);
    m.sendEmail.mockResolvedValue({ ok: true });
    await adiantarAvisosDeExclusao();
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("a falha da fila não derruba o pedido da pessoa", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "caiu" } });
    await expect(adiantarAvisosDeExclusao()).resolves.toBeUndefined();
  });

  it("fila que não lê vira erro, sem enviar nada", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "caiu" } });
    await expect(enviarAvisosDeExclusao()).rejects.toThrow();
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});
