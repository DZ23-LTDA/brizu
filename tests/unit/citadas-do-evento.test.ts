import { describe, expect, it } from "vitest";
import { citadasDoEvento } from "@/lib/atendimento/citadas-do-evento";

const cita = (stanzaId: unknown) => ({ contextInfo: { stanzaId, participant: "5511@s" } });
const ids = (mensagem: unknown) => citadasDoEvento(mensagem).map((c) => c.stanzaId);

describe("ids citados no evento da Evolution", () => {
  it.each([
    ["texto", { message: { extendedTextMessage: { text: "sim", ...cita("EXT-1") } } }],
    ["áudio", { message: { audioMessage: { url: "x", ...cita("EXT-1") } } }],
    ["botão", { message: { buttonsResponseMessage: { selectedButtonId: "1", ...cita("EXT-1") } } }],
    ["ao lado da mensagem", { message: { conversation: "sim" }, ...cita("EXT-1") }],
    [
      "mensagem temporária",
      { message: { ephemeralMessage: { message: { extendedTextMessage: cita("EXT-1") } } } },
    ],
  ])("acha a citação em %s", (_onde, mensagem) => {
    expect(citadasDoEvento(mensagem)).toEqual([{ stanzaId: "EXT-1" }]);
  });

  it("não guarda nada além do id", () => {
    const evento = {
      pushName: "Fulano",
      message: { extendedTextMessage: { text: "segredo", ...cita("EXT-1") } },
    };
    expect(JSON.stringify(citadasDoEvento(evento))).toBe('[{"stanzaId":"EXT-1"}]');
  });

  it.each([[{ message: { conversation: "sim" } }], [cita(null)], [null], [undefined], ["texto"]])(
    "sem citação: lista vazia (%j)",
    (mensagem) => expect(citadasDoEvento(mensagem)).toEqual([]),
  );

  it.each([[""], ["com espaço"], ["Fulano de Tal"], ["a".repeat(129)], [123], [{ a: 1 }]])(
    "id fora do formato (%j) vira 'invalido', não some",
    (id) => expect(ids(cita(id))).toEqual(["invalido"]),
  );

  it.each([[{}], [{ stanzaId: null }]])(
    "mensagem citada sem id (%j) vira 'invalido', não 'sem citação'",
    (id) =>
      expect(ids({ contextInfo: { ...id, quotedMessage: { conversation: "Confirma?" } } })).toEqual(
        ["invalido"],
      ),
  );

  it("junta ids repetidos e mantém os diferentes", () => {
    expect(ids([cita("A"), cita("A"), cita("B")])).toEqual(["A", "B"]);
  });

  it("fundo demais, grande demais ou com citações demais: marca 'invalido'", () => {
    let fundo: unknown = cita("EXT-1");
    for (let i = 0; i < 5_000; i++) fundo = { dentro: fundo };
    expect(ids(fundo)).toEqual(["invalido"]);
    expect(ids(Array.from({ length: 5_000 }, () => ({})))).toEqual(["invalido"]);
    for (const total of [11, 500]) {
      const muitas = ids(Array.from({ length: total }, (_, i) => cita(`EXT-${i}`)));
      expect(muitas).toHaveLength(11);
      expect(muitas).toContain("invalido");
    }
  });
});
