import { describe, expect, it } from "vitest";
import { MOTIVOS_PERMANENTES, motivoPermanente } from "@/lib/realtime/erro-permanente";

describe("erro permanente do outbox: só configuração ou dado que não volta", () => {
  it.each(MOTIVOS_PERMANENTES.map((m) => [m.codigo, m.motivo] as const))(
    "%s vira terminal, com o motivo na mensagem",
    (codigo, motivo) => {
      const achado = motivoPermanente(`${codigo}: detalhe do handler`);
      expect(achado).toBe(`permanente: ${codigo} (${motivo})`);
    },
  );

  it("cada motivo tem código único", () => {
    const codigos = MOTIVOS_PERMANENTES.map((m) => m.codigo);
    expect(new Set(codigos).size).toBe(codigos.length);
  });

  it("erros passageiros continuam sendo retentados (sem motivo permanente)", () => {
    expect(motivoPermanente("fetch failed")).toBeNull();
    expect(motivoPermanente("google_upsert_failed:timeout")).toBeNull();
    expect(motivoPermanente("google_upsert_failed:unknown")).toBeNull();
    expect(motivoPermanente("push_failed: 503")).toBeNull();
    expect(motivoPermanente("whatsapp_media_read_failed")).toBeNull();
  });

  it("erro passageiro que só cita o código no meio não é permanente", () => {
    expect(motivoPermanente("falha ao tentar push_not_configured depois")).toBeNull();
    expect(motivoPermanente("erro de rede em google_upsert_failed:no_token")).toBeNull();
  });

  it("'no_token' sozinho não é permanente: só o código google_upsert_failed:no_token", () => {
    expect(motivoPermanente("no_token")).toBeNull();
  });
});
