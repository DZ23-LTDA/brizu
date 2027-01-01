import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  DIAS_DE_PARADA,
  resumoAindaVale,
  soDoDonoAtual,
} from "@/lib/atendimento/conversa-do-dono-atual";

const DIA = 24 * 60 * 60 * 1000;
const agora = Date.parse("2026-12-26T12:00:00Z");
const msg = (diasAtras: number, direction = "inbound", texto = `${diasAtras}${direction}`) => ({
  direction,
  created_at: new Date(agora - diasAtras * DIA).toISOString(),
  texto,
});
const textos = (l: { texto: string }[]) => l.map((m) => m.texto);

describe("só a conversa de quem tem o número hoje", () => {
  it("o prazo é o mesmo do banco (003279)", () => {
    const sql = readFileSync(
      join(__dirname, "../../supabase/migrations/20261124003279_brizu_ficha_a_conferir.sql"),
      "utf8",
    );
    expect(sql).toContain(`interval '${DIAS_DE_PARADA} days'`);
  });

  it("depois de uma interrupção longa, o anterior não segue", () => {
    const conversa = [msg(200), msg(199, "outbound"), msg(0)];
    expect(textos(soDoDonoAtual(conversa, null, { agora }))).toEqual(["0inbound"]);
  });

  it("aviso nosso enviado durante a parada não emenda nem segue", () => {
    const conversa = [msg(200), msg(60, "outbound"), msg(0)];
    expect(textos(soDoDonoAtual(conversa, null, { agora }))).toEqual(["0inbound"]);
    expect(textos(soDoDonoAtual(conversa, msg(0).created_at, { agora }))).toEqual(["0inbound"]);
  });

  it("sem corte, a conversa que começou por nós segue inteira", () => {
    const conversa = [msg(10, "outbound"), msg(0)];
    expect(soDoDonoAtual(conversa, null, { agora })).toHaveLength(2);
  });

  it("quem vem sempre não perde o contexto", () => {
    const conversa = [msg(170), msg(90, "outbound"), msg(85), msg(1), msg(0)];
    expect(soDoDonoAtual(conversa, null, { agora })).toHaveLength(5);
  });

  it("só a mensagem que se responde vai sempre", () => {
    const desde = new Date(agora + DIA).toISOString();
    expect(soDoDonoAtual([msg(0)], desde, { atendida: true, agora })).toHaveLength(1);
    expect(soDoDonoAtual([msg(0)], desde, { agora })).toHaveLength(0);
  });

  it("aviso nosso como última mensagem não emenda a conversa antiga", () => {
    const conversa = [msg(200), msg(150, "outbound"), msg(0, "outbound")];
    expect(soDoDonoAtual(conversa, null, { agora })).toEqual([]);
  });

  it("número calado há mais de um prazo: análise e copiloto não recebem nada", () => {
    expect(soDoDonoAtual([msg(121), msg(120)], null, { agora })).toHaveLength(0);
  });

  it("resumo feito antes do corte não vale", () => {
    const seguem = [msg(1)];
    expect(resumoAindaVale(msg(200).created_at, seguem, true)).toBe(false);
    expect(resumoAindaVale(msg(200).created_at, seguem, false)).toBe(false);
    expect(resumoAindaVale(msg(0).created_at, seguem, true)).toBe(true);
    expect(resumoAindaVale(msg(10).created_at, seguem, false)).toBe(true);
    expect(resumoAindaVale(null, seguem, false)).toBe(false);
  });
});
