// Sem o client_id na leitura, o atendimento sem ficha cai no ramo "com ficha" e o nome atendido
// some atrás da palavra do ramo (quem-no-horario.ts só o mostra quando client_id === null).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const TELAS = [
  "src/routes/_authenticated/admin/agenda.tsx",
  "src/routes/_authenticated/admin/hoje.tsx",
  "src/routes/_authenticated/professional.agenda.tsx",
  "src/lib/loja/inicio-hoje.ts",
];

describe("quem no horário: a leitura traz a ficha do atendimento", () => {
  it.each(TELAS)("%s pede client_id junto com atendido_nome", (tela) => {
    const leituras = readFileSync(tela, "utf8")
      .split("\n")
      .filter((linha) => /^\s*"id,.*\batendido_nome\b/.test(linha));
    expect(leituras.length).toBeGreaterThan(0);
    for (const linha of leituras) expect(linha).toMatch(/\bclient_id\b/);
  });
});
