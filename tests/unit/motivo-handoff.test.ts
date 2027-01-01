import { describe, expect, it } from "vitest";
import { motivoRecusaConversa } from "@/components/admin/atendimento/motivo-handoff";

/** Recusa do banco ao assumir/devolver vira motivo claro, nunca texto técnico em inglês. */
describe("motivoRecusaConversa", () => {
  const padrao = "Não foi possível assumir agora. Tente de novo.";

  it("outra pessoa assumiu antes (corrida entre operadores): motivo claro e atualiza a fila", () => {
    expect(motivoRecusaConversa(new Error("conversation already assigned"), padrao)).toEqual({
      mensagem: "Outra pessoa já assumiu esta conversa.",
      atualizarFila: true,
    });
  });

  it("aceita o erro serializado do server fn ({ message, code })", () => {
    const r = motivoRecusaConversa({ message: "conversation is closed", code: "55000" }, padrao);
    expect(r).toEqual({ mensagem: "Esta conversa já foi encerrada.", atualizarFila: true });
  });

  it("devolver conversa que está com outro: motivo próprio", () => {
    expect(
      motivoRecusaConversa(new Error("conversation is assigned to another user"), padrao).mensagem,
    ).toBe("Esta conversa está com outra pessoa.");
  });

  it("sem permissão e sessão expirada não atualizam a fila", () => {
    expect(motivoRecusaConversa(new Error("forbidden"), padrao).atualizarFila).toBe(false);
    expect(motivoRecusaConversa(new Error("not authenticated"), padrao).mensagem).toContain(
      "sessão expirou",
    );
  });

  it("erro desconhecido (rede): mensagem padrão, sem vazar texto técnico", () => {
    for (const e of [new TypeError("Failed to fetch"), undefined, null, 42, { foo: 1 }]) {
      expect(motivoRecusaConversa(e, padrao)).toEqual({ mensagem: padrao, atualizarFila: false });
    }
  });
});
