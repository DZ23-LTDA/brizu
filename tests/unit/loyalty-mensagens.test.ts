import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  NIVEIS,
  exigeAgendamento,
  mensagemDeResgate as resgate,
  nomeDoNivel,
} from "@/lib/clientes/loyalty-mensagens";
import { textoDoRamo, type RamoId } from "@/lib/loja/ramos";

describe("níveis da fidelidade", () => {
  it("seguem a hierarquia do CHECK do banco", () => {
    expect(NIVEIS).toEqual(["bronze", "silver", "gold", "vip"]);
    // a lista do CHECK de loyalty_rewards.min_tier no schema
    const schema = readFileSync(
      "supabase/migrations/20261124000000_brizu_schema_inicial.sql",
      "utf8",
    );
    expect(schema).toMatch(
      /min_tier = ANY \(ARRAY\['bronze'::text, 'silver'::text, 'gold'::text, 'vip'::text\]\)/,
    );
  });

  it("têm nome em português", () => {
    expect(nomeDoNivel("silver")).toBe("Prata");
    expect(nomeDoNivel("gold")).toBe("Ouro");
    expect(nomeDoNivel(null)).toBe("sem nível");
  });

  it("desconto e serviço exigem agendamento; produto e cashback não", () => {
    expect(exigeAgendamento("discount")).toBe(true);
    expect(exigeAgendamento("service")).toBe(true);
    expect(exigeAgendamento("product")).toBe(false);
    expect(exigeAgendamento("cashback")).toBe(false);
  });
});

const mensagemDeResgate = (bruta: string, ramo: RamoId = "salao") =>
  resgate(bruta, textoDoRamo([ramo]));

describe("recusa do resgate em frase para a dona", () => {
  it("nível insuficiente (texto exato da RPC)", () => {
    expect(mensagemDeResgate("nível insuficiente: silver, necessário gold")).toBe(
      "Esta recompensa é a partir do nível Ouro, e o cliente está no nível Prata.",
    );
    expect(mensagemDeResgate("nível insuficiente: sem nível, necessário vip")).toContain(
      "a partir do nível VIP",
    );
  });

  it("o texto da RPC de nível está na migração vigente", () => {
    const rpc = readFileSync(
      "supabase/migrations/20261124001840_brizu_resgate_produto_recusa_cancelado_e_falta.sql",
      "utf8",
    );
    expect(rpc).toContain("'nível insuficiente: %, necessário %'");
    expect(rpc).toContain("'recompensa de desconto ou serviço exige um agendamento'");
  });

  it("numa clínica diz paciente", () => {
    expect(mensagemDeResgate("saldo insuficiente: 40 pts, necessário 100", "clinica")).toBe(
      "Pontos insuficientes: o paciente tem 40 pontos e a recompensa custa 100.",
    );
  });

  it("saldo, agendamento e demais recusas", () => {
    expect(mensagemDeResgate("saldo insuficiente: 40 pts, necessário 100")).toBe(
      "Pontos insuficientes: o cliente tem 40 pontos e a recompensa custa 100.",
    );
    expect(mensagemDeResgate("recompensa de desconto ou serviço exige um agendamento")).toMatch(
      /Escolha o agendamento/,
    );
    expect(
      mensagemDeResgate(
        "o agendamento não está ativo (cancelado, concluído, falta ou já terminou)",
      ),
    ).toMatch(/não está mais ativo/);
    expect(mensagemDeResgate("o brinde vale só para agendamento do serviço da recompensa")).toMatch(
      /mesmo serviço/,
    );
  });

  it("mensagem desconhecida em português passa; técnica ou em inglês e vazia viram genérica", () => {
    expect(mensagemDeResgate("Este cliente ainda não pode resgatar.")).toBe(
      "Este cliente ainda não pode resgatar.",
    );
    expect(mensagemDeResgate("forbidden: not a member of this shop")).toMatch(/não tem permissão/);
    expect(mensagemDeResgate("Something went wrong")).toMatch(/Tente de novo/);
    expect(mensagemDeResgate("")).toMatch(/Tente de novo/);
  });
});
