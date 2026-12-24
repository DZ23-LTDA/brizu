import { describe, expect, it } from "vitest";
import {
  rotuloDuracao,
  selosDoCliente,
  VISITAS_FREQUENTE,
} from "@/components/agenda/selos-agendamento";

/** Selos do cartão da agenda: só dado real, nunca inventado. */
describe("selos do cartão da agenda", () => {
  it("sem cliente ou sem dado: nenhum selo", () => {
    expect(selosDoCliente(null, "2026-12-01", true)).toEqual([]);
    expect(selosDoCliente({}, "2026-12-01", true)).toEqual([]);
  });

  it("observação na ficha: o sinal vem primeiro; em branco não conta", () => {
    expect(
      selosDoCliente({ notes: "alergia", birthday: "1990-12-01" }, "2026-12-01", false),
    ).toEqual(["observacao", "aniversario_hoje"]);
    expect(selosDoCliente({ notes: "  " }, "2026-12-01", false)).toEqual([]);
    expect(selosDoCliente({ notes: null }, "2026-12-01", false)).toEqual([]);
  });

  it("aniversário no dia do atendimento", () => {
    expect(selosDoCliente({ birthday: "1990-12-01" }, "2026-12-01", false)).toEqual([
      "aniversario_hoje",
    ]);
  });

  it("aniversário até 6 dias antes ou depois: semana; 7 dias: nada", () => {
    expect(selosDoCliente({ birthday: "1990-12-07" }, "2026-12-01", false)).toEqual([
      "aniversario_semana",
    ]);
    expect(selosDoCliente({ birthday: "1990-11-25" }, "2026-12-01", false)).toEqual([
      "aniversario_semana",
    ]);
    expect(selosDoCliente({ birthday: "1990-12-08" }, "2026-12-01", false)).toEqual([]);
  });

  it("aniversário na virada do ano conta para a semana", () => {
    expect(selosDoCliente({ birthday: "1985-01-02" }, "2026-12-30", false)).toEqual([
      "aniversario_semana",
    ]);
  });

  it("29/02 em ano não bissexto é comemorado em 28/02", () => {
    expect(selosDoCliente({ birthday: "2000-02-29" }, "2027-02-28", false)).toEqual([
      "aniversario_hoje",
    ]);
  });

  it("data de nascimento inválida não gera selo", () => {
    expect(selosDoCliente({ birthday: "lixo" }, "2026-12-01", false)).toEqual([]);
    expect(selosDoCliente({ birthday: "1990-13-40" }, "2026-12-01", false)).toEqual([]);
  });

  it("frequente: 5+ visitas E a última concluída há até 45 dias (critério de client_intelligence)", () => {
    const agora = new Date("2026-12-01T12:00:00Z");
    const recente = [{ starts_at: "2026-11-20T12:00:00Z", status: "completed" }];
    const antiga = [{ starts_at: "2026-10-01T12:00:00Z", status: "completed" }]; // 61 dias
    const f = (total: number, ultima: Array<{ starts_at: string; status?: string }> | null) =>
      selosDoCliente({ total_completed: total, ultima_visita: ultima }, "2026-12-01", false, agora);
    expect(f(VISITAS_FREQUENTE, recente)).toEqual(["frequente"]);
    expect(f(VISITAS_FREQUENTE - 1, recente)).toEqual([]);
    // dormente: muitas visitas, mas a última é antiga -> sem selo
    expect(f(20, antiga)).toEqual([]);
    // sem data da última visita (consulta sem selos) -> sem selo
    expect(f(20, null)).toEqual([]);
    expect(f(20, [])).toEqual([]);
    // filtro ignorado: último agendamento não concluído ou no futuro não conta
    expect(f(20, [{ starts_at: "2026-11-20T12:00:00Z", status: "canceled" }])).toEqual([]);
    expect(f(20, [{ starts_at: "2026-12-05T12:00:00Z", status: "completed" }])).toEqual([]);
  });
  it("assinatura e visita de OUTRA loja não contam (isolamento por loja)", () => {
    const agora = new Date("2026-12-01T12:00:00Z");
    const cliente = {
      total_completed: 10,
      ultima_visita: [
        { starts_at: "2026-11-20T12:00:00Z", status: "completed", shop_id: "loja-b" },
      ],
    };
    expect(selosDoCliente(cliente, "2026-12-01", true, agora, "loja-a")).toEqual([]);
    expect(selosDoCliente(cliente, "2026-12-01", true, agora, "loja-b")).toEqual(["frequente"]);
  });

  it("clube: só com o módulo no plano E clube ativo nesta loja (brizu_clientes_com_clube)", () => {
    expect(selosDoCliente({ com_clube: true }, "2026-12-01", true)).toEqual(["clube"]);
    expect(selosDoCliente({ com_clube: true }, "2026-12-01", false)).toEqual([]);
    expect(selosDoCliente({ com_clube: false }, "2026-12-01", true)).toEqual([]);
    expect(selosDoCliente({}, "2026-12-01", true)).toEqual([]);
  });
});

describe("duração do atendimento", () => {
  it("minutos, horas cheias e horas com minutos", () => {
    expect(rotuloDuracao("2026-12-01T12:00:00Z", "2026-12-01T12:45:00Z")).toBe("45 min");
    expect(rotuloDuracao("2026-12-01T12:00:00Z", "2026-12-01T13:00:00Z")).toBe("1h");
    expect(rotuloDuracao("2026-12-01T12:00:00Z", "2026-12-01T13:30:00Z")).toBe("1h30");
  });

  it("fim antes do início ou data inválida: sem duração", () => {
    expect(rotuloDuracao("2026-12-01T13:00:00Z", "2026-12-01T12:00:00Z")).toBeNull();
    expect(rotuloDuracao("x", "y")).toBeNull();
  });
});
