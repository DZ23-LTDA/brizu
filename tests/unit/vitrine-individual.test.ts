import { describe, expect, it } from "vitest";

import {
  NOTA_RAMO_FORA_DA_VITRINE,
  RAMOS,
  RAMO_IDS,
  ramoNaVitrine,
  ramosDaEmpresa,
} from "@/lib/loja/ramos";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { segmentForCategory, segmentosNaVitrine } from "@/lib/marketplace/verticals";

// A vitrine do Brizu vende atendimento individual com hora marcada. Ramos de turma,
// matrícula e acesso livre saem DA VITRINE, mas ficam no cadastro, no banco e na busca
// por texto (uma loja pode vender aula individual).
const FORA_DA_VITRINE = ["academia", "aulas", "cursos"];

describe("vitrine só com atendimento individual (catálogo)", () => {
  it("só academia, aulas e cursos ficam fora da vitrine, e todos os 17 ramos seguem no cadastro", () => {
    expect(
      RAMOS.filter((r) => !ramoNaVitrine(r))
        .map((r) => r.id)
        .sort(),
    ).toEqual([...FORA_DA_VITRINE].sort());
    expect(RAMOS.map((r) => r.id).sort()).toEqual([...RAMO_IDS].sort());
    expect(RAMOS).toHaveLength(17);
  });

  it("um ramo fora da vitrine continua válido para a empresa (loja já cadastrada)", () => {
    expect(ramosDaEmpresa(["academia", "salao"]).map((r) => r.id)).toEqual(["academia", "salao"]);
  });

  it("os chips da vitrine não trazem os segmentos de fora; o segmento segue casando serviços", () => {
    const ids = segmentosNaVitrine(CURRENT_VERTICAL).map((s) => s.id);
    for (const fora of FORA_DA_VITRINE) expect(ids).not.toContain(fora);
    expect(ids).toEqual(expect.arrayContaining(["cabelo", "tattoo", "terapias", "estetica"]));
    // o rótulo do cartão da loja e a busca por categoria não mudam
    expect(segmentForCategory(CURRENT_VERTICAL, "Aula de pilates")).toBe("academia");
    expect(segmentForCategory(CURRENT_VERTICAL, "Workshop de atendimento")).toBe("cursos");
  });

  it("os segmentos de fora da vitrine têm o mesmo id de um ramo marcado como fora", () => {
    const segmentosFora = CURRENT_VERTICAL.segments
      .filter((s) => !segmentosNaVitrine(CURRENT_VERTICAL).some((v) => v.id === s.id))
      .map((s) => s.id)
      .sort();
    expect(segmentosFora).toEqual([...FORA_DA_VITRINE].sort());
  });

  it("a nota do cadastro é franca e não promete nada para depois", () => {
    expect(NOTA_RAMO_FORA_DA_VITRINE).toBe(
      "Funciona para atendimento individual com hora marcada. Turmas e matrículas ainda não.",
    );
    expect(NOTA_RAMO_FORA_DA_VITRINE).not.toMatch(/em breve|logo|futuro|novidade/i);
  });
});
