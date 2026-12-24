import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { mesmoRelogio, nomeDoFuso, relogiosParaEscolher } from "@/lib/loja/fuso-da-loja";

const AGORA = new Date("2026-12-24T17:32:00Z");

describe("fuso da loja em palavras", () => {
  it("todo fuso que o banco aceita tem nome de gente", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124003260_brizu_fuso_sugerido_e_confirmado.sql",
      "utf8",
    );
    const lista = /shops_fuso_escolhido_chk CHECK \(([\s\S]*?)\)\),/.exec(sql)?.[1] ?? "";
    const fusos = [...lista.matchAll(/'(America\/\w+)'/g)].map((m) => m[1]!);
    expect(fusos).toHaveLength(16);
    for (const f of fusos) expect(nomeDoFuso(f), f).not.toContain("America/");
  });

  it("fuso desconhecido aparece com o próprio nome, nunca como Brasília", () => {
    expect(nomeDoFuso("America/Lima")).toBe("horário de America/Lima");
  });

  it("compara data e hora, não o nome", () => {
    expect(mesmoRelogio("America/Bahia", "America/Sao_Paulo", AGORA)).toBe(true);
    expect(mesmoRelogio("America/Manaus", "America/Sao_Paulo", AGORA)).toBe(false);
    // mesma hora em dias diferentes não é o mesmo relógio
    expect(mesmoRelogio("Pacific/Kiritimati", "Pacific/Honolulu", AGORA)).toBe(false);
  });

  it("horário de verão antigo: Bahia e São Paulo marcavam horas diferentes", () => {
    const verao = new Date("2018-12-24T17:32:00Z");
    expect(mesmoRelogio("America/Bahia", "America/Sao_Paulo", verao)).toBe(false);
  });

  it("oferece um fuso por relógio e usa o do município onde a hora é a mesma", () => {
    expect(relogiosParaEscolher("America/Cuiaba", AGORA)).toEqual([
      "America/Noronha",
      "America/Sao_Paulo",
      "America/Cuiaba",
      "America/Rio_Branco",
    ]);
  });
});
