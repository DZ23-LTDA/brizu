/**
 * Erros da fila de mídia que recusam o pedido de vez (22023 e 23505) não podem
 * cair em "tente de novo". Erros temporários e de posse seguem como antes.
 */
import { describe, expect, it } from "vitest";
import {
  ehRecusaPermanenteDaFila,
  MIDIA_RECUSADA_PELA_FILA,
} from "@/lib/atendimento/whatsapp-media-fila-erros";

describe("fila de mídia: recusas permanentes", () => {
  it("22023 (dado inválido) e 23505 (duplicado) são recusa definitiva", () => {
    expect(ehRecusaPermanenteDaFila("22023")).toBe(true);
    expect(ehRecusaPermanenteDaFila("23505")).toBe(true);
  });

  it("códigos de posse, de pedido ausente e temporários não são recusa definitiva", () => {
    for (const codigo of ["55000", "42501", "08006", "57014", "XX000", undefined]) {
      expect(ehRecusaPermanenteDaFila(codigo)).toBe(false);
    }
  });

  it("a mensagem não pede para tentar de novo", () => {
    expect(MIDIA_RECUSADA_PELA_FILA).not.toMatch(/tente de novo|tentar de novo/i);
    expect(MIDIA_RECUSADA_PELA_FILA).toMatch(/Anexe o arquivo de novo/);
  });
});
