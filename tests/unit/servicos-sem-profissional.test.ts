import { describe, expect, it } from "vitest";

import {
  AVISO_DE_CONFERENCIA_FALHOU,
  avisoDeServicosQueSomem,
  servicosQueFicariamSoltos,
  servicosSemProfissional,
  textoDosServicosSoltos,
  type SituacaoDeVinculos,
} from "@/lib/loja/servicos-sem-profissional";

const sv = (id: string, over: Partial<{ active: boolean; public_visible: boolean }> = {}) => ({
  id,
  name: `Serviço ${id}`,
  active: true,
  public_visible: true,
  ...over,
});
const pro = (id: string, active = true) => ({ id, name: `Pro ${id}`, active });
const lig = (service_id: string, professional_id: string) => ({
  service_id,
  professional_id,
});

describe("servicosSemProfissional", () => {
  it("serviço ativo e visível sem vínculo: solto", () => {
    const s: SituacaoDeVinculos = {
      servicos: [sv("a")],
      profissionais: [pro("p1")],
      vinculos: [],
    };
    expect(servicosSemProfissional(s).map((x) => x.id)).toEqual(["a"]);
  });

  it("vínculo só com profissional INATIVO não conta", () => {
    const s: SituacaoDeVinculos = {
      servicos: [sv("a")],
      profissionais: [pro("p1", false)],
      vinculos: [lig("a", "p1")],
    };
    expect(servicosSemProfissional(s).map((x) => x.id)).toEqual(["a"]);
  });

  it("serviço inativo ou privado não é cobrado (não aparece no agendamento de qualquer jeito)", () => {
    const s: SituacaoDeVinculos = {
      servicos: [sv("a", { active: false }), sv("b", { public_visible: false })],
      profissionais: [pro("p1")],
      vinculos: [],
    };
    expect(servicosSemProfissional(s)).toEqual([]);
  });

  it("um profissional ativo basta: o serviço não é solto", () => {
    const s: SituacaoDeVinculos = {
      servicos: [sv("a"), sv("b")],
      profissionais: [pro("p1"), pro("p2", false)],
      vinculos: [lig("a", "p1"), lig("b", "p2")],
    };
    expect(servicosSemProfissional(s).map((x) => x.id)).toEqual(["b"]);
  });

  it("loja sem profissional ativo: todos os serviços agendáveis estão soltos", () => {
    const s: SituacaoDeVinculos = {
      servicos: [sv("a"), sv("b")],
      profissionais: [],
      vinculos: [],
    };
    expect(servicosSemProfissional(s)).toHaveLength(2);
  });
});

describe("textoDosServicosSoltos", () => {
  it("0: nada a dizer", () => {
    expect(textoDosServicosSoltos([])).toBeNull();
  });
  it("1: o nome", () => {
    expect(textoDosServicosSoltos([{ ...sv("a"), name: "Corte" }])).toBe(
      "Corte não tem ninguém para atender",
    );
  });
  it("3 e 30: a contagem, sem lista", () => {
    const tres = ["a", "b", "c"].map((i) => sv(i));
    expect(textoDosServicosSoltos(tres)).toBe("3 serviços não têm ninguém para atender");
    const trinta = Array.from({ length: 30 }, (_, i) => sv(String(i)));
    expect(textoDosServicosSoltos(trinta)).toBe("30 serviços não têm ninguém para atender");
  });
});

describe("servicosQueFicariamSoltos", () => {
  const base: SituacaoDeVinculos = {
    servicos: [sv("a"), sv("b"), sv("c")],
    profissionais: [pro("p1"), pro("p2")],
    // a: só p1; b: p1 e p2; c: ninguém (já solto)
    vinculos: [lig("a", "p1"), lig("b", "p1"), lig("b", "p2")],
  };

  it("desmarcar o último vínculo: só esse serviço entra", () => {
    expect(servicosQueFicariamSoltos(base, "p1", true, ["b"]).map((x) => x.id)).toEqual(["a"]);
  });

  it("o serviço que já estava solto não é culpa desta gravação", () => {
    expect(servicosQueFicariamSoltos(base, "p1", true, ["a", "b"])).toEqual([]);
  });

  it("desativar o profissional tira os serviços em que ele era o único", () => {
    expect(servicosQueFicariamSoltos(base, "p1", false, ["a", "b"]).map((x) => x.id)).toEqual([
      "a",
    ]);
  });

  it("marcar mais serviços nunca solta ninguém", () => {
    expect(servicosQueFicariamSoltos(base, "p2", true, ["a", "b", "c"])).toEqual([]);
  });
});

describe("frases", () => {
  it("aviso de serviços que somem: singular e plural", () => {
    expect(avisoDeServicosQueSomem([{ ...sv("a"), name: "Corte" }])).toContain(
      "Corte fica sem ninguém para atender",
    );
    expect(avisoDeServicosQueSomem([sv("a"), sv("b")])).toContain("2 serviços");
  });
  it("conferência que falhou não afirma nada sobre os serviços", () => {
    expect(AVISO_DE_CONFERENCIA_FALHOU).toMatch(/Não foi possível conferir/);
  });
});
