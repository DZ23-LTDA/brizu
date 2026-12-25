import { describe, expect, it, vi } from "vitest";
import {
  confirmarPresenca,
  type FontesDaPresenca,
  type LinhaDePresenca,
} from "@/lib/cliente/confirmar-presenca.logica";

/**
 * "Vou comparecer" pela conta: quem pode, quem não pode e o estado do horário. A
 * RLS de appointments também deixa a EQUIPE ler; o que prova posse é o predicado
 * do banco (eh_agendamento_do_usuario), aqui representado pela fonte `ehMeu`.
 */
const ID = "11111111-2222-4333-8444-555555555555";
const AGORA = new Date("2099-01-02T12:00:00Z");
const linha = (extra: Partial<LinhaDePresenca> = {}): LinhaDePresenca => ({
  id: ID,
  status: "confirmed",
  starts_at: "2099-01-03T12:00:00Z",
  client_confirmed_at: null,
  client_id: "cliente-1",
  agendado_por: null,
  ...extra,
});

/** Um "banco" em que a RLS deixa ler a todos (como para a equipe) e a posse é do predicado. */
function mundo(opcoes: { lida?: LinhaDePresenca | null; meu?: boolean; confirma?: boolean } = {}) {
  const f = {
    limitar: vi.fn(async () => true),
    ler: vi.fn(async () => (opcoes.lida === undefined ? linha() : opcoes.lida)),
    ehMeu: vi.fn(async () => opcoes.meu ?? true),
    confirmar: vi.fn(async () => opcoes.confirma ?? true),
  } satisfies FontesDaPresenca;
  return f;
}

describe("confirmar presença pela conta", () => {
  it("dono da ficha confirma", async () => {
    const f = mundo({ meu: true });
    expect(await confirmarPresenca(ID, "user-1", f, AGORA)).toEqual({ ok: true });
    expect(f.confirmar).toHaveBeenCalledWith(ID);
  });

  it("quem agendou logado (agendado_por) confirma", async () => {
    const f = mundo({
      lida: linha({ client_id: "ficha-de-outro", agendado_por: "user-3" }),
      meu: true,
    });
    expect(await confirmarPresenca(ID, "user-3", f, AGORA)).toEqual({ ok: true });
    // o predicado recebe o agendamento lido (ficha e quem agendou)
    expect(f.ehMeu).toHaveBeenCalledWith(expect.objectContaining({ agendado_por: "user-3" }));
  });

  it("equipe da loja que não é cliente: a RLS deixa ler, mas é recusada e nada é confirmado", async () => {
    const f = mundo({ meu: false });
    expect(await confirmarPresenca(ID, "dona", f, AGORA)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(f.confirmar).not.toHaveBeenCalled();
  });

  it("outro cliente: recusado (a mesma resposta de um agendamento que não existe)", async () => {
    const outro = mundo({ meu: false });
    const inexistente = mundo({ lida: null });
    const a = await confirmarPresenca(ID, "user-2", outro, AGORA);
    const b = await confirmarPresenca(ID, "user-2", inexistente, AGORA);
    expect(a).toEqual(b);
    expect(outro.confirmar).not.toHaveBeenCalled();
    expect(inexistente.confirmar).not.toHaveBeenCalled();
  });

  it("anônimo: recusado antes de qualquer leitura", async () => {
    for (const anonimo of [null, undefined, ""]) {
      const f = mundo();
      await expect(confirmarPresenca(ID, anonimo, f, AGORA)).rejects.toThrow("nao_autenticado");
      expect(f.ler).not.toHaveBeenCalled();
      expect(f.confirmar).not.toHaveBeenCalled();
    }
  });

  it("horário passado, cancelado, falta ou concluído: encerrado, sem confirmar", async () => {
    for (const extra of [
      { starts_at: "2099-01-02T11:00:00Z" },
      { status: "canceled" },
      { status: "no_show" },
      { status: "completed" },
    ]) {
      const f = mundo({ lida: linha(extra) });
      expect(await confirmarPresenca(ID, "user-1", f, AGORA)).toEqual({
        ok: false,
        motivo: "encerrado",
      });
      expect(f.confirmar).not.toHaveBeenCalled();
    }
  });

  it("já confirmado: devolve ok sem criar outro link (idempotente)", async () => {
    const f = mundo({ lida: linha({ client_confirmed_at: "2099-01-01T10:00:00Z" }) });
    expect(await confirmarPresenca(ID, "user-1", f, AGORA)).toEqual({ ok: true });
    expect(f.confirmar).not.toHaveBeenCalled();
  });

  it("pendente de pagamento ainda pode confirmar presença (o horário está de pé)", async () => {
    const f = mundo({ lida: linha({ status: "pending" }) });
    expect(await confirmarPresenca(ID, "user-1", f, AGORA)).toEqual({ ok: true });
  });

  it("a regra do banco não confirmou (corrida: encerrou no meio): encerrado", async () => {
    const f = mundo({ confirma: false });
    expect(await confirmarPresenca(ID, "user-1", f, AGORA)).toEqual({
      ok: false,
      motivo: "encerrado",
    });
  });

  it("limite por usuário estourado: recusa sem ler", async () => {
    const f = mundo();
    f.limitar.mockResolvedValue(false);
    await expect(confirmarPresenca(ID, "user-1", f, AGORA)).rejects.toThrow("rate_limit_exceeded");
    expect(f.ler).not.toHaveBeenCalled();
  });

  it("a posse vale mais que a RLS: se o predicado fosse trocado por 'a RLS leu', a equipe confirmaria", async () => {
    // mutação documentada: com `ehMeu` sempre verdadeiro (= confiar só na RLS), a equipe passa.
    const confiandoSoNaRls = mundo({ meu: true });
    expect(await confirmarPresenca(ID, "dona", confiandoSoNaRls, AGORA)).toEqual({ ok: true });
    // com o predicado real (falso para a equipe) ela é recusada: o teste da equipe acima prova.
    const comPredicado = mundo({ meu: false });
    expect((await confirmarPresenca(ID, "dona", comPredicado, AGORA)).ok).toBe(false);
  });
});
