import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoDeConversas, type ConversaFalsa } from "../support/conversas-falsas";

const ref = vi.hoisted(() => ({ banco: null as null | { consulta: () => unknown } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ref.banco!.consulta() },
}));

import {
  RELEITURA_COMPLETA_MS,
  atualizarJanela,
  contarConversas,
  depoisDe,
  lerFilaDeConversas,
  type Aba,
  type JanelaDaFila,
} from "@/lib/atendimento/fila-de-conversas";

const T0 = Date.parse("2026-12-14T10:00:00Z");
const hora = (segundos: number) => new Date(T0 + segundos * 1000).toISOString();

/** conversa i: a 1 é a mais recente */
const conversa = (i: number, extra: Partial<ConversaFalsa> = {}): ConversaFalsa => ({
  id: `c${String(i).padStart(5, "0")}`,
  shop_id: "loja",
  status: "open",
  assigned_to: null,
  last_message_at: hora(-i),
  updated_at: hora(-i),
  phone: `5561900${String(i).padStart(6, "0")}`,
  contact_name: `Contato ${i}`,
  ...extra,
});

let banco: ReturnType<typeof bancoDeConversas>;
const TODAS: Aba = { tipo: "todas" };
type Linha = ConversaFalsa;

const ler = (
  anterior: JanelaDaFila<Linha> | undefined,
  quantas = 5,
  aba: Aba = TODAS,
  agora = T0,
) => atualizarJanela<Linha>(anterior, { shopId: "loja", aba, quantas, agora });
const ids = (j: JanelaDaFila<Linha>) => j.conversas.map((c) => c.id.replace(/^c0*/, ""));
const mudar = (i: number, extra: Partial<ConversaFalsa>) => {
  const c = banco.linhas.find((l) => l.id === conversa(i).id)!;
  Object.assign(c, { updated_at: hora(60), ...extra });
};

beforeEach(() => {
  banco = bancoDeConversas();
  ref.banco = banco;
  banco.linhas = Array.from({ length: 12 }, (_, i) => conversa(i + 1));
});

describe("janela da fila: só o que mudou", () => {
  it("a primeira leitura é completa; a seguinte pede só desde a marca, com folga", async () => {
    const janela = await ler(undefined);
    expect(ids(janela)).toEqual(["1", "2", "3", "4", "5"]);
    expect(janela.mais).toBe(true);

    banco.leituras = [];
    await ler(janela);
    expect(banco.leituras).toEqual([
      { colunas: "*", desde: hora(-31), limite: 1000, cursor: false },
    ]);
  });

  it("um minuto sem a marca andar: para de voltar atrás", async () => {
    const janela = await ler(undefined);
    banco.leituras = [];
    await ler(janela, 5, TODAS, T0 + 61_000);
    expect(banco.leituras.map((l) => l.desde)).toEqual([hora(-1)]);

    // a marca andou: a folga volta
    mudar(5, { unread_count: 1 });
    const andou = await ler(janela, 5, TODAS, T0 + 62_000);
    banco.leituras = [];
    await ler(andou, 5, TODAS, T0 + 70_000);
    expect(banco.leituras.map((l) => l.desde)).toEqual([hora(30)]);
  });

  it("relógio do aparelho voltou para trás: relê por inteiro", async () => {
    const janela = await ler(undefined);
    banco.leituras = [];
    await ler(janela, 5, TODAS, T0 - 3_600_000);
    expect(banco.leituras.map((l) => !!l.desde)).toEqual([false]);
  });

  it("mensagem nova sobe; conversa antiga que recebe mensagem entra no topo", async () => {
    const janela = await ler(undefined);
    mudar(4, { last_message_at: hora(50) });
    mudar(11, { last_message_at: hora(55) });
    banco.linhas.push(conversa(99, { last_message_at: hora(58), updated_at: hora(58) }));

    const depois = await ler(janela);
    expect(ids(depois)).toEqual(["99", "11", "4", "1", "2"]);
    expect(depois.mais).toBe(true);
  });

  it("status de conversa antiga fora da janela não a traz para dentro", async () => {
    const janela = await ler(undefined);
    mudar(11, { unread_count: 3 });
    expect(ids(await ler(janela))).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("fechada sai, e a vaga é preenchida pela seguinte, sem reler a janela", async () => {
    const janela = await ler(undefined);
    mudar(2, { status: "closed" });

    banco.leituras = [];
    const depois = await ler(janela);
    expect(ids(depois)).toEqual(["1", "3", "4", "5", "6"]);
    // as mudanças e, pelo cursor, só o que falta
    expect(banco.leituras.map((l) => [!!l.desde, l.cursor, l.limite])).toEqual([
      [true, false, 1000],
      [false, true, 2],
    ]);
  });

  it("aba Minhas: entra a que passou a ser minha, sai a que deixou de ser", async () => {
    const minhas: Aba = { tipo: "minhas", pessoa: "eu" };
    mudar(3, { assigned_to: "eu", updated_at: hora(-3) });
    const janela = await ler(undefined, 5, minhas);
    expect(ids(janela)).toEqual(["3"]);

    mudar(3, { assigned_to: "outra" });
    mudar(9, { assigned_to: "eu" });
    expect(ids(await ler(janela, 5, minhas))).toEqual(["9"]);
  });

  it("aba Fila: a que alguém assumiu sai", async () => {
    const fila: Aba = { tipo: "fila" };
    const janela = await ler(undefined, 5, fila);
    mudar(1, { assigned_to: "outra" });
    expect(ids(await ler(janela, 5, fila))).toEqual(["2", "3", "4", "5", "6"]);
  });

  it("corrida: mensagem que chega enquanto se carrega mais não repete nem some", async () => {
    const janela = await ler(undefined);
    // entre a leitura e o "Carregar mais", a 7 e a 3 recebem mensagem
    mudar(7, { last_message_at: hora(40) });
    mudar(3, { last_message_at: hora(45) });
    const maior = await ler(janela, 10);
    expect(ids(maior)).toEqual(["3", "7", "1", "2", "4", "5", "6", "8", "9", "10"]);
    expect(maior.mais).toBe(true);
    expect(ids(await ler(maior, 15))).toHaveLength(12);
  });

  it("passado o prazo, relê por inteiro (apanha conversa apagada)", async () => {
    const janela = await ler(undefined);
    banco.linhas = banco.linhas.filter((c) => c.id !== conversa(2).id);
    expect(ids(await ler(janela))).toContain("2");
    const completa = await ler(janela, 5, TODAS, T0 + RELEITURA_COMPLETA_MS);
    expect(ids(completa)).toEqual(["1", "3", "4", "5", "6"]);
    expect(completa.completaEm).toBe(T0 + RELEITURA_COMPLETA_MS);
  });

  it("mudanças demais de uma vez: relê a janela", async () => {
    const janela = await ler(undefined);
    banco.linhas.push(
      ...Array.from({ length: 1000 }, (_, i) =>
        conversa(100 + i, { updated_at: hora(30), status: "closed" }),
      ),
    );
    banco.leituras = [];
    await ler(janela);
    expect(banco.leituras.map((l) => !!l.desde)).toEqual([true, false]);
  });
});

describe("fila de conversas", () => {
  it("contagem por aba, sem trazer linhas", async () => {
    mudar(1, { assigned_to: "eu" });
    mudar(2, { status: "closed" });
    expect(await contarConversas("loja", TODAS)).toBe(11);
    expect(await contarConversas("loja", { tipo: "minhas", pessoa: "eu" })).toBe(1);
    expect(await contarConversas("loja", { tipo: "fila" })).toBe(10);
  });

  it("busca na aba pelo nome ou telefone", async () => {
    mudar(3, { assigned_to: "eu" });
    const nome = await lerFilaDeConversas<Linha>("loja", 50, { termo: "contato 3" });
    expect(nome.conversas.map((c) => c.contact_name)).toEqual(["Contato 3"]);
    const fora = await lerFilaDeConversas<Linha>("loja", 50, {
      termo: "5561900000003",
      aba: { tipo: "fila" },
    });
    expect(fora.conversas).toEqual([]);
  });

  it("o cursor inclui as sem data, que vêm no fim", () => {
    expect(depoisDe({ id: "x", last_message_at: "2026-12-14T10:00:00+00:00" })).toBe(
      'last_message_at.lt."2026-12-14T10:00:00+00:00",and(last_message_at.eq."2026-12-14T10:00:00+00:00",id.lt.x),last_message_at.is.null',
    );
    expect(depoisDe({ id: "x", last_message_at: null })).toBe(
      "and(last_message_at.is.null,id.lt.x)",
    );
  });
});
