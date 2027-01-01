/** Comunicado da plataforma (3469): a hora no relógio de cada um, e o que o formulário deixa sair. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { quandoDoComunicado } from "@/lib/comum/comunicado";
import {
  CAMPOS_VAZIOS,
  camposDoRascunho,
  comTipo,
  entradaDoComunicado,
  lerFormulario,
  PLANOS_DO_PUBLICO,
  previsaoDosEmails,
  type CamposDoComunicado,
} from "@/lib/plataforma/comunicado-formulario";
import { RAMO_IDS } from "@/lib/loja/ramos";

const parada = {
  tipo: "parada" as const,
  comeca_em: "2026-12-29T01:00:00Z",
  termina_em: "2026-12-29T02:30:00Z",
};

describe("a hora do comunicado", () => {
  it("a mesma parada, no relógio de quem lê", () => {
    expect(quandoDoComunicado(parada, "America/Sao_Paulo")).toBe("28/12/2026, das 22:00 às 23:30.");
    expect(quandoDoComunicado(parada, "America/Manaus")).toBe("28/12/2026, das 21:00 às 22:30.");
  });
  it("vira o dia em Noronha e diz os dois dias", () => {
    expect(quandoDoComunicado(parada, "America/Noronha")).toBe(
      "De 28/12/2026 às 23:00 até 29/12/2026 às 00:30.",
    );
  });
  it("mudança no contrato diz só o dia; novidade não diz hora", () => {
    expect(
      quandoDoComunicado({ ...parada, tipo: "contrato", termina_em: null }, "America/Sao_Paulo"),
    ).toBe("Vale a partir de 28/12/2026.");
    expect(quandoDoComunicado({ ...parada, tipo: "novidade" }, "America/Sao_Paulo")).toBeNull();
  });
});

describe("até que horas os e-mails saem", () => {
  const AGORA = Date.parse("2026-12-27T17:00:00Z");
  const HORA = 60;
  const item = (tipo: "parada" | "manutencao" | "contrato", emails: number, emMinutos = 0) => ({
    tipo,
    emails,
    desde: AGORA + emMinutos * 60_000,
  });
  const minutos = (...[novo, ...outros]: [ReturnType<typeof item>, ...ReturnType<typeof item>[]]) =>
    (previsaoDosEmails(novo, outros, AGORA).getTime() - AGORA) / 60_000;

  it("10 mil de parada em 51 minutos; os outros tipos a 30 por minuto", () => {
    expect(minutos(item("parada", 10_000))).toBe(51);
    expect(minutos(item("manutencao", 61))).toBe(4);
  });
  it("conta quem passa na frente, na ordem da fila", () => {
    const outros = [item("contrato", 300), item("parada", 200)];
    expect(minutos(item("parada", 200), ...outros)).toBe(3);
    expect(minutos(item("manutencao", 30), ...outros)).toBe(3);
    expect(minutos(item("contrato", 30), ...outros)).toBe(13);
  });
  it("agendado sai na hora de aparecer, com a fila de agora já vazia", () => {
    expect(minutos(item("parada", 200, HORA))).toBe(62);
    expect(minutos(item("parada", 200, -HORA))).toBe(2);
    expect(minutos(item("parada", 200, HORA), item("parada", 2_000))).toBe(62);
  });
  it("parada agendada que entra no meio atrasa os outros; a que vem depois, não", () => {
    expect(minutos(item("manutencao", 300), item("parada", 1_000, 5))).toBe(16);
    expect(minutos(item("manutencao", 300), item("parada", 1_000, HORA))).toBe(11);
  });
});

const certo: CamposDoComunicado = {
  ...CAMPOS_VAZIOS,
  tipo: "parada",
  titulo: " Parada de hoje ",
  texto: "O painel fica fora do ar.",
  comeca: "2026-12-28T22:00",
  termina: "2026-12-28T23:30",
};
const errosDe = (c: Partial<CamposDoComunicado>) => {
  const r = lerFormulario({ ...certo, ...c }, null);
  return "erros" in r ? r.erros : {};
};

describe("formulário", () => {
  it("o que se digita é a hora de Brasília, e o servidor aceita o que sai", () => {
    const r = lerFormulario({ ...certo, publico: "ramo", ramo: "salao" }, null);
    if (!("entrada" in r)) throw new Error("recusou um formulário certo");
    expect(r.entrada).toMatchObject({
      titulo: "Parada de hoje",
      apareceEm: null,
      comecaEm: "2026-12-29T01:00:00.000Z",
      terminaEm: "2026-12-29T02:30:00.000Z",
      publico: { tipo: "ramo", alvo: "salao" },
    });
    expect(entradaDoComunicado.safeParse(r.entrada).success).toBe(true);
  });
  it.each<[Partial<CamposDoComunicado>, keyof CamposDoComunicado]>([
    [{ titulo: "  " }, "titulo"],
    [{ texto: "Veja em https://exemplo.com" }, "texto"],
    [{ comeca: "" }, "comeca"],
    [{ termina: "" }, "termina"],
    [{ termina: "2026-12-28T22:00" }, "termina"],
    [{ aparece: "2026-12-28T22:01" }, "aparece"],
  ])("recusa %o e diz em qual campo", (mudanca, campo) => {
    expect(Object.keys(errosDe(mudanca))).toEqual([campo]);
  });
  it("avisar na mesma hora em que começa vale; o servidor recusa um minuto depois", () => {
    const r = lerFormulario({ ...certo, aparece: certo.comeca }, null);
    if (!("entrada" in r)) throw new Error("recusou um formulário certo");
    expect(entradaDoComunicado.safeParse(r.entrada).success).toBe(true);
    const depois = { ...r.entrada, apareceEm: "2026-12-29T01:01:00.000Z" };
    expect(entradaDoComunicado.safeParse(depois).success).toBe(false);
  });
  it("trocar o tipo não carrega opção proibida", () => {
    const cheio = { ...certo, aoCliente: true, porEmail: false };
    expect(comTipo(cheio, "contrato")).toMatchObject({ aoCliente: false, porEmail: true });
    expect(comTipo({ ...cheio, porEmail: true }, "novidade")).toMatchObject({
      aoCliente: false,
      porEmail: false,
    });
    // voltar da novidade devolve o padrão; desligado de propósito continua desligado
    expect(comTipo({ ...cheio, tipo: "novidade" }, "manutencao").porEmail).toBe(true);
    expect(comTipo(cheio, "manutencao").porEmail).toBe(false);
  });
  it("mudança no contrato sai sem fim, mesmo com um digitado antes", () => {
    const r = lerFormulario(comTipo(certo, "contrato"), null);
    expect("entrada" in r && r.entrada.terminaEm).toBeNull();
    expect("entrada" in r && entradaDoComunicado.safeParse(r.entrada).success).toBe(true);
  });
  it.each([
    { tipo: "novidade", porEmail: true },
    { tipo: "manutencao", aoCliente: true },
    { tipo: "contrato", porEmail: true },
    { titulo: "Veja www.exemplo.com" },
    { publico: { tipo: "ramo", alvo: "padaria" } },
  ])("o servidor recusa %o de quem não passou pela tela", (mudanca) => {
    const r = lerFormulario({ ...certo, porEmail: false }, null);
    if (!("entrada" in r)) throw new Error("recusou um formulário certo");
    expect(entradaDoComunicado.safeParse({ ...r.entrada, ...mudanca }).success).toBe(false);
  });
  it("o rascunho volta ao formulário como foi digitado", () => {
    const campos = camposDoRascunho({
      id: "1",
      tipo: "parada",
      titulo: "Parada",
      texto: "Texto",
      aparece_em: null,
      comeca_em: "2026-12-29T01:00:00+00:00",
      termina_em: "2026-12-29T02:30:00+00:00",
      publico: "plano",
      alvo: "pro",
      mostrar_ao_cliente: true,
      por_email: false,
      situacao: "rascunho",
      encerrado_em: null,
      leram: 0,
      emails: { pendentes: 0, enviados: 0, desistidos: 0 },
    });
    expect(campos).toMatchObject({
      comeca: "2026-12-28T22:00",
      termina: "2026-12-28T23:30",
      aparece: "",
      publico: "plano",
      plano: "pro",
      aoCliente: true,
      porEmail: false,
    });
  });
  it("os ramos e os planos da tela são os que o banco aceita", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124003469_brizu_comunicado_da_plataforma.sql",
      "utf8",
    );
    const [ramos, planos] = [...sql.matchAll(/alvo IN \(([^)]*)\)/g)].map((m) =>
      [...m[1]!.matchAll(/'(\w+)'/g)].map((v) => v[1]!).sort(),
    );
    expect(ramos).toEqual([...RAMO_IDS].sort());
    expect(planos).toEqual(PLANOS_DO_PUBLICO.map((p) => p.id).sort());
  });
});
