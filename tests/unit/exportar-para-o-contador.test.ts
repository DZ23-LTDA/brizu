import Papa from "papaparse";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));

import {
  PrecisaEntrarDeNovo,
  csvDoContador,
  esteMes,
  lerParaOContador,
  mesPassado,
  problemaNoPeriodo,
  type ArquivoDoContador,
} from "@/lib/financeiro/exportar-para-o-contador";

const lancamento = (
  resto: Partial<ArquivoDoContador["lancamentos"][number]>,
): ArquivoDoContador["lancamentos"][number] => {
  const l = {
    dia: "2026-11-01",
    tipo: "receita" as const,
    categoria: null,
    descricao: null,
    forma: null,
    centavos: 100,
    desconto: 0,
    atendimento: null,
    comanda: null,
    ...resto,
  };
  // cheio = recebido + desconto, salvo quando o próprio teste informa
  return { ...l, cheio: resto.cheio ?? l.centavos + l.desconto };
};

const ARQUIVO: ArquivoDoContador = {
  lancamentos: [
    // receita com desconto: recebido 123456, desconto 1544, cheio 125000
    lancamento({
      centavos: 123456,
      desconto: 1544,
      forma: "pix",
      categoria: "Serviços",
      atendimento: "aaaa1111",
    }),
    lancamento({
      dia: "2026-11-05",
      tipo: "devolucao",
      centavos: 3000,
      forma: "online",
      comanda: "cccc3333",
    }),
    lancamento({ dia: "2026-11-06", tipo: "contestacao", centavos: 2000, forma: "online" }),
    lancamento({ dia: "2026-11-30", tipo: "despesa", centavos: 50001, descricao: "=2+2" }),
  ],
  comissoes: [
    {
      dia: "2026-11-01",
      profissional: "Bia",
      centavos: 4050,
      paga: true,
      paga_em: "2026-12-05",
      atendimento: "aaaa1111",
    },
    {
      dia: "2026-11-02",
      profissional: null,
      centavos: 1000,
      paga: false,
      paga_em: null,
      atendimento: null,
    },
  ],
  comissoes_pagas: [
    { dia: "2026-11-20", profissional: "Bia", bruto: 4050, devolvido: 0, liquido: 4050 },
    // a despesa reconhecida = bruto − devolvido (8500); o desconto de adiantamento é tesouraria e não entra
    { dia: "2026-11-21", profissional: "Bia", bruto: 10000, devolvido: 1500, liquido: 8500 },
  ],
  totais: {
    receitas_centavos: 123456,
    despesas_centavos: 55001,
    devolucoes_centavos: 5000,
    comissoes_centavos: 5050,
    comissoes_pagas_centavos: 12550,
    descontos_dados_centavos: 1544,
  },
};
const NOVEMBRO = { de: "2026-11-01", ate: "2026-11-30" };
const responde = (data: unknown, error: unknown = null) =>
  mocks.rpc.mockResolvedValue({ data, error });

const lido = (csv: string) =>
  Papa.parse<Record<string, string>>(csv.replace(/^\uFEFF/, ""), {
    header: true,
    delimiter: ";",
    skipEmptyLines: true,
  }).data;
const coluna = (linhas: Record<string, string>[], nome: string) =>
  linhas.reduce((t, l) => t + Math.round(Number(l[nome]!.replace(",", ".")) * 100), 0);

beforeEach(() => mocks.rpc.mockReset());

describe("arquivo do contador", () => {
  it("as colunas somam os totais do Financeiro, com a comissão à parte", () => {
    const linhas = lido(csvDoContador(ARQUIVO));
    expect(linhas).toHaveLength(8);
    expect(coluna(linhas, "Entrada (R$)")).toBe(ARQUIVO.totais.receitas_centavos);
    // "Saída" fica só com as despesas comuns; a comissão lançada (competência) e a paga (caixa) têm cada uma sua
    // coluna, e nenhuma entra em "Saída" — assim nenhuma coluna conta a mesma comissão duas vezes
    expect(coluna(linhas, "Saída (R$)")).toBe(ARQUIVO.totais.despesas_centavos);
    expect(coluna(linhas, "Comissão (R$)")).toBe(ARQUIVO.totais.comissoes_centavos);
    expect(coluna(linhas, "Comissão paga (R$)")).toBe(ARQUIVO.totais.comissoes_pagas_centavos);
    // o valor cheio e o desconto da receita aparecem em colunas próprias, que NÃO entram em nenhum total somado
    expect(coluna(linhas, "Valor cheio (R$)")).toBe(125000);
    expect(coluna(linhas, "Desconto (R$)")).toBe(ARQUIVO.totais.descontos_dados_centavos);
  });

  it("devolução e contestação aparecem uma vez, com nome próprio", () => {
    const tipos = lido(csvDoContador(ARQUIVO)).map((l) => l["Tipo"]);
    expect(tipos).toEqual([
      "Receita",
      "Comissão",
      "Comissão",
      "Devolução",
      "Contestação perdida",
      "Comissão paga",
      "Comissão paga",
      "Despesa",
    ]);
  });

  it("dia, valor, forma, código, profissional e situação saem legíveis", () => {
    const [receita, comissao, aPagar, devolucao, , comissaoPaga, comissaoPagaDev, despesa] = lido(
      csvDoContador(ARQUIVO),
    );
    expect(receita).toMatchObject({
      Data: "01/11/2026",
      Categoria: "Serviços",
      "Forma de pagamento": "PIX",
      "Entrada (R$)": "1234,56",
      "Atendimento ou comanda": "Atendimento aaaa1111",
      "Valor cheio (R$)": "1250,00",
      "Desconto (R$)": "15,44",
    });
    expect(comissao).toMatchObject({
      Profissional: "Bia",
      "Comissão (R$)": "40,50",
      "Situação da comissão": "Paga em 05/12/2026",
    });
    expect(aPagar).toMatchObject({
      Profissional: "Profissional sem nome",
      "Situação da comissão": "A pagar",
    });
    // a comissão paga: o líquido na coluna própria "Comissão paga" (não em "Saída"), bruto/devolvido na descrição
    expect(comissaoPaga).toMatchObject({
      Data: "20/11/2026",
      Tipo: "Comissão paga",
      Descrição: "Bruto 40,50",
      "Saída (R$)": "",
      "Comissão paga (R$)": "40,50",
      Profissional: "Bia",
    });
    expect(comissaoPagaDev).toMatchObject({
      Data: "21/11/2026",
      Descrição: "Bruto 100,00; devolvido 15,00",
      "Saída (R$)": "",
      "Comissão paga (R$)": "85,00",
    });
    expect(devolucao!["Atendimento ou comanda"]).toBe("Comanda cccc3333");
    // texto que parece fórmula não vira fórmula
    expect(despesa!["Descrição"]).toBe("'=2+2");
  });

  it("linhas que não fecham com os totais não viram arquivo", async () => {
    responde(ARQUIVO);
    await expect(lerParaOContador("loja", NOVEMBRO)).resolves.toEqual(ARQUIVO);
    for (const total of Object.keys(ARQUIVO.totais)) {
      responde({ ...ARQUIVO, totais: { ...ARQUIVO.totais, [total]: 1 } });
      await expect(lerParaOContador("loja", NOVEMBRO)).rejects.toThrow(/Nada foi baixado/);
    }
  });

  it("login antigo, limite e período recusado têm mensagem própria", async () => {
    responde(null, { code: "P0001", message: "LOGIN_RECENTE_NECESSARIO" });
    await expect(lerParaOContador("loja", NOVEMBRO)).rejects.toBeInstanceOf(PrecisaEntrarDeNovo);
    responde(null, { code: "P0001", message: "LIMITE_DE_EXPORTACOES" });
    await expect(lerParaOContador("loja", NOVEMBRO)).rejects.toThrow(/5 arquivos na última hora/);
    responde(null, { code: "22023", message: "PERIODO_LONGO" });
    await expect(lerParaOContador("loja", NOVEMBRO)).rejects.toThrow(/até um ano/);
  });
});

describe("período do arquivo", () => {
  // 1º de dezembro às 2h em UTC ainda é 30 de novembro em São Paulo
  const VIRADA = new Date("2026-12-01T02:00:00Z");

  it("o mês é o do relógio do estabelecimento, não o UTC", () => {
    expect(mesPassado(VIRADA, "America/Sao_Paulo")).toEqual({
      de: "2026-10-01",
      ate: "2026-10-31",
    });
    expect(esteMes(VIRADA, "America/Sao_Paulo")).toEqual(NOVEMBRO);
    expect(mesPassado(VIRADA, "UTC")).toEqual(NOVEMBRO);
  });

  it("recusa data vazia, invertida e mais de um ano", () => {
    expect(problemaNoPeriodo(NOVEMBRO)).toBeNull();
    expect(problemaNoPeriodo({ de: "2026-01-01", ate: "2026-12-31" })).toBeNull();
    expect(problemaNoPeriodo({ de: "", ate: "2026-11-30" })).toMatch(/duas datas/);
    expect(problemaNoPeriodo({ de: "2026-11-30", ate: "2026-11-01" })).toMatch(/antes do fim/);
    expect(problemaNoPeriodo({ de: "2025-11-01", ate: "2026-11-02" })).toMatch(/até um ano/);
  });
});
