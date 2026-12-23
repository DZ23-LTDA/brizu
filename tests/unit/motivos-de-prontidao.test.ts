import { describe, expect, it } from "vitest";

import { MOTIVOS, itensDeProntidao } from "@/lib/loja/motivos-de-prontidao";

const estado = (access: string) => ({ tier: "pro", access });
const PLANO = ["plan_not_active", "plan_no_online_booking"];

describe("itensDeProntidao: motivos de plano pelo estado de acesso", () => {
  it("na carência os dois motivos de plano viram UMA linha, com o texto da carência", () => {
    const itens = itensDeProntidao(PLANO, estado("GRACE"));
    expect(itens).toHaveLength(1);
    expect(itens[0]!.texto).toContain("Pagamento pendente");
    expect(itens[0]!.texto).toContain("agendamento online está pausado");
    expect(itens[0]!.texto).toContain("a agenda no painel continua");
    expect(itens[0]!.texto).toContain("a conta passa a perfil Vitrine (sem agenda)");
    expect(itens[0]!.ehDePlano).toBe(true);
    expect(itens[0]!.para).toBe("/admin/assinaturas");
  });

  it("só o motivo do agendamento online (carência 'ainda active') também vira a linha da carência", () => {
    const itens = itensDeProntidao(["plan_no_online_booking"], estado("GRACE"));
    expect(itens.map((i) => i.texto)).toEqual([expect.stringContaining("Pagamento pendente")]);
  });

  it("no modo de leitura a linha diz 'Modo de leitura' e perfil Vitrine, sem prometer data ou valor", () => {
    const itens = itensDeProntidao(PLANO, estado("RESTRICTED"));
    expect(itens).toHaveLength(1);
    expect(itens[0]!.texto).toBe("Modo de leitura: a conta está em perfil Vitrine (sem agenda).");
    expect(itens[0]!.texto).not.toMatch(/\d|R\$|reembols|cancel/i);
  });

  it("teste, plano em dia, estado desconhecido ou sem leitura: cada motivo mantém o texto, sem palpite", () => {
    for (const e of [estado("TRIAL"), estado("FULL"), estado("OUTRO"), null, undefined]) {
      const itens = itensDeProntidao(PLANO, e);
      expect(itens.map((i) => i.texto)).toEqual([
        "O plano da conta não está ativo",
        "O plano da conta não libera o agendamento online",
      ]);
    }
  });

  it("o motivo plan_no_online_booking nunca aparece como código cru", () => {
    for (const e of [estado("TRIAL"), estado("GRACE"), estado("RESTRICTED"), null]) {
      const textos = itensDeProntidao(["plan_no_online_booking"], e).map((i) => i.texto);
      expect(textos.join(" ")).not.toContain("plan_no_online_booking");
    }
    expect(MOTIVOS.plan_no_online_booking?.texto).toBe(
      "O plano da conta não libera o agendamento online",
    );
  });

  it("motivos que não são de plano não mudam com o estado, e só os de plano levam a marca ehDePlano", () => {
    const itens = itensDeProntidao(
      ["no_location", "plan_not_active", "bookings_disabled"],
      estado("GRACE"),
    );
    expect(itens.map((i) => [i.ehDePlano, i.para])).toEqual([
      [false, "/admin/configuracoes"],
      [true, "/admin/assinaturas"],
      [false, "/admin/configuracoes"],
    ]);
    expect(itens[0]!.texto).toBe("Endereço ou cidade não informados");
  });

  it("a linha de plano ocupa o lugar do primeiro motivo de plano (a ordem dos demais não muda)", () => {
    const itens = itensDeProntidao(
      ["no_location", "plan_not_active", "bookings_disabled", "plan_no_online_booking"],
      estado("RESTRICTED"),
    );
    expect(itens.map((i) => i.ehDePlano)).toEqual([false, true, false]);
  });

  it("motivo desconhecido aparece com o próprio código, nunca some", () => {
    const itens = itensDeProntidao(["motivo_novo"], estado("FULL"));
    expect(itens).toEqual([
      { texto: "motivo_novo", para: "/admin", acao: "Abrir", ehDePlano: false },
    ]);
  });
});
